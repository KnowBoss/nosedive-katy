import { randomBytes } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

/**
 * Where katy's own pages live. OpenCode's routes are its API (`/session`, `/event`, `/pty`, ...), its assets and its UI's directory slugs, which are base64 and never start with a dot, so nothing of OpenCode's can sit here.
 *
 * @see kb/01a1dfe2-9996-7294-8d91-9746b2006348.md
 */
export const PREFIX = "/.katy";
export const SESSION_COOKIE = "katy_session";
export const VISIT_COOKIE = "katy_visit";
/** As long as the library keeps an idle session. */
export const SESSION_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
export const VISIT_IDLE_MS = 30 * 60 * 1000;
/** The guest's answer to "continuing as", and the key of the guest instance. */
export const AS_GUEST = "guest";

/** The cookies a Cookie header holds, by name. */
export function parseCookies(header: string | undefined): Record<string, string> {
	const found: Record<string, string> = {};
	for (const part of (header ?? "").split(";")) {
		const at = part.indexOf("=");
		if (at < 0) continue;
		const name = part.slice(0, at).trim();
		if (name && !(name in found)) found[name] = part.slice(at + 1).trim();
	}
	return found;
}

/** A Cookie header without katy's own cookies, which OpenCode has no business with; undefined when nothing else is left. */
export function withoutKatyCookies(header: string | undefined): string | undefined {
	const kept = (header ?? "").split(";").map((part) => part.trim()).filter((part) => part && ![SESSION_COOKIE, VISIT_COOKIE].includes(part.split("=")[0]!.trim()));
	return kept.length ? kept.join("; ") : undefined;
}

/** A Set-Cookie value for katy's cookie: `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Max-Age` unless it is a session cookie. No `Secure`: katy is plain HTTP on the home network. */
export function setCookie(name: string, value: string, maxAgeSeconds?: number): string {
	return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${maxAgeSeconds === undefined ? "" : `; Max-Age=${maxAgeSeconds}`}`;
}

export const clearCookie = (name: string) => `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

/**
 * Whether a state-changing request to katy's own routes came from another site.
 *
 * The browser's `Origin` must be katy's own host; failing that, `Sec-Fetch-Site` must say same-origin or none. A request with neither header is no browser's cross-site form, which always has one, so it is let through. `SameSite=Lax` on the cookies is the second lock.
 */
export function crossSite(headers: IncomingHttpHeaders): boolean {
	if (headers.origin !== undefined) {
		try {
			return !headers.host || new URL(headers.origin).host.toLowerCase() !== headers.host.toLowerCase();
		} catch {
			return true;
		}
	}
	const site = headers["sec-fetch-site"];
	return site !== undefined && site !== "same-origin" && site !== "none";
}

/** A place to go back to after a form: a path on this site, never another site's. */
export function safeNext(next: string | undefined): string {
	return next && /^\/(?![/\\])[^\r\n]*$/.test(next) && !next.startsWith(`${PREFIX}/`) && next !== PREFIX ? next : "/";
}

const header = (headers: IncomingHttpHeaders, name: string) => {
	const value = headers[name];
	return Array.isArray(value) ? value[0] : value;
};

/** A page load, which a browser can be sent elsewhere for, unlike a background request. */
export function isDocumentRequest(method: string | undefined, headers: IncomingHttpHeaders): boolean {
	if (method !== "GET") return false;
	const dest = header(headers, "sec-fetch-dest");
	return dest !== undefined ? dest === "document" : (header(headers, "accept") ?? "").includes("text/html");
}

/** A page loaded from the address bar, a bookmark or a new tab, not by a link or a script of any page: the browser says `Sec-Fetch-Site: none`. */
export function isFreshNavigation(headers: IncomingHttpHeaders): boolean {
	return header(headers, "sec-fetch-mode") === "navigate" && header(headers, "sec-fetch-dest") === "document" && header(headers, "sec-fetch-site") === "none";
}

export type Visit = { as: string; last: number; active: number };

/**
 * What katy remembers of the "continuing as" answers: a visit is a browser's answer, for a user or as a guest, and ends after thirty minutes without a request.
 *
 * A request still in flight (a long answer being generated) keeps the visit alive, whatever its start was.
 *
 * @see kb/01a1dfe2-9996-7294-8d91-9746b2006348.md
 */
export function i01a1dfe2999672948d919746b2006348(now: () => number = Date.now, idleMs = VISIT_IDLE_MS) {
	const visits = new Map<string, Visit>();
	const alive = (visit: Visit) => visit.active > 0 || now() - visit.last < idleMs;
	return {
		/** Records an answer, for a user's quid or `guest`, and returns the id for the browser's cookie. */
		answer(as: string): string {
			const id = randomBytes(16).toString("hex");
			visits.set(id, { as, last: now(), active: 0 });
			return id;
		},
		/** The visit, unless there is none or it has ended. */
		current(id: string | undefined): Visit | undefined {
			const visit = id === undefined ? undefined : visits.get(id);
			if (!visit || alive(visit)) return visit;
			visits.delete(id!);
			return undefined;
		},
		/** A request is in flight for the visit; returns what ends it. */
		begin(id: string): () => void {
			const visit = visits.get(id);
			if (!visit) return () => undefined;
			visit.active += 1;
			visit.last = now();
			return () => {
				visit.active -= 1;
				visit.last = now();
			};
		},
		drop(id: string | undefined): void {
			if (id !== undefined) visits.delete(id);
		},
		/** Forgets visits that have ended. */
		prune(): void {
			for (const [id, visit] of visits) if (!alive(visit)) visits.delete(id);
		},
		get size() {
			return visits.size;
		},
	};
}

export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

const STYLE = `
body { font: 16px/1.5 system-ui, sans-serif; max-width: 28rem; margin: 0 auto; padding: 1rem; }
h1 { font-size: 1.4rem; }
input, button { font: inherit; width: 100%; box-sizing: border-box; padding: .6rem; margin: .3rem 0; min-height: 2.75rem; }
.error { color: #b00020; }
a { color: inherit; }
`;

/** A whole page: plain HTML, one inline style, no script, nothing fetched from anywhere. */
function layout(title: string, body: string): string {
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><h1>${escapeHtml(title)}</h1>
${body}
</body></html>
`;
}

const form = (action: string, fields: string) => `<form method="post" action="${PREFIX}/${action}">${fields}</form>`;
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;

/** The sign-in page: an email. */
export function signInPage(): string {
	return layout("Sign in to katy", `<p>Enter your email address. The person who runs katy gives you a code for it.</p>
${form("sign-in", `<label>Email<input type="email" name="email" autocomplete="email" required autofocus></label><button type="submit">Next</button>`)}`);
}

/** The page after an email, the same whatever the email was; `reason` is a library's reason for a failed code. */
export function codePage(email: string, reason?: string): string {
	return layout("Enter your code", `${reason ? `<p class="error">Could not sign in: ${escapeHtml(reason)}.</p>` : ""}<p>Enter the six-digit code the person who runs katy gave you.</p>
${form("sign-in/code", `${hidden("email", email)}<label>Code<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus></label><button type="submit">Sign in</button>`)}
<p><a href="${PREFIX}/sign-in">Use another email</a></p>`);
}

/** "Continuing as <email>?", with where to go afterwards. */
export function continuingPage(email: string, next: string): string {
	const answer = (value: string, label: string) => form("continuing", `${hidden("next", next)}<button type="submit" name="answer" value="${value}">${label}</button>`);
	return layout(`Continuing as ${email}?`, `${answer("yes", "Yes")}${answer("no", "No, continue as a guest")}
${form("sign-out", `<button type="submit">Sign out</button>`)}`);
}

/** Who you are, and the way to sign in or out: what a guest finds at the prefix. */
export function statusPage(email: string | undefined): string {
	return email
		? layout("katy", `<p>You are signed in as <b>${escapeHtml(email)}</b>.</p><p><a href="/">Open katy</a></p>${form("sign-out", `<button type="submit">Sign out</button>`)}`)
		: layout("katy", `<p>You are a guest: you can ask katy questions, and nothing can be changed.</p><p><a href="${PREFIX}/sign-in">Sign in</a> to change things.</p><p><a href="/">Open katy</a></p>`);
}

export const createVisits = i01a1dfe2999672948d919746b2006348;

export const messagePage =(title: string, text: string) => layout(title, `<p>${escapeHtml(text)}</p>`);
