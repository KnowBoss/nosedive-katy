import { createServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { CodeCheck, KatyUser } from "./iab0c6affda0159e09418d7c49bbebd4d.ts";
import { GUEST, toolName } from "./ia1126bbfe605526e9ea7455c4cef546b.ts";
import type { Instances } from "./i01a1dfe288117e21887d89e1d35a9f0d.ts";
import {
	AS_GUEST,
	clearCookie,
	codePage,
	continuingPage,
	createVisits,
	crossSite,
	isDocumentRequest,
	isFreshNavigation,
	messagePage,
	parseCookies,
	PREFIX,
	safeNext,
	SESSION_COOKIE,
	SESSION_MAX_AGE_SECONDS,
	setCookie,
	signInPage,
	statusPage,
	VISIT_COOKIE,
	withoutKatyCookies,
} from "./i01a1dfe2999672948d919746b2006348.ts";

/** How long a session's user is remembered, so the proxy does no file or database work per request. A removed `katy:user` loses access within this. */
export const SESSION_CACHE_MS = 60 * 1000;
const SESSION_CACHE_MAX = 500;
/** Every code check takes at least this long, so the time does not tell a known email from an unknown one. */
export const SIGN_IN_MIN_MS = 600;
const MAX_FORM_BYTES = 8192;
const MAX_APPROVAL_BYTES = 65536;

/** What the front needs of the sign-in library, as plain functions. */
export type Auth = {
	check(email: string, code: string): Promise<CodeCheck>;
	user(token: string): Promise<KatyUser | undefined>;
	end(token: string): void;
};

export type FrontDeps = {
	auth: Auth;
	instances: Instances;
	/** One line for stderr. */
	log: (line: string) => void;
	now?: () => number;
	minSignInMs?: number;
	sessionCacheMs?: number;
};

export type Front = { server: Server; sweep(): void };

/** The path of a request target as OpenCode would route it: no query, decoded, slashes collapsed; undefined for a path with dot segments, a backslash or a NUL, which is refused. */
export function normalPath(target: string): string | undefined {
	const query = target.indexOf("?");
	let path = query < 0 ? target : target.slice(0, query);
	try {
		path = decodeURIComponent(path);
	} catch {
		return undefined;
	}
	if (/[\\\0]/.test(path) || path.split("/").some((segment) => segment === "." || segment === "..")) return undefined;
	path = path.replace(/\/{2,}/g, "/");
	return path.length > 1 ? path.replace(/\/+$/, "") : path || "/";
}

/**
 * Routes of OpenCode's API that katy does not pass on, because each does what the config's permissions are there to prevent, and is not governed by them.
 *
 * A terminal is a shell on this machine; `shell` runs a command; a config patch rewrites the permissions; adding an MCP server starts a program. Those were found in the OpenAPI document of 1.19.5, not guessed. The UI shows an error where it uses one.
 *
 * @returns Why a request is refused, or undefined.
 * @see kb/01a1dfe2-9b0b-7d45-b972-7080c9c2a0b2.md
 */
export function refusedRoute(method: string, path: string): string | undefined {
	const p = path.toLowerCase();
	const m = method.toUpperCase();
	if (/^\/(api\/)?pty(\/|$)/.test(p)) return "the terminal is a shell on the machine katy runs on";
	if (m === "POST" && /^\/session\/[^/]+\/shell$/.test(p)) return "running a shell command is not available";
	if (m === "PATCH" && /^\/(global\/)?config$/.test(p)) return "the configuration cannot be changed from here";
	if (m === "POST" && p === "/mcp") return "adding a tool server starts a program";
	if (/^\/auth(\/|$)/.test(p) || /^\/api\/(integration|credential)(\/|$)/.test(p)) return "credentials cannot be changed from here";
	if (m === "POST" && /^\/(global\/(dispose|upgrade)|instance\/dispose)$/.test(p)) return "the OpenCode behind katy cannot be restarted or upgraded from here";
	if (m === "POST" && p === "/vcs/apply") return "applying a patch is not available";
	if (/^\/tui(\/|$)/.test(p) || /^\/experimental\/(worktree|workspace|project)(\/|$)/.test(p)) return "that part of OpenCode's API is not available";
	return undefined;
}

/** A request for OpenCode's event stream, held open for as long as a tab is: it is not use, so it neither keeps an instance up nor starts one. */
export const isEventStream = (path: string) => /^\/(global\/|api\/)?event$/.test(path) || /^\/api\/session\/[^/]+\/event$/.test(path);

/** The route by which OpenCode's UI answers a permission request, with the request's id and the body field that holds the answer; the three OpenCode 1.19.5 has. */
export function approvalReply(method: string, path: string): { id: string; field: "reply" | "response" } | undefined {
	if (method !== "POST") return undefined;
	const v1 = /^\/permission\/([^/]+)\/reply$/.exec(path);
	if (v1) return { id: v1[1]!, field: "reply" };
	const old = /^\/session\/[^/]+\/permissions\/([^/]+)$/.exec(path);
	if (old) return { id: old[1]!, field: "response" };
	const v2 = /^\/api\/session\/[^/]+\/permission\/([^/]+)\/reply$/.exec(path);
	if (v2) return { id: v2[1]!, field: "reply" };
	return undefined;
}

/** The body of an approval reply with "always" turned into "once", or undefined when it says anything else or is no JSON object. */
export function alwaysToOnce(body: string, field: "reply" | "response"): string | undefined {
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return undefined;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || (parsed as Record<string, unknown>)[field] !== "always") return undefined;
	return JSON.stringify({ ...(parsed as Record<string, unknown>), [field]: "once" });
}

/** The name of the permission a pending request is for, from one of OpenCode's lists of them. */
export function pendingPermission(list: unknown, id: string): string | undefined {
	if (!Array.isArray(list)) return undefined;
	const found = list.find((item) => item && typeof item === "object" && (item as Record<string, unknown>).id === id) as Record<string, unknown> | undefined;
	return typeof found?.permission === "string" ? found.permission : undefined;
}

const HOP_BY_HOP = ["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "upgrade"];
const INSTANCE_ORIGIN = /^https?:\/\/127\.0\.0\.1:\d+/;

/** The headers to send an instance: no katy cookie, the instance's own Host, and an Origin or Referer that names katy's address named as the instance's. */
export function upstreamHeaders(headers: IncomingHttpHeaders, port: number): OutgoingHttpHeaders {
	const out: OutgoingHttpHeaders = {};
	for (const [name, value] of Object.entries(headers)) if (value !== undefined && !HOP_BY_HOP.includes(name)) out[name] = value;
	const host = headers.host;
	out.host = `127.0.0.1:${port}`;
	const cookie = withoutKatyCookies(headers.cookie);
	if (cookie === undefined) delete out.cookie;
	else out.cookie = cookie;
	for (const name of ["origin", "referer"]) {
		const value = headers[name];
		if (typeof value === "string" && host && value.toLowerCase().startsWith(`http://${host.toLowerCase()}`)) out[name] = `http://127.0.0.1:${port}${value.slice(`http://${host}`.length)}`;
	}
	return out;
}

/** What an instance answered, for the browser: no hop-by-hop header, no cookie of katy's set or cleared, and no redirect to the instance's own address. */
export function downstreamHeaders(headers: IncomingHttpHeaders): OutgoingHttpHeaders {
	const out: OutgoingHttpHeaders = {};
	for (const [name, value] of Object.entries(headers)) if (value !== undefined && ![...HOP_BY_HOP, "transfer-encoding"].includes(name)) out[name] = value;
	const cookies = headers["set-cookie"]?.filter((cookie) => ![SESSION_COOKIE, VISIT_COOKIE].includes(cookie.split("=")[0]!.trim()));
	if (!cookies?.length) delete out["set-cookie"];
	else out["set-cookie"] = cookies;
	if (typeof out.location === "string") out.location = out.location.replace(INSTANCE_ORIGIN, "");
	return out;
}

class TooLarge extends Error {}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > limit) {
				reject(new TooLarge());
				req.destroy();
			} else chunks.push(chunk);
		});
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
		req.on("close", () => reject(new Error("the request was closed")));
	});
}

const PAGE_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store",
	"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
	"x-content-type-options": "nosniff",
};

function sendPage(res: ServerResponse, status: number, html: string, extra: OutgoingHttpHeaders = {}): void {
	res.writeHead(status, { ...PAGE_HEADERS, ...extra });
	res.end(html);
}

function redirect(res: ServerResponse, status: 302 | 303, location: string, extra: OutgoingHttpHeaders = {}): void {
	res.writeHead(status, { location, "cache-control": "no-store", ...extra });
	res.end();
}

/**
 * Makes katy's own HTTP server: it listens (the caller does) and puts OpenCode behind it.
 *
 * A browser with no sign-in goes to the guest instance. One with a session is asked "continuing as" on arrival and then goes to its user's instance or, answering no, the guest's. Katy's pages are under `PREFIX`; everything else is proxied, but for the routes OpenCode has that do what its permissions forbid. Which instance, and the answers, are decided here from plain inputs; what starts an instance is not.
 *
 * @see kb/01a1dfe2-9b0b-7d45-b972-7080c9c2a0b2.md
 */
export function i01a1dfe29b0b7d45b9727080c9c2a0b2(deps: FrontDeps): Front {
	const { auth, instances, log } = deps;
	const now = deps.now ?? Date.now;
	const minSignInMs = deps.minSignInMs ?? SIGN_IN_MIN_MS;
	const cacheMs = deps.sessionCacheMs ?? SESSION_CACHE_MS;
	const visits = createVisits(now);
	const cache = new Map<string, { user: KatyUser | undefined; until: number }>();
	const looking = new Map<string, Promise<KatyUser | undefined>>();

	/** The user of a session token: from memory while it is fresh, otherwise asked of the library once for all the requests waiting. */
	const sessionUser = async (token: string): Promise<KatyUser | undefined> => {
		const held = cache.get(token);
		if (held && held.until > now()) return held.user;
		let pending = looking.get(token);
		if (!pending) {
			pending = auth.user(token).catch((error: unknown) => {
				log(`katy: could not look up a session: ${error instanceof Error ? error.message : String(error)}`);
				return undefined;
			});
			looking.set(token, pending);
			void pending.finally(() => looking.delete(token));
		}
		const user = await pending;
		remember(token, user);
		return user;
	};
	const remember = (token: string, user: KatyUser | undefined) => {
		cache.delete(token);
		cache.set(token, { user, until: now() + cacheMs });
		while (cache.size > SESSION_CACHE_MAX) cache.delete(cache.keys().next().value!);
	};

	const readForm = async (req: IncomingMessage): Promise<URLSearchParams> => new URLSearchParams((await readBody(req, MAX_FORM_BYTES)).toString("utf8"));

	async function katyRoute(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
		const route = path.slice(PREFIX.length) || "/";
		const query = new URLSearchParams(req.url!.includes("?") ? req.url!.slice(req.url!.indexOf("?") + 1) : "");
		const cookies = parseCookies(req.headers.cookie);
		const token = cookies[SESSION_COOKIE];
		const user = token ? await sessionUser(token) : undefined;

		if (req.method === "GET" || req.method === "HEAD") {
			if (route === "/") return sendPage(res, 200, statusPage(user?.email));
			if (route === "/sign-in") return sendPage(res, 200, signInPage());
			if (route === "/continuing") return user ? sendPage(res, 200, continuingPage(user.email, safeNext(query.get("next") ?? undefined))) : redirect(res, 302, `${PREFIX}/sign-in`);
			return sendPage(res, 404, messagePage("Not found", "There is nothing here."));
		}
		if (req.method !== "POST") return sendPage(res, 405, messagePage("Not allowed", "This takes GET or POST."), { allow: "GET, HEAD, POST" });
		if (crossSite(req.headers)) return sendPage(res, 403, messagePage("Refused", "This request came from another site."));
		let form: URLSearchParams;
		try {
			form = await readForm(req);
		} catch (error) {
			if (error instanceof TooLarge) return sendPage(res, 413, messagePage("Too large", "That form is too large."));
			throw error;
		}

		if (route === "/sign-in") return sendPage(res, 200, codePage((form.get("email") ?? "").trim().slice(0, 254)));
		if (route === "/sign-in/code") {
			const email = (form.get("email") ?? "").trim().slice(0, 254);
			const started = Date.now();
			let check: CodeCheck;
			try {
				check = await auth.check(email, (form.get("code") ?? "").trim());
			} catch (error) {
				// An error, such as two users with one email, must not be told apart from an unknown email.
				log(`katy: sign-in check failed for ${email}: ${error instanceof Error ? error.message : String(error)}`);
				check = { ok: false, reason: "no code was issued" };
			}
			await sleep(Math.max(0, minSignInMs - (Date.now() - started)));
			if (!check.ok) {
				log(`katy: failed sign-in code for ${email}: ${check.reason}`);
				return sendPage(res, 200, codePage(email, check.reason));
			}
			remember(check.session.token, check.session.user);
			visits.drop(cookies[VISIT_COOKIE]);
			log(`katy: signed in ${check.session.user.email}`);
			return redirect(res, 303, "/", { "set-cookie": [setCookie(SESSION_COOKIE, check.session.token, SESSION_MAX_AGE_SECONDS), setCookie(VISIT_COOKIE, visits.answer(check.session.user.quid))] });
		}
		if (route === "/continuing") {
			if (!user) return redirect(res, 303, `${PREFIX}/sign-in`);
			const yes = form.get("answer") === "yes";
			visits.drop(cookies[VISIT_COOKIE]);
			log(`katy: ${user.email} continues ${yes ? "as themselves" : "as a guest"}`);
			return redirect(res, 303, safeNext(form.get("next") ?? undefined), { "set-cookie": setCookie(VISIT_COOKIE, visits.answer(yes ? user.quid : AS_GUEST)) });
		}
		if (route === "/sign-out") {
			if (token) {
				auth.end(token);
				cache.delete(token);
				if (user) log(`katy: signed out ${user.email}`);
			}
			visits.drop(cookies[VISIT_COOKIE]);
			return redirect(res, 303, `${PREFIX}/`, { "set-cookie": [clearCookie(SESSION_COOKIE), clearCookie(VISIT_COOKIE)] });
		}
		return sendPage(res, 404, messagePage("Not found", "There is nothing here."));
	}

	/** Asks OpenCode which permission a pending request is for; a request it cannot place is taken to be the run tool's, since that is the only one that ever asks. */
	async function isRunRequest(port: number, id: string, req: IncomingMessage): Promise<boolean> {
		const headers: Record<string, string> = {};
		const directory = req.headers["x-opencode-directory"];
		if (typeof directory === "string") headers["x-opencode-directory"] = directory;
		const query = req.url!.includes("?") ? req.url!.slice(req.url!.indexOf("?")) : "";
		for (const path of [`/permission${query}`, `/api/permission/request${query}`]) {
			try {
				const answer = await fetch(`http://127.0.0.1:${port}${path}`, { headers, signal: AbortSignal.timeout(5000) });
				const name = pendingPermission(await answer.json(), id);
				if (name !== undefined) return name === toolName("run");
			} catch {
				// Try the next list.
			}
		}
		return true;
	}

	async function forward(req: IncomingMessage, res: ServerResponse, port: number, path: string): Promise<void> {
		const headers = upstreamHeaders(req.headers, port);
		let body: Buffer | undefined;
		const approval = approvalReply(req.method!, path);
		if (approval) {
			body = await readBody(req, MAX_APPROVAL_BYTES);
			const once = alwaysToOnce(body.toString("utf8"), approval.field);
			if (once !== undefined && (await isRunRequest(port, approval.id, req))) {
				body = Buffer.from(once);
				log(`katy: passed an "always" reply for the run tool on as "once"`);
			}
			headers["content-length"] = String(body.length);
			delete headers["transfer-encoding"];
		}
		await new Promise<void>((resolve) => {
			const upstream = httpRequest({ host: "127.0.0.1", port, method: req.method, path: req.url, headers }, (answer) => {
				res.writeHead(answer.statusCode ?? 502, downstreamHeaders(answer.headers));
				res.flushHeaders();
				answer.on("error", () => res.destroy());
				answer.on("end", resolve);
				answer.pipe(res);
			});
			upstream.on("error", (error) => {
				if (res.headersSent) res.destroy();
				else sendPage(res, 502, messagePage("Bad gateway", `OpenCode did not answer: ${error.message}`));
				resolve();
			});
			res.on("close", () => {
				upstream.destroy();
				resolve();
			});
			if (body) upstream.end(body);
			else req.pipe(upstream);
		});
	}

	async function proxy(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
		const refused = refusedRoute(req.method ?? "GET", path);
		if (refused) return sendPage(res, 403, messagePage("Not available", `${refused}.`));
		const cookies = parseCookies(req.headers.cookie);
		const token = cookies[SESSION_COOKIE];
		const user = token ? await sessionUser(token) : undefined;
		const visitId = cookies[VISIT_COOKIE];
		const stream = isEventStream(path);
		let key = GUEST;
		let endVisit: (() => void) | undefined;
		if (user) {
			const visit = visits.current(visitId);
			const page = isDocumentRequest(req.method, req.headers);
			if (!visit || (visit.as !== user.quid && visit.as !== AS_GUEST) || (page && isFreshNavigation(req.headers))) {
				if (page) return redirect(res, 302, `${PREFIX}/continuing?next=${encodeURIComponent(req.url!)}`);
				res.writeHead(401, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
				return void res.end("katy: reload the page and answer who you are continuing as\n");
			}
			key = visit.as === AS_GUEST ? GUEST : user.quid;
			if (!stream) endVisit = visits.begin(visitId!);
		}
		let port: number | undefined;
		if (stream) {
			port = instances.running(key);
			if (port === undefined) {
				res.writeHead(503, { "retry-after": "5", "content-type": "text/plain; charset=utf-8" });
				return void res.end("katy: that OpenCode is not running; it starts again with the next request\n");
			}
		} else {
			try {
				port = await instances.port(key);
			} catch (error) {
				endVisit?.();
				log(`katy: could not start OpenCode for ${key}: ${error instanceof Error ? error.message : String(error)}`);
				return sendPage(res, 502, messagePage("OpenCode did not start", "Try again in a moment."));
			}
		}
		const endUse = stream ? undefined : instances.begin(key);
		try {
			await forward(req, res, port, path);
		} finally {
			endUse?.();
			endVisit?.();
		}
	}

	const server = createServer((req, res) => {
		const path = normalPath(req.url ?? "/");
		const handled = path === undefined
			? Promise.resolve(sendPage(res, 400, messagePage("Bad request", "That path is not allowed.")))
			: path === PREFIX || path.startsWith(`${PREFIX}/`) ? katyRoute(req, res, path) : proxy(req, res, path);
		handled.catch((error: unknown) => {
			if (error instanceof TooLarge) return void (res.headersSent ? res.destroy() : sendPage(res, 413, messagePage("Too large", "That request is too large.")));
			log(`katy: ${req.method} ${path ?? "?"} failed: ${error instanceof Error ? error.message : String(error)}`);
			if (res.headersSent) res.destroy();
			else sendPage(res, 500, messagePage("Something went wrong", "Try again."));
		});
	});
	// OpenCode's UI uses a WebSocket only for its terminal, which is a shell on this machine.
	server.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"));

	return {
		server,
		sweep() {
			visits.prune();
			for (const [token, held] of cache) if (held.until <= now()) cache.delete(token);
		},
	};
}

export const createFront = i01a1dfe29b0b7d45b9727080c9c2a0b2;
