import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import type { Ctx } from "nosedive-core";
import { checkCode, endSession, issueCode, MAX_CODE_ATTEMPTS, userForSession } from "./iab0c6affda0159e09418d7c49bbebd4d.ts";
import { createInstances, IDLE_MS, type Instances, type RunningInstance } from "./i01a1dfe288117e21887d89e1d35a9f0d.ts";
import { VISIT_IDLE_MS } from "./i01a1dfe2999672948d919746b2006348.ts";
import {
	alwaysToOnce,
	approvalReply,
	createFront,
	downstreamHeaders,
	isEventStream,
	normalPath,
	pendingPermission,
	refusedRoute,
	SESSION_CACHE_MS,
	upstreamHeaders,
	type Auth,
} from "./i01a1dfe29b0b7d45b9727080c9c2a0b2.ts";

const CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";
const CORE = "01a1336b-c0b8-7cde-b7c6-285196062297";
const HERO = "01a1dfe3-0000-7000-8000-000000000001";
const ADA = "01a1dfe3-0000-7000-8000-000000000002";
const GRACE = "01a1dfe3-0000-7000-8000-000000000003";

function git(args: string[], cwd: string): void {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${(result.stderr || result.stdout).trim()}`);
}

const userDoc = (id: string, name: string, email: string) => `---\nkind: user\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} uses Katy`)}\nscopes:\n  - ${CAPE_ID}:\n      canonical: true\nmeta:\n  email: ${email}\n---\n\n# ${name}\n`;

/** A hero with two katy:users, ada@example.com and grace@example.com, and a user directory of its own. */
function hero(t: TestContext): { ctx: Ctx; adaPath: string } {
	const temp = mkdtempSync(join(tmpdir(), "katy-front-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const previous = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = join(temp, "user-dir");
	t.after(() => (previous === undefined ? delete process.env.NOSEDIVE_USER_DIR : (process.env.NOSEDIVE_USER_DIR = previous)));
	const dir = join(temp, "hero");
	const files: Record<string, string> = {
		".nosedive/config.yaml": `id: ${HERO}\nworkspace: ./workspace\nroots:\n  - self/${HERO}.md\n`,
		[`self/${HERO}.md`]: `---\nkind: hero\nid: ${HERO}\nname: front-hero\ngist: "front-hero root"\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# front-hero\n`,
		[`self/${ADA}.md`]: userDoc(ADA, "Ada Example", "ada@example.com"),
		[`self/${GRACE}.md`]: userDoc(GRACE, "Grace Example", "grace@example.com"),
	};
	mkdirSync(dir, { recursive: true });
	git(["init", "-q", "-b", "main"], dir);
	for (const [file, contents] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, file)), { recursive: true });
		writeFileSync(join(dir, file), contents);
	}
	git(["add", "-A"], dir);
	git(["-c", "user.name=Katy Test", "-c", "user.email=katy@example.test", "commit", "-q", "-m", "fixture"], dir);
	return { ctx: { cwd: dir, capes: [], out: () => undefined, err: () => undefined, stdin: async () => "" }, adaPath: join(dir, "self", `${ADA}.md`) };
}

type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: string };

/** What a stand-in OpenCode does, by path; each answers as the instance it is. */
function standIn(key: string, seen: Seen[], port: () => number): Server {
	return createServer((req, res) => {
		let body = "";
		req.on("data", (chunk: Buffer) => (body += chunk));
		req.on("end", () => {
			seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
			const path = req.url!.split("?")[0]!;
			if (path === "/stream" || path === "/event") {
				res.writeHead(200, { "content-type": "text/event-stream" });
				res.write("data: first\n\n");
				const later = setTimeout(() => res.end("data: last\n\n"), 3000);
				res.on("close", () => clearTimeout(later));
			} else if (path === "/redirect") {
				res.writeHead(302, { location: `http://127.0.0.1:${port()}/next` });
				res.end();
			} else if (path === "/cookie") {
				res.writeHead(200, { "set-cookie": ["katy_session=planted; Path=/", "katy_visit=; Max-Age=0", "other=fine; Path=/"] });
				res.end("cookie");
			} else if (path === "/permission") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify([{ id: "per_run", permission: "katy_run" }, { id: "per_read", permission: "katy_read" }]));
			} else {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ key, method: req.method, url: req.url, body }));
			}
		});
	});
}

type Harness = {
	address: { port: number };
	started: string[];
	seen: Map<string, Seen[]>;
	instances: Instances;
	servers: Map<string, Server>;
	lookups: { users: number; checks: number };
	clock: { now(): number; advance(ms: number): void };
	logs: string[];
	ctx: Ctx;
	adaPath: string;
	die(key: string): void;
	front: ReturnType<typeof createFront>;
};

async function harness(t: TestContext, options: { minSignInMs?: number } = {}): Promise<Harness> {
	const { ctx, adaPath } = hero(t);
	let at = 10_000_000;
	const clock = { now: () => at, advance: (ms: number) => void (at += ms) };
	const started: string[] = [];
	const seen = new Map<string, Seen[]>();
	const servers = new Map<string, Server>();
	const ends = new Map<string, () => void>();
	const logs: string[] = [];
	const lookups = { users: 0, checks: 0 };
	const start = async (key: string): Promise<RunningInstance> => {
		started.push(key);
		const calls: Seen[] = [];
		let port = 0;
		const server = standIn(key, calls, () => port);
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		port = (server.address() as { port: number }).port;
		seen.set(key, calls);
		servers.set(key, server);
		let end!: () => void;
		const exited = new Promise<void>((resolve) => (end = resolve));
		ends.set(key, end);
		const stop = async () => {
			server.closeAllConnections();
			await new Promise<void>((done) => server.close(() => done()));
			end();
		};
		t.after(stop);
		return { port, stop, exited };
	};
	const instances = createInstances(start, { now: clock.now, keepAlive: (key) => key === "guest", log: (line) => logs.push(line) });
	const auth: Auth = {
		check: (email, code) => (lookups.checks++, checkCode(ctx, email, code)),
		user: (token) => (lookups.users++, userForSession(ctx, token)),
		end: (token) => void endSession(ctx, token),
	};
	const front = createFront({ auth, instances, log: (line) => logs.push(line), now: clock.now, minSignInMs: options.minSignInMs ?? 0 });
	await new Promise<void>((done) => front.server.listen(0, "127.0.0.1", done));
	t.after(async () => {
		front.server.closeAllConnections();
		await new Promise<void>((done) => front.server.close(() => done()));
		await instances.stopAll();
	});
	return { address: front.server.address() as { port: number }, started, seen, instances, servers, lookups, clock, logs, ctx, adaPath, die: (key) => ends.get(key)!(), front };
}

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };

/** One browser: a cookie jar, and requests that say what a browser does. */
function browser(h: Harness) {
	const jar = new Map<string, string>();
	const send = (method: string, path: string, options: { headers?: Record<string, string>; body?: string; cookies?: boolean } = {}): Promise<Reply> =>
		new Promise((resolve, reject) => {
			const headers: Record<string, string> = { host: `katy.test:${h.address.port}`, ...options.headers };
			if (options.cookies !== false && jar.size) headers.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
			if (options.body !== undefined) {
				headers["content-type"] ??= "application/x-www-form-urlencoded";
				headers["content-length"] = String(Buffer.byteLength(options.body));
			}
			const req = httpRequest({ host: "127.0.0.1", port: h.address.port, method, path, headers }, (res) => {
				let body = "";
				res.on("data", (chunk: Buffer) => (body += chunk));
				res.on("end", () => {
					for (const set of res.headers["set-cookie"] ?? []) {
						const [pair, ...attributes] = set.split(";").map((part) => part.trim());
						const [name, value] = [pair!.slice(0, pair!.indexOf("=")), pair!.slice(pair!.indexOf("=") + 1)];
						if (attributes.includes("Max-Age=0")) jar.delete(name);
						else jar.set(name, value);
					}
					resolve({ status: res.statusCode!, headers: res.headers, body });
				});
			});
			req.on("error", reject);
			req.end(options.body);
		});
	const document = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "sec-fetch-site": "same-origin", accept: "text/html" };
	return {
		jar,
		send,
		get: (path: string, headers: Record<string, string> = {}) => send("GET", path, { headers }),
		/** A page load. `typed` is one from the address bar. */
		page: (path: string, typed = false) => send("GET", path, { headers: { ...document, ...(typed ? { "sec-fetch-site": "none" } : {}) } }),
		post: (path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
			send("POST", path, { body: new URLSearchParams(form).toString(), headers: { origin: `http://katy.test:${h.address.port}`, ...headers } }),
	};
}

const who = (reply: Reply) => (JSON.parse(reply.body) as { key: string }).key;

/** Signs a browser in as an email through katy's pages, with a code the pilot's command would give. */
async function signIn(h: Harness, b: ReturnType<typeof browser>, email: string): Promise<Reply> {
	const issued = await issueCode(h.ctx, email);
	assert.ok(issued, `${email} is a user`);
	return b.post("/.katy/sign-in/code", { email, code: issued.code });
}

test("a browser with no sign-in is a guest: it reaches the guest instance, and no user's", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	const page = await b.page("/some/page");
	assert.equal(page.status, 200);
	assert.equal(who(page), "guest");
	assert.equal(who(await b.get("/session")), "guest");
	assert.deepEqual(h.started, ["guest"], "nothing else was started");
	// A cookie that is not a session is no better.
	b.jar.set("katy_session", "0".repeat(64));
	assert.equal(who(await b.page("/")), "guest");
	assert.equal(who(await b.get("/session", { cookie: "katy_session=garbage" })), "guest");
	assert.deepEqual(h.started, ["guest"]);
});

test("the sign-in pages give an unknown and a known email the same page, and a failed code one of the library's reasons", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	assert.match((await b.get("/.katy/sign-in")).body, /type="email"/);
	const unknown = await b.post("/.katy/sign-in", { email: "nobody@example.com" });
	const known = await b.post("/.katy/sign-in", { email: "ada@example.com" });
	assert.equal(unknown.status, 200);
	assert.equal(known.status, 200);
	assert.equal(unknown.body.replace("nobody@example.com", "X"), known.body.replace("ada@example.com", "X"), "the same page whatever the email");
	assert.match(known.body, /name="code"/);

	// No code was issued, to a known and an unknown email alike.
	const noCodeUnknown = await b.post("/.katy/sign-in/code", { email: "nobody@example.com", code: "123456" });
	const noCodeKnown = await b.post("/.katy/sign-in/code", { email: "grace@example.com", code: "123456" });
	for (const page of [noCodeUnknown, noCodeKnown]) assert.match(page.body, /Could not sign in: no code was issued\./);
	assert.equal(noCodeUnknown.body.replace("nobody@example.com", "X"), noCodeKnown.body.replace("grace@example.com", "X"));
	assert.equal(b.jar.size, 0, "nothing was signed in");

	// A wrong code, then five wrong ones.
	const issued = await issueCode(h.ctx, "ada@example.com");
	const wrong = issued!.code === "000000" ? "000001" : "000000";
	assert.match((await b.post("/.katy/sign-in/code", { email: "ada@example.com", code: wrong })).body, /Could not sign in: wrong code\./);
	for (let tries = 2; tries < MAX_CODE_ATTEMPTS; tries++) await b.post("/.katy/sign-in/code", { email: "ada@example.com", code: wrong });
	assert.match((await b.post("/.katy/sign-in/code", { email: "ada@example.com", code: wrong })).body, /Could not sign in: too many tries, ask for a new code\./);
	assert.match((await b.post("/.katy/sign-in/code", { email: "ada@example.com", code: issued!.code })).body, /no code was issued/, "even the right code is spent");
	assert.equal(b.jar.size, 0);

	// An expired code.
	const stale = await issueCode(h.ctx, "ada@example.com", () => new Date(Date.now() - 11 * 60 * 1000));
	assert.match((await b.post("/.katy/sign-in/code", { email: "ada@example.com", code: stale!.code })).body, /Could not sign in: expired\./);
	assert.deepEqual(h.logs.filter((line) => /failed sign-in/.test(line)).length > 0, true);
	assert.ok(h.logs.every((line) => !line.includes(issued!.code) && !line.includes(stale!.code)), "no code is logged");
});

test("a right code sets the long-lived HttpOnly cookie, and signing in is answering the question", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	const reply = await signIn(h, b, "ada@example.com");
	assert.equal(reply.status, 303);
	assert.equal(reply.headers.location, "/");
	const [session, visit] = reply.headers["set-cookie"]!;
	assert.match(session!, /^katy_session=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000$/);
	assert.match(visit!, /^katy_visit=[0-9a-f]{32}; Path=\/; HttpOnly; SameSite=Lax$/, "a session cookie");
	assert.doesNotMatch(session! + visit!, /Secure/);
	assert.ok(!h.logs.some((line) => line.includes(session!.split(";")[0]!.slice("katy_session=".length))), "the token is never logged");
	assert.ok(h.logs.includes("katy: signed in ada@example.com"));

	const page = await b.page("/");
	assert.equal(who(page), ADA, "straight to Ada's own instance");
	assert.deepEqual(h.started, [ADA]);
	assert.equal(who(await b.get("/session")), ADA);
});

test("a signed-in browser is asked who it continues as on arrival; yes reaches the user's instance, no the guest's", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	b.jar.delete("katy_visit"); // arriving again, in a browser that has closed
	const arrival = await b.page("/abc/session/ses_1?x=1");
	assert.equal(arrival.status, 302);
	assert.equal(arrival.headers.location, `/.katy/continuing?next=${encodeURIComponent("/abc/session/ses_1?x=1")}`);
	assert.deepEqual(h.started, [], "nothing was started for a question");
	const question = await b.get(arrival.headers.location!);
	assert.match(question.body, /Continuing as ada@example\.com\?/);
	assert.match(question.body, /name="next" value="\/abc\/session\/ses_1\?x=1"/);
	// A background request has no page to ask on.
	const background = await b.get("/session");
	assert.equal(background.status, 401);
	assert.match(background.body, /reload the page/);

	const yes = await b.post("/.katy/continuing", { answer: "yes", next: "/abc/session/ses_1?x=1" });
	assert.equal(yes.status, 303);
	assert.equal(yes.headers.location, "/abc/session/ses_1?x=1");
	assert.equal(who(await b.page("/abc/session/ses_1?x=1")), ADA);
	assert.deepEqual(h.started, [ADA]);

	// Another browser, with the same session: no.
	const c = browser(h);
	c.jar.set("katy_session", b.jar.get("katy_session")!);
	assert.equal((await c.page("/")).status, 302);
	const no = await c.post("/.katy/continuing", { answer: "no", next: "https://evil.example/" });
	assert.equal(no.headers.location, "/", "never another site");
	assert.equal(who(await c.page("/")), "guest");
	assert.equal(who(await c.get("/session")), "guest");
	assert.ok(c.jar.get("katy_session"), "no does not end the session");
	assert.deepEqual(h.started, [ADA, "guest"]);
});

test("thirty minutes without a request ask again, and a page from the address bar does too", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	assert.equal(who(await b.page("/")), ADA);
	h.clock.advance(VISIT_IDLE_MS - 1000);
	assert.equal(who(await b.page("/")), ADA, "a request keeps the visit going");
	h.clock.advance(VISIT_IDLE_MS - 1000);
	assert.equal(who(await b.page("/")), ADA, "and so does the next");
	h.clock.advance(VISIT_IDLE_MS);
	assert.equal((await b.page("/")).status, 302, "thirty idle minutes");
	assert.equal((await b.get("/session")).status, 401);
	await b.post("/.katy/continuing", { answer: "yes", next: "/" });
	assert.equal(who(await b.page("/")), ADA);

	// A fresh tab: typed in the address bar, with the browser saying so.
	const typed = await b.page("/", true);
	assert.equal(typed.status, 302, "asked again");
	await b.post("/.katy/continuing", { answer: "yes", next: "/" });
	assert.equal(who(await b.page("/")), ADA, "and a link inside the page is not a fresh tab");
	assert.equal(who(await b.get("/session")), ADA);
});

test("sign-out ends the session and clears both cookies, and the session is dead everywhere", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	const token = b.jar.get("katy_session")!;
	assert.equal(who(await b.page("/")), ADA);
	const out = await b.post("/.katy/sign-out", {});
	assert.equal(out.status, 303);
	assert.deepEqual(out.headers["set-cookie"]!.map((cookie) => cookie.split(";")[0]), ["katy_session=", "katy_visit="]);
	assert.ok(out.headers["set-cookie"]!.every((cookie) => /Max-Age=0/.test(cookie)));
	assert.equal(b.jar.size, 0);
	assert.equal(who(await b.page("/")), "guest");
	assert.ok(h.logs.includes("katy: signed out ada@example.com"));
	// The old token, replayed from elsewhere, is no use.
	const replay = browser(h);
	replay.jar.set("katy_session", token);
	assert.equal(who(await replay.page("/")), "guest");
});

test("session lookups are cached for a minute, and a dropped katy:user loses access within it", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	const before = h.lookups.users;
	for (let request = 0; request < 20; request++) assert.equal(who(await b.get("/session")), ADA);
	assert.ok(h.lookups.users - before <= 1, `twenty requests, ${h.lookups.users - before} lookups`);
	const settled = h.lookups.users;
	for (let request = 0; request < 5; request++) await b.get("/session");
	assert.equal(h.lookups.users, settled, "a cached session costs no file or database work");

	// The pilot drops Ada's doc.
	unlinkSync(h.adaPath);
	h.clock.advance(SESSION_CACHE_MS - 1000);
	assert.equal(who(await b.get("/session")), ADA, "still within the cache");
	h.clock.advance(1000);
	assert.equal(who(await b.get("/session")), "guest", "a minute later it is gone");
	assert.equal(who(await b.page("/")), "guest");
	assert.ok(h.lookups.users > settled);
	const after = h.lookups.users;
	for (let request = 0; request < 5; request++) await b.get("/session");
	assert.equal(h.lookups.users, after, "a session that is gone is remembered as gone, so a bad cookie is no work either");
});

test("two simultaneous first requests start one instance", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	const replies = await Promise.all([b.get("/session"), b.get("/session"), b.get("/session"), b.page("/")]);
	assert.deepEqual(replies.map(who), [ADA, ADA, ADA, ADA]);
	assert.deepEqual(h.started, [ADA]);
	const guests = await Promise.all([browser(h).get("/a"), browser(h).get("/b")]);
	assert.deepEqual(guests.map(who), ["guest", "guest"]);
	assert.deepEqual(h.started, [ADA, "guest"]);
});

test("a user's idle instance is stopped and the next request starts it again; one that dies is started again too", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	await b.get("/session");
	const guest = browser(h);
	await guest.get("/session");
	assert.deepEqual(h.started, [ADA, "guest"]);
	h.clock.advance(IDLE_MS - 1000);
	assert.deepEqual(await h.instances.sweep(), []);
	// The question is asked again after thirty minutes, so ask the visit to go on: a request now.
	await b.get("/session");
	h.clock.advance(IDLE_MS);
	assert.deepEqual(await h.instances.sweep(), [ADA, ], "the guest's stays");
	assert.equal(h.instances.running("guest") !== undefined, true);
	assert.equal(h.instances.running(ADA), undefined);
	assert.equal((await b.get("/session")).status, 401, "the visit is over too: asked again");
	await b.post("/.katy/continuing", { answer: "yes", next: "/" });
	assert.equal(who(await b.get("/session")), ADA);
	assert.deepEqual(h.started, [ADA, "guest", ADA], "started again");

	h.die(ADA);
	await sleep(20);
	assert.equal(h.instances.running(ADA), undefined);
	assert.equal(who(await b.get("/session")), ADA, "the next request starts it");
	assert.deepEqual(h.started, [ADA, "guest", ADA, ADA]);
	assert.ok(h.logs.some((line) => /OpenCode for .* ended by itself/.test(line)));
	assert.equal(who(await guest.get("/session")), "guest", "katy kept running");
});

test("an instance that does not start is a page and not a crash, and the next request tries again", async (t) => {
	const { ctx } = hero(t);
	let attempts = 0;
	const instances = createInstances(async () => {
		attempts++;
		throw new Error("opencode exited with code 3 before it answered");
	});
	const lines: string[] = [];
	const front = createFront({ auth: { check: (email, code) => checkCode(ctx, email, code), user: (token) => userForSession(ctx, token), end: () => undefined }, instances, log: (line) => lines.push(line) });
	await new Promise<void>((done) => front.server.listen(0, "127.0.0.1", done));
	t.after(() => {
		front.server.closeAllConnections();
		front.server.close();
	});
	const port = (front.server.address() as { port: number }).port;
	const get = () => new Promise<Reply>((resolve) => httpRequest({ host: "127.0.0.1", port, path: "/" }, (res) => {
		let body = "";
		res.on("data", (chunk: Buffer) => (body += chunk));
		res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
	}).end());
	assert.equal((await get()).status, 502);
	assert.equal((await get()).status, 502);
	assert.equal(attempts, 2);
	assert.match(lines[0]!, /could not start OpenCode for guest: opencode exited with code 3/);
});

test("the event stream reaches the client as it is produced, not at the end, and is not use", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await b.get("/warm");
	const times = await new Promise<{ first: number; last: number; chunks: string[] }>((resolve, reject) => {
		const begun = Date.now();
		const chunks: string[] = [];
		let first = 0;
		const req = httpRequest({ host: "127.0.0.1", port: h.address.port, path: "/stream", headers: { host: "katy.test" } }, (res) => {
			res.on("data", (chunk: Buffer) => {
				if (!first) first = Date.now() - begun;
				chunks.push(chunk.toString());
			});
			res.on("end", () => resolve({ first, last: Date.now() - begun, chunks }));
		});
		req.on("error", reject);
		req.end();
	});
	assert.match(times.chunks[0]!, /data: first/);
	assert.ok(times.first < 2000, `the first event after ${times.first} ms`);
	assert.ok(times.last >= 2900, `the last after ${times.last} ms: the first did not wait for it`);
	assert.deepEqual(times.chunks.join(""), "data: first\n\ndata: last\n\n");

	// An event stream does not start an instance that is not up, and does not keep one up.
	const c = browser(h);
	await signIn(h, c, "grace@example.com");
	const refused = await c.get("/event");
	assert.equal(refused.status, 503);
	assert.equal(refused.headers["retry-after"], "5");
	assert.deepEqual(h.started, ["guest"], "grace's instance was not started by a stream");
});

test("a WebSocket upgrade is refused, since OpenCode's only one is its terminal, a shell on this machine", async (t) => {
	const h = await harness(t);
	const reply = await new Promise<string>((resolve, reject) => {
		const socket = connect(h.address.port, "127.0.0.1", () => socket.write("GET /pty/pty_1/connect HTTP/1.1\r\nHost: katy.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"));
		let text = "";
		socket.on("data", (chunk) => (text += chunk));
		socket.on("end", () => resolve(text));
		socket.on("error", reject);
	});
	assert.match(reply, /^HTTP\/1\.1 403 Forbidden/);
	assert.deepEqual(h.started, [], "nothing was asked of an instance");
	const b = browser(h);
	assert.equal((await b.get("/pty/shells")).status, 403);
	assert.equal((await b.send("POST", "/pty", { body: "{}" })).status, 403);
	assert.equal((await b.send("POST", "/api/pty", { body: "{}" })).status, 403);
	assert.deepEqual(h.started, []);
});

test("katy's cookie is not passed to OpenCode, OpenCode cannot set or clear it, and Host is the instance's", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	b.jar.set("other", "1");
	b.jar.set("x", "2");
	const echoed = await b.get("/echo", { origin: `http://katy.test:${h.address.port}`, referer: `http://katy.test:${h.address.port}/page` });
	assert.equal(who(echoed), ADA);
	const seen = h.seen.get(ADA)!.at(-1)!;
	assert.equal(seen.headers.cookie, "other=1; x=2", "katy's two are gone, the rest stays");
	const port = (h.servers.get(ADA)!.address() as { port: number }).port;
	assert.equal(seen.headers.host, `127.0.0.1:${port}`);
	assert.equal(seen.headers.origin, `http://127.0.0.1:${port}`);
	assert.equal(seen.headers.referer, `http://127.0.0.1:${port}/page`);

	const before = new Map(b.jar);
	const set = await b.get("/cookie");
	assert.deepEqual(set.headers["set-cookie"], ["other=fine; Path=/"], "OpenCode's own cookie passes, katy's two do not");
	assert.deepEqual(b.jar.get("katy_session"), before.get("katy_session"), "the session was not replaced or cleared");
	assert.deepEqual(b.jar.get("katy_visit"), before.get("katy_visit"));

	const redirect = await b.get("/redirect");
	assert.equal(redirect.headers.location, "/next", "no redirect to an address only katy can reach");

	const nobody = browser(h);
	await nobody.get("/echo", { cookie: "katy_session=x" });
	assert.equal(h.seen.get("guest")!.at(-1)!.headers.cookie, undefined, "no cookie header at all when only katy's were there");
});

test("an always reply to the run tool's approval is passed on as once, on each route OpenCode has for it, and nothing else is", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	const sent = () => JSON.parse(h.seen.get(ADA)!.at(-1)!.body) as Record<string, unknown>;
	const json = { "content-type": "application/json" };

	await b.send("POST", "/permission/per_run/reply", { headers: json, body: JSON.stringify({ reply: "always", message: "ok" }) });
	assert.deepEqual(sent(), { reply: "once", message: "ok" }, "the reply on the current route");
	assert.equal(h.seen.get(ADA)!.at(-1)!.headers["content-length"], String(Buffer.byteLength(h.seen.get(ADA)!.at(-1)!.body)), "and the length is the new body's");
	await b.send("POST", "/session/ses_1/permissions/per_run", { headers: json, body: JSON.stringify({ response: "always" }) });
	assert.deepEqual(sent(), { response: "once" }, "the old route");
	await b.send("POST", "/api/session/ses_1/permission/per_run/reply", { headers: json, body: JSON.stringify({ reply: "always" }) });
	assert.deepEqual(sent(), { reply: "once" }, "the v2 route");
	assert.equal(h.logs.filter((line) => /"always" reply for the run tool on as "once"/.test(line)).length, 3);

	// Left alone: other answers, another tool's request, a request OpenCode does not list is taken for the run tool's, other routes, other methods.
	await b.send("POST", "/permission/per_run/reply", { headers: json, body: JSON.stringify({ reply: "once" }) });
	assert.deepEqual(sent(), { reply: "once" });
	await b.send("POST", "/permission/per_run/reply", { headers: json, body: JSON.stringify({ reply: "reject", message: "no" }) });
	assert.deepEqual(sent(), { reply: "reject", message: "no" });
	await b.send("POST", "/permission/per_read/reply", { headers: json, body: JSON.stringify({ reply: "always" }) });
	assert.deepEqual(sent(), { reply: "always" }, "another tool's");
	await b.send("POST", "/permission/per_unknown/reply", { headers: json, body: JSON.stringify({ reply: "always" }) });
	assert.deepEqual(sent(), { reply: "once" }, "one that cannot be placed is not let through as always");
	await b.send("POST", "/session/ses_1/message", { headers: json, body: JSON.stringify({ reply: "always", text: "always" }) });
	assert.deepEqual(sent(), { reply: "always", text: "always" }, "any other route, whatever its body says");
	await b.send("POST", "/permission/per_run/reply", { headers: json, body: "not json always" });
	assert.equal(h.seen.get(ADA)!.at(-1)!.body, "not json always", "a body that is no JSON goes as it came");
	await b.send("PUT", "/permission/per_run/reply", { headers: json, body: JSON.stringify({ reply: "always" }) });
	assert.deepEqual(sent(), { reply: "always" }, "another method");
});

test("the pieces of the approval rewrite and the routes katy does not pass on", () => {
	assert.deepEqual(approvalReply("POST", "/permission/per_1/reply"), { id: "per_1", field: "reply" });
	assert.deepEqual(approvalReply("POST", "/session/ses_1/permissions/per_1"), { id: "per_1", field: "response" });
	assert.deepEqual(approvalReply("POST", "/api/session/ses_1/permission/per_1/reply"), { id: "per_1", field: "reply" });
	assert.equal(approvalReply("GET", "/permission/per_1/reply"), undefined);
	assert.equal(approvalReply("POST", "/permission"), undefined);
	assert.equal(alwaysToOnce('{"reply":"always"}', "reply"), '{"reply":"once"}');
	assert.equal(alwaysToOnce('{"response":"always"}', "reply"), undefined, "the other route's field");
	assert.equal(alwaysToOnce("[1]", "reply"), undefined);
	assert.equal(alwaysToOnce("", "reply"), undefined);
	assert.equal(pendingPermission([{ id: "a", permission: "katy_run" }, { id: "b" }], "a"), "katy_run");
	assert.equal(pendingPermission([{ id: "b" }], "b"), undefined);
	assert.equal(pendingPermission({}, "a"), undefined);

	assert.equal(normalPath("/a//b/?x=1"), "/a/b");
	assert.equal(normalPath("/%70ty/x"), "/pty/x", "decoded as OpenCode would route it");
	assert.equal(normalPath("//pty"), "/pty");
	assert.equal(normalPath("/a/../pty"), undefined);
	assert.equal(normalPath("/a/%2e%2e/pty"), undefined);
	assert.equal(normalPath("/a%5cb"), undefined);
	assert.equal(normalPath("/%zz"), undefined);
	assert.equal(normalPath("/"), "/");
	for (const [method, path] of [["GET", "/pty"], ["POST", "/pty"], ["GET", "/pty/shells"], ["DELETE", "/pty/p1"], ["GET", "/api/pty"], ["POST", "/session/s1/shell"], ["PATCH", "/config"], ["PATCH", "/global/config"], ["POST", "/mcp"], ["PUT", "/auth/x"], ["POST", "/global/upgrade"], ["POST", "/global/dispose"], ["POST", "/instance/dispose"], ["POST", "/vcs/apply"], ["POST", "/tui/execute-command"], ["POST", "/experimental/worktree"], ["POST", "/api/credential/c"], ["POST", "/PTY"]] as const) {
		assert.ok(refusedRoute(method, path), `${method} ${path}`);
	}
	for (const [method, path] of [["GET", "/"], ["GET", "/session"], ["POST", "/session"], ["POST", "/session/s1/message"], ["POST", "/session/s1/prompt_async"], ["GET", "/config"], ["GET", "/global/config"], ["GET", "/mcp"], ["GET", "/event"], ["POST", "/permission/p1/reply"], ["GET", "/assets/index.js"], ["GET", "/pty-notes"], ["POST", "/session/s1/abort"]] as const) {
		assert.equal(refusedRoute(method, path), undefined, `${method} ${path}`);
	}
	for (const path of ["/event", "/global/event", "/api/event", "/api/session/s1/event"]) assert.equal(isEventStream(path), true, path);
	for (const path of ["/session", "/event/x", "/api/session/s1/prompt", "/events"]) assert.equal(isEventStream(path), false, path);

	const up = upstreamHeaders({ host: "katy.test:4747", connection: "keep-alive", upgrade: "websocket", cookie: "katy_session=a; k=1", origin: "http://other.example", "x-opencode-directory": "/d" }, 5555);
	assert.deepEqual(up, { host: "127.0.0.1:5555", cookie: "k=1", origin: "http://other.example", "x-opencode-directory": "/d" });
	const down = downstreamHeaders({ connection: "close", "transfer-encoding": "chunked", "content-type": "text/html", location: "http://127.0.0.1:5555/x", "set-cookie": ["katy_visit=1", "a=b"] });
	assert.deepEqual(down, { "content-type": "text/html", location: "/x", "set-cookie": ["a=b"] });
	assert.equal(downstreamHeaders({ "set-cookie": ["katy_session=1"] })["set-cookie"], undefined);
});

test("state-changing requests to katy's routes from another site are refused, and nothing happens", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	await signIn(h, b, "ada@example.com");
	const token = b.jar.get("katy_session")!;
	const evil = { origin: "http://evil.example" };
	for (const [path, form] of [["/.katy/sign-out", {}], ["/.katy/continuing", { answer: "no", next: "/" }], ["/.katy/sign-in", { email: "ada@example.com" }], ["/.katy/sign-in/code", { email: "ada@example.com", code: "123456" }]] as const) {
		const reply = await b.post(path, form, evil);
		assert.equal(reply.status, 403, path);
		assert.match(reply.body, /another site/);
		assert.equal(b.jar.get("katy_session"), token, `${path} changed nothing`);
	}
	assert.equal((await b.post("/.katy/sign-out", {}, { origin: "null" })).status, 403);
	assert.equal((await b.send("POST", "/.katy/sign-out", { headers: { "sec-fetch-site": "cross-site" }, body: "" })).status, 403);
	assert.equal(who(await b.page("/")), ADA, "still signed in");
	assert.equal((await b.post("/.katy/sign-out", {}, { origin: `http://katy.test:${h.address.port}` })).status, 303, "the same origin is let through");
});

test("katy's own pages: the way in for a guest, no other method, nothing under the prefix goes to OpenCode", async (t) => {
	const h = await harness(t);
	const b = browser(h);
	const home = await b.get("/.katy/");
	assert.equal(home.status, 200);
	assert.match(home.body, /You are a guest/);
	assert.match(home.body, /href="\/\.katy\/sign-in"/);
	assert.equal((await b.get("/.katy")).status, 200);
	assert.match(home.headers["content-security-policy"] as string, /default-src 'none'/);
	assert.equal(home.headers["cache-control"], "no-store");
	assert.equal((await b.get("/.katy/nothing")).status, 404);
	assert.equal((await b.get("/%2ekaty/sign-in")).status, 200, "an encoded prefix is still katy's");
	assert.equal((await b.send("PUT", "/.katy/sign-in", { body: "" })).status, 405);
	assert.equal((await b.get("/.katy/continuing")).status, 302, "no question without a session");
	assert.equal((await b.get("/a/../.katy/")).status, 400);
	assert.deepEqual(h.started, [], "none of it touched an instance");
	const signedIn = browser(h);
	await signIn(h, signedIn, "ada@example.com");
	assert.match((await signedIn.get("/.katy/")).body, /signed in as <b>ada@example\.com<\/b>/);
});

test("a code check takes as long for an unknown email as for one with a code, so time tells nothing", async (t) => {
	const h = await harness(t, { minSignInMs: 400 });
	const b = browser(h);
	await issueCode(h.ctx, "ada@example.com");
	const timed = async (email: string) => {
		const begun = Date.now();
		await b.post("/.katy/sign-in/code", { email, code: "000000" });
		return Date.now() - begun;
	};
	const unknown = await timed("nobody@example.com");
	const known = await timed("ada@example.com");
	assert.ok(unknown >= 390, `unknown took ${unknown} ms`);
	assert.ok(known >= 390, `known took ${known} ms`);
	assert.ok(Math.abs(unknown - known) < 250, `${unknown} ms against ${known} ms`);
});
