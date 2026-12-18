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
	"tell", "braindump", "answer", "withdraw", "close", "reopen", "delete", "seen", "close-request", "help-request", "thread-request", "unsettle", "find-work",
	"proposal-approve", "proposal-decline", "push-request", "close-iteration-request", "effort-switch", "hire", "fire", "approval", "approval-decide", "import", "presence",
	// `approval-review <setting>`, the pilot's switch on katy's reviews of approval cards (katy-rpc 1.28.12); with none it reads it.
	"approval-review",
	// `approve-wait <seconds>`, how long the pilot's approval cards wait (katy-rpc 1.28.19); with none it reads it.
	"approve-wait",
	// `thread-title <thread> <title> --pilot`, the pilot's rename (katy-rpc 1.27.6); katy's own form names its session.
	"thread-title",
	// `park <thread> --pilot` and `unpark <thread> --pilot`, the pilot's park; katy's own form names its session.
	"park", "unpark",
	// `log --rotate` rewrites the log (lib/katy/rotate.ts); `log` and `log --thread` only read it.
	"log",
	// `watch-pr` adds or drops a watch whose replies land in a thread (lib/katy/pr-watch.ts); `watch-pr --list` only reads.
	"watch-pr",
]);

/**
 * The guarded commands that also have katy's own `<session>` form (`close <session> <thread>`, `thread-title <session>
 * <thread> <title>`, `park <session> <thread>`, `unpark <session> <thread>`) beside the pilot's `--pilot` form. With no
 * `--pilot`, the guard lets them through: the claim holds them to their session (`not-connected`, `taken-over`), as it
 * does katy's other writes. A new dual-form command joins `GUARDED` and this set, and checks its session's claim itself.
 */
export const SESSION_FORM = new Set(["close", "thread-title", "park", "unpark"]);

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

/**
 * Who holds an app's katy:rpc slot (`.nosedive/local/katy/rpc/<app>.json`), or null when nobody does: a record is stale
 * (the next rpc takes the slot over, and its token and writes stop counting) when its pid is dead, or when it names its
 * app's pid (`appPid`) and that is dead: an rpc a launcher's layers kept running after its app exited serves nobody.
 * `self` is the pid that never counts as another holder (an rpc reading its own record); -1 for none.
 */
export function slotHolder(held: { pid?: unknown; appPid?: unknown }, self = process.pid, isAlive: (pid: number) => boolean = alive): number | null {
	if (typeof held.pid !== "number" || held.pid === self || !isAlive(held.pid)) return null;
	if (typeof held.appPid === "number" && held.appPid > 0 && !isAlive(held.appPid)) return null;
	return held.pid;
}

/** The app whose running `katy:rpc` issued `token` (`.nosedive/local/katy/rpc/<app>.json`, holding its slot), or null. */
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
			const held = JSON.parse(readFileSync(join(katyDir, "rpc", name), "utf8")) as { pid?: unknown; appPid?: unknown; app?: unknown; tokenHash?: unknown };
			if (held.tokenHash === hash && slotHolder(held, -1) !== null) return typeof held.app === "string" ? held.app : name.slice(0, -5);
		} catch { /* unreadable: not this one */ }
	}
	return null;
}

/** Whether `app`'s katy:rpc slot (`.nosedive/local/katy/rpc/<app>.json`) is held by process `pid`, alive, its app too. */
export function holdsRpc(katyDir: string, app: string, pid: number): boolean {
	try {
		const held = JSON.parse(readFileSync(join(katyDir, "rpc", `${app}.json`), "utf8")) as { pid?: unknown; appPid?: unknown; app?: unknown };
		return held.pid === pid && held.app === app && slotHolder(held, -1) === pid;
	} catch {
		return false;
	}
}

/**
 * Refuses a conversation write from anyone but katy's session or a running app connected through its named `katy:rpc`,
 * while a session holds katy's claim (decision refuse-writes: a single orchestrator session gives
 * the best results, so katy strongly encourages one). No claim: anyone writes, as before. A stale claim still guards:
 * a session that ended never disconnects, and staleness only lets a new session take the claim over without the pilot's
 * yes. A guarded write never refreshes the claim (only katy:connect and the claimed session's own commands and hooks do),
 * so it can't make a stale claim look live. An rpc writes only as a named app (`--app`) that holds its app's rpc slot,
 * in this process, while that app runs (its `serve.json`, pid alive); a `KATY_TOKEN` counts while its rpc and its app
 * both run. Throws `not-katy` (403), having written nothing.
 * The refusal names the holder's harness, host and mode, never its session id, and points a stray writer at its own hero.
 */
export async function guardWrite(name: string, params: Record<string, unknown>, writer: Writer, hero: Hero, channel: KatyChannel): Promise<void> {
	if (!GUARDED.has(name)) return;
	// A SESSION_FORM command with no --pilot is katy's own <session> form, held to its session by the claim.
	if (SESSION_FORM.has(name) && (params.pilot === undefined || params.pilot === null || params.pilot === "")) return;
	// presence with no value reads it: open to all.
	const none = (value: unknown) => value === undefined || value === null || value === "" || value === false;
	if (name === "presence" && none(params.presence) && none(params.active)) return;
	// approval-review with no setting reads it: open to all.
	if (name === "approval-review" && none(params.setting)) return;
	// approve-wait with no seconds reads it: open to all.
	if (name === "approve-wait" && none(params.seconds)) return;
	// log with no --rotate reads it: open to all.
	if (name === "log" && none(params.rotate)) return;
	// watch-pr --list reads the watches: open to all.
	if (name === "watch-pr" && !none(params.list)) return;
	const claim = await channel.claim();
	if (!claim) return;
	const app = writer.rpc?.app;
	if (app && holdsRpc(channel.dir, app, process.pid) && channel.apps().some((running) => running.name === app)) return;
	if (writer.session && writer.session === claim.session) return;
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
