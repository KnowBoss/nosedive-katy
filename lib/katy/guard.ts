import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KatyError, STALE_AFTER, type KatyChannel } from "./channel.ts";
import type { Hero } from "./hero.ts";

/**
 * Who a command came from, as katy's process boundary (the CLI and `katy:rpc`) states it. `rpc`: a request over an app's
 * own `katy:rpc`. `session`: the session id the caller says it is (`KATY_SESSION`). `token`: a token a running named
 * `katy:rpc` issued (`KATY_TOKEN`), for the app's other processes, such as its approve hook. In-process callers (code
 * importing katy) state none and are trusted as katy's own code is.
 */
export type Writer = { rpc?: { app?: string }; session?: string; token?: string };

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

/** The writer the CLI states, from the environment: `KATY_SESSION` and `KATY_TOKEN`. */
export function writerFromEnv(env: NodeJS.ProcessEnv): Writer {
	const session = env.KATY_SESSION?.trim();
	const token = env.KATY_TOKEN?.trim();
	return { ...(session ? { session } : {}), ...(token ? { token } : {}) };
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

/**
 * Refuses a conversation write from anyone but katy's session or an app connected through `katy:rpc`, while a session
 * holds katy's claim (decision refuse-writes, Dan Stace, 2026-12-09: "we want to strongly encourage people to use a single
 * orchestrator session for best results"). No claim: anyone writes, as before. A stale claim still guards: a session that
 * ended never disconnects, and staleness only lets a new session take the claim over without the pilot's yes. A write by
 * katy's own session counts as hearing from it. Throws `not-katy` (403), having written nothing.
 */
export async function guardWrite(name: string, params: Record<string, unknown>, writer: Writer, hero: Hero, channel: KatyChannel): Promise<void> {
	if (!GUARDED.has(name)) return;
	// close <session> <thread> is katy's own close, held to its session by the claim.
	if (name === "close" && (params.pilot === undefined || params.pilot === null || params.pilot === "")) return;
	const claim = await channel.claim();
	if (!claim) return;
	if (writer.rpc) return;
	if (writer.session && writer.session === claim.session) {
		await channel.heard(claim.session).catch(() => undefined);
		return;
	}
	if (writer.token && tokenApp(channel.dir, writer.token)) return;
	const presence = await channel.presence();
	const state = presence.state === "disconnected" ? "gone" : presence.state;
	const holder = `session ${claim.session} (${claim.harness} on ${claim.host}, ${claim.mode ?? "chat"} mode, ${state}${state === "stale" ? `: not heard from for over ${STALE_AFTER / 60_000} minutes` : ""})`;
	const why = writer.session
		? `KATY_SESSION names session ${writer.session}, which is not katy`
		: writer.token
			? "KATY_TOKEN is not a token any running katy:rpc issued"
			: "this command came from neither katy's session nor an app connected through katy:rpc";
	throw new KatyError(
		`Refused: katy:${name} would write to the pilot's conversation in hero ${hero.name} (${hero.dir}), which ${holder} holds. ` +
		`Only that session and the apps connected through katy:rpc write it, and ${why}; nothing was written. ` +
		"One orchestrator session works best: talk to katy in its session or through brij. " +
		"Meant another hero? Run katy there (NOSEDIVE_HERO=<its checkout>). " +
		"Are you katy's session? Run the command with KATY_SESSION=<your session id>. " +
		"An app's own processes pass KATY_TOKEN, the token its named katy:rpc sent in its ready event. " +
		"Making this session katy instead is the pilot's call: ask them before katy:connect <session> --take-over.",
		403, "not-katy",
	);
}
