import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KatyError, STALE_AFTER, type KatyChannel } from "./channel.ts";
import type { Hero } from "./hero.ts";

/**
 * Who a command came from, as katy's process boundary (the CLI and `katy:rpc`) states it. `rpc`: a request over an app's
 * own `katy:rpc`. `session`: the session id the caller says it is (`KATY_SESSION`). `token`: a token a running named
 * `katy:rpc` issued (`KATY_TOKEN`), for the app's other processes, such as its approve hook. `secret`: the session's
 * secret (`KATY_SECRET`), minted or adopted on `katy:connect` and kept with the claim as its hash only: the session id is a
 * public name, the secret its credential. In-process callers (code importing katy) state none and are trusted as katy's
 * own code is.
 */
export type Writer = { rpc?: { app?: string }; session?: string; secret?: string; token?: string };

/**
 * The commands that write the pilot's side of katy's conversation (`log.jsonl`, its threads) with no session of their own
 * to prove: the app-side writes, and `close` in its `--pilot` form. Katy-side writes (connect, mode, disconnect, wait,
 * say, ask, ack, propose, `close <session>`, retag, and the harness hooks) already name their session, which the claim
 * must hold (`not-connected`, `taken-over`); connect takes a claim over only as katy:connect says.
 */
export const GUARDED = new Set([
	"tell", "braindump", "answer", "withdraw", "close", "reopen", "delete", "seen", "close-request", "find-work",
	"proposal-approve", "proposal-decline", "push-request", "effort-switch", "hire", "fire", "approval", "import",
]);

/** The writer the CLI states, from the environment: `KATY_SESSION`, `KATY_SECRET` and `KATY_TOKEN`. */
export function writerFromEnv(env: NodeJS.ProcessEnv): Writer {
	const session = env.KATY_SESSION?.trim();
	const secret = env.KATY_SECRET?.trim();
	const token = env.KATY_TOKEN?.trim();
	return { ...(session ? { session } : {}), ...(secret ? { secret } : {}), ...(token ? { token } : {}) };
}

/**
 * The katy-side commands that name their session (`<session>` in their usage) and write: from the process boundary they
 * also present the session's secret. `connect` checks it itself (a reconnect of a live claim), and `rules` only when it
 * confirms ids; `onboard --session` and the reads stay open.
 */
export const SESSION_BOUND = new Set(["mode", "disconnect", "wait", "say", "ask", "ack", "rules", "propose", "close", "retag", "thread-assign"]);

/** A session secret is long and random: one katy mints is 32 random bytes; one a harness hands katy must be as strong. */
export const MIN_SECRET = 32;

/** A fresh session secret: returned once, to the connecting session; only its hash is kept with the claim. */
export function mintSecret(): string {
	return randomBytes(32).toString("base64url");
}

export function hashSecret(secret: string): string {
	return createHash("sha256").update(`katy-session-secret\0${secret}`).digest("hex");
}

/** Whether `secret` is the claim's: compared by hash, in constant time. */
export function secretMatches(claim: { secretHash?: string }, secret: string | undefined): boolean {
	if (!claim.secretHash || !secret) return false;
	const a = Buffer.from(hashSecret(secret), "hex");
	const b = Buffer.from(claim.secretHash, "hex");
	return a.length === b.length && timingSafeEqual(a, b);
}

/** The refusal for a claim made before session secrets: katy's session reconnects to get one; no one is locked out. */
export function reconnectError(name: string): KatyError {
	return new KatyError(
		`katy:${name} needs the session's secret, and katy's claim predates session secrets. Katy's own session reconnects to get one: run katy:connect <your session id> again (no --take-over needed), then retry.`,
		409, "reconnect",
	);
}

/**
 * Holds a katy-side command that names its session to that session's secret, at the process boundary: the claimed
 * session's command must present `KATY_SECRET` (or come from a running app over its named rpc). A command naming
 * another session is left to the claim's own check (`taken-over`, `not-connected`).
 */
export async function guardSession(name: string, params: Record<string, unknown>, writer: Writer, channel: KatyChannel): Promise<void> {
	if (!SESSION_BOUND.has(name)) return;
	if (name === "close" && !(typeof params.session === "string" && params.session)) return;
	if (name === "rules" && ![params.ids, params.id].some((each) => (Array.isArray(each) ? each.length > 0 : typeof each === "string" && each !== ""))) return;
	const session = typeof params.session === "string" ? params.session : null;
	const claim = await channel.claim();
	if (!claim || !session || claim.session !== session) return;
	const app = writer.rpc?.app;
	if (app && holdsRpc(channel.dir, app, process.pid) && channel.apps().some((running) => running.name === app)) return;
	if (!claim.secretHash) throw reconnectError(name);
	if (secretMatches(claim, writer.secret)) return;
	throw new KatyError(
		`Refused: katy:${name} names katy's session but didn't present its secret (KATY_SECRET); nothing was written. ` +
		"Katy's own session has it from katy:connect (in Claude Code, its SessionStart hook keeps it in the session's environment). " +
		"A subagent or a command run in the wrong hero isn't katy: run katy against your own hero with NOSEDIVE_HERO=<its checkout>.",
		403, "not-katy",
	);
}

/** A fresh token for a named `katy:rpc`: sent once, in its `ready` event; only its hash is written down. */
export function mintToken(): string {
	return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
	return createHash("sha256").update(token).digest("hex");
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** The app whose running `katy:rpc` issued `token` (`.nosedive/local/katy/rpc/<app>.json`, its pid alive), or null. */
export function tokenApp(katyDir: string, token: string): string | null {
	const hash = hashToken(token);
	let names: string[];
	try {
		names = readdirSync(join(katyDir, "rpc")).filter((name) => name.endsWith(".json"));
	} catch {
		return null;
	}
	for (const name of names) {
		try {
			const held = JSON.parse(readFileSync(join(katyDir, "rpc", name), "utf8")) as { pid?: unknown; app?: unknown; tokenHash?: unknown };
			if (held.tokenHash === hash && typeof held.pid === "number" && alive(held.pid)) return typeof held.app === "string" ? held.app : name.slice(0, -5);
		} catch { /* unreadable: not this one */ }
	}
	return null;
}

/** Whether `app`'s katy:rpc slot (`.nosedive/local/katy/rpc/<app>.json`) is held by process `pid`, alive. */
export function holdsRpc(katyDir: string, app: string, pid: number): boolean {
	try {
		const held = JSON.parse(readFileSync(join(katyDir, "rpc", `${app}.json`), "utf8")) as { pid?: unknown; app?: unknown };
		return held.pid === pid && held.app === app && alive(pid);
	} catch {
		return false;
	}
}

/**
 * Refuses a conversation write from anyone but katy's session or a running app connected through its named `katy:rpc`,
 * while a session holds katy's claim (decision refuse-writes, Dan Stace, 2026-12-09: "we want to strongly encourage people
 * to use a single orchestrator session for best results"). No claim: anyone writes, as before. A stale claim still guards:
 * a session that ended never disconnects, and staleness only lets a new session take the claim over without the pilot's
 * yes. A guarded write never refreshes the claim (only katy:connect and the claimed session's own commands and hooks do),
 * so it can't make a stale claim look live. An rpc writes only as a named app (`--app`) that holds its app's rpc slot,
 * in this process, while that app runs (its `serve.json`, pid alive); a `KATY_TOKEN` counts while its rpc and its app
 * both run. Throws `not-katy` (403), having written nothing.
 * The refusal names the holder's harness, host and mode, never its session id, and points a stray writer at its own hero.
 */
export async function guardWrite(name: string, params: Record<string, unknown>, writer: Writer, hero: Hero, channel: KatyChannel): Promise<void> {
	if (!GUARDED.has(name)) return;
	// close <session> <thread> is katy's own close, held to its session by the claim.
	if (name === "close" && (params.pilot === undefined || params.pilot === null || params.pilot === "")) return;
	const claim = await channel.claim();
	if (!claim) return;
	const app = writer.rpc?.app;
	if (app && holdsRpc(channel.dir, app, process.pid) && channel.apps().some((running) => running.name === app)) return;
	// Katy's session names itself (KATY_SESSION, so a subagent sharing its environment doesn't write by accident) and
	// proves it with its secret; a claim made before secrets asks katy to reconnect instead.
	if (writer.session && writer.session === claim.session) {
		if (!claim.secretHash) throw reconnectError(name);
		if (secretMatches(claim, writer.secret)) return;
	}
	// A token counts only while its rpc runs and its app does, as an rpc's own requests do.
	const tokenFor = writer.token ? tokenApp(channel.dir, writer.token) : null;
	if (tokenFor && channel.apps().some((running) => running.name === tokenFor)) return;
	const presence = await channel.presence();
	const state = presence.state === "disconnected" ? "gone" : presence.state;
	const holder = `a ${claim.harness} session on ${claim.host}, in ${claim.mode ?? "chat"} mode (${state}${state === "stale" ? `: not heard from for over ${STALE_AFTER / 60_000} minutes` : ""})`;
	const why = writer.rpc
		? app ? `${app} is not a running app holding its katy:rpc` : "an unnamed katy:rpc is no app"
		: "this process is neither katy's session nor a running app";
	throw new KatyError(
		`Refused: katy:${name} would write to the pilot's conversation in hero ${hero.name} (${hero.dir}), whose katy is ${holder}. ` +
		`Only katy's session and the pilot's running apps (such as brij) write it, and ${why}; nothing was written. ` +
		"You probably meant a different hero: run katy against your own one with NOSEDIVE_HERO=<its checkout>. " +
		"One orchestrator session works best: the pilot talks to katy in its session or through brij. " +
		"Never take katy's claim over to get past this: that is the pilot's call alone.",
		403, "not-katy",
	);
}
