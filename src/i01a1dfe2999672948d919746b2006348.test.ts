import assert from "node:assert/strict";
import { test } from "node:test";
import {
	AS_GUEST,
	clearCookie,
	codePage,
	continuingPage,
	createVisits,
	crossSite,
	isDocumentRequest,
	isFreshNavigation,
	parseCookies,
	PREFIX,
	safeNext,
	SESSION_COOKIE,
	setCookie,
	signInPage,
	statusPage,
	VISIT_COOKIE,
	VISIT_IDLE_MS,
	withoutKatyCookies,
} from "./i01a1dfe2999672948d919746b2006348.ts";

test("cookies are read by name, and katy's own are taken out of what OpenCode is passed", () => {
	assert.deepEqual(parseCookies("a=1; katy_session=abc; b=x=y; =no; bare"), { a: "1", katy_session: "abc", b: "x=y" });
	assert.deepEqual(parseCookies(undefined), {});
	assert.equal(withoutKatyCookies(`a=1; ${SESSION_COOKIE}=tok; ${VISIT_COOKIE}=v; b=2`), "a=1; b=2");
	assert.equal(withoutKatyCookies(`${SESSION_COOKIE}=tok; ${VISIT_COOKIE}=v`), undefined, "nothing left is no header");
	assert.equal(withoutKatyCookies(`katy_sessionx=1`), "katy_sessionx=1", "only the exact names");
});

test("the session cookie is HttpOnly, SameSite=Lax, for the whole site and long-lived; the visit's has no Max-Age; neither is Secure", () => {
	const session = setCookie(SESSION_COOKIE, "tok", 7776000);
	assert.equal(session, "katy_session=tok; Path=/; HttpOnly; SameSite=Lax; Max-Age=7776000");
	const visit = setCookie(VISIT_COOKIE, "v");
	assert.equal(visit, "katy_visit=v; Path=/; HttpOnly; SameSite=Lax", "a session cookie: a browser restart ends it");
	assert.doesNotMatch(session + visit, /Secure/, "katy is plain HTTP on the home network");
	assert.match(clearCookie(SESSION_COOKIE), /^katy_session=; .*Max-Age=0$/);
});

test("a state-changing request from another site is told by Origin, then by Sec-Fetch-Site", () => {
	const host = "katy.lan:4747";
	assert.equal(crossSite({ host, origin: "http://katy.lan:4747" }), false);
	assert.equal(crossSite({ host, origin: "http://KATY.lan:4747" }), false, "host names are not case-sensitive");
	assert.equal(crossSite({ host, origin: "http://evil.example" }), true);
	assert.equal(crossSite({ host, origin: "http://katy.lan:4748" }), true, "the port is part of the site");
	assert.equal(crossSite({ host, origin: "null" }), true, "an opaque origin");
	assert.equal(crossSite({ host, origin: "http://evil.example", "sec-fetch-site": "same-origin" }), true, "Origin first");
	assert.equal(crossSite({ host, "sec-fetch-site": "cross-site" }), true);
	assert.equal(crossSite({ host, "sec-fetch-site": "same-site" }), true, "another origin of the same site is another origin");
	assert.equal(crossSite({ host, "sec-fetch-site": "same-origin" }), false);
	assert.equal(crossSite({ host, "sec-fetch-site": "none" }), false);
	assert.equal(crossSite({ host }), false, "a client with neither header is no browser's cross-site form");
});

test("a way back is a path on this site and never a katy page or another site", () => {
	assert.equal(safeNext("/abc/session/x?y=1"), "/abc/session/x?y=1");
	for (const bad of [undefined, "", "abc", "//evil.example/x", "/\\evil.example", "http://evil.example", `${PREFIX}/sign-in`, PREFIX, "/a\r\nSet-Cookie: x=1"]) assert.equal(safeNext(bad), "/", String(bad));
});

test("a page load, and one from the address bar, are told by what the browser says of itself", () => {
	assert.equal(isDocumentRequest("GET", { "sec-fetch-dest": "document" }), true);
	assert.equal(isDocumentRequest("GET", { "sec-fetch-dest": "empty", accept: "text/html" }), false, "a script's fetch");
	assert.equal(isDocumentRequest("GET", { accept: "text/html,application/xhtml+xml" }), true, "a browser that says nothing else");
	assert.equal(isDocumentRequest("POST", { "sec-fetch-dest": "document" }), false);
	assert.equal(isDocumentRequest("GET", { accept: "application/json" }), false);
	const typed = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none" };
	assert.equal(isFreshNavigation(typed), true);
	assert.equal(isFreshNavigation({ ...typed, "sec-fetch-site": "same-origin" }), false, "a link inside a page of katy");
	assert.equal(isFreshNavigation({ ...typed, "sec-fetch-dest": "empty" }), false);
	assert.equal(isFreshNavigation({}), false, "a browser that sends no fetch metadata is not caught");
});

test("a visit holds an answer for thirty minutes without a request, and a request in flight keeps it", () => {
	let at = 5_000_000;
	const visits = createVisits(() => at);
	const id = visits.answer("alice-quid");
	assert.equal(visits.current(id)?.as, "alice-quid");
	assert.equal(visits.current("unknown"), undefined);
	assert.equal(visits.current(undefined), undefined);
	at += VISIT_IDLE_MS - 1;
	assert.ok(visits.current(id), "not yet");
	const end = visits.begin(id);
	at += VISIT_IDLE_MS * 4;
	assert.ok(visits.current(id), "a long answer is not idleness");
	end();
	at += VISIT_IDLE_MS - 1;
	assert.ok(visits.current(id), "its end counts as a request");
	at += 1;
	assert.equal(visits.current(id), undefined, "thirty minutes: asked again");
	assert.equal(visits.size, 0, "and forgotten");

	const guest = visits.answer(AS_GUEST);
	assert.equal(visits.current(guest)?.as, "guest");
	visits.drop(guest);
	assert.equal(visits.current(guest), undefined);
	const other = visits.answer("bob");
	at += VISIT_IDLE_MS;
	visits.prune();
	assert.equal(visits.size, 0);
	assert.equal(visits.current(other), undefined);
	assert.notEqual(visits.answer("x"), visits.answer("x"), "ids are not repeated");
});

test("katy's pages are plain HTML: no script, nothing fetched, a viewport for phones, and what is typed is escaped", () => {
	const email = `<script>alert(1)</script>"x'@example.com`;
	const pages = [signInPage(), codePage(email, "wrong code"), codePage(email), continuingPage(email, "/a?b=1&c=2"), statusPage(email), statusPage(undefined)];
	for (const page of pages) {
		assert.doesNotMatch(page, /<script|javascript:|\son\w+=|<link|<img|<iframe|src=|https?:\/\//i);
		assert.match(page, /<meta name="viewport" content="width=device-width/);
		assert.doesNotMatch(page, /<script>alert/, "nothing typed arrives as markup");
	}
	assert.match(codePage(email, "wrong code"), /Could not sign in: wrong code\./);
	assert.doesNotMatch(codePage(email), /Could not sign in/);
	assert.match(codePage(email), /&lt;script&gt;/);
	const asked = continuingPage("alice@example.com", "/a?b=1&c=2");
	assert.match(asked, /Continuing as alice@example\.com\?/);
	assert.match(asked, /name="answer" value="yes"/);
	assert.match(asked, /name="answer" value="no"/);
	assert.match(asked, /name="next" value="\/a\?b=1&amp;c=2"/);
	assert.match(statusPage(undefined), new RegExp(`href="${PREFIX}/sign-in"`), "a guest finds the way in here");
	assert.match(statusPage("alice@example.com"), /signed in as <b>alice@example\.com<\/b>/);
	assert.match(signInPage(), /type="email" name="email"/);
	assert.match(signInPage(), new RegExp(`action="${PREFIX}/sign-in"`));
});
