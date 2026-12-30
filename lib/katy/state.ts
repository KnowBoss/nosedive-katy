import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { ID, IMAGE, inThread, KatyError, MAX_HINT, MAX_IMAGES, MAX_LABEL, MAX_OPTIONS, MAX_TEXT, SESSION, SLUG, presenceOf, type KatyChannel, type KatyEvent, type PilotPresence } from "./channel.ts";
import { gitBin, gitDeadline, gitMissing, gitSpawnScope } from "./gitx.ts";
import type { Hero } from "./hero.ts";
import { changesFrom, checkedBrainKeys, CLAIM, listTree, recordCheckedBrainKeys, claimText, editTree, foldedIn, foldMarker, gather, legacyBrainKey, liveBrainKey, managed, mergeFiles, migrateBrainPaths, migrateBrains, missing, OLD_CONTEXT, parkedKeys, parseClaim, readFiles, restoreFiles, unreadable, worktreePaths, type EffortKey, type FilesRestored, type StateClaim } from "./live-state.ts";
import { BRAIN_MIGRATION, readEfforts, readSwitching, switchingFile, takeSwitching } from "./efforts.ts";
import { unarchived } from "./rotate.ts";
import { archivedLog } from "./log-archive.ts";
import { redactCertain, redactCredentials } from "./secrets.ts";
import { frontMatter, isPilotDoc, warnBarePilot } from "./pilot-kind.ts";

export { BRAIN_MIGRATION };

/**
 * Katy's state code: the conversation (katy's `log.jsonl`) and, through `live-state.ts`, BRAIN.md, worktree contexts
 * and the claim, saved to and restored from the pilot's state ref, so a katy on another machine picks them up. Ported
 * from an earlier bridge cape's state (`bridge --save-state`) with its fixed rules (brij "Chat state"):
 *
 * - Scrub: tokens are redacted as values of the parsed events, then serialized again; never the serialized text.
 * - Never invalid: a local log with a line that isn't JSON is never committed; restore keeps it aside
 *   (`log.jsonl.broken-<time>`) and takes the state's. A state copy that isn't JSON leaves the local log as it is.
 * - Merge by event: every event either side has, once, in time order; a deleted thread's tombstone drops what the thread
 *   held from both sides. So a save never puts fewer events over the state's (but for deleted threads), and a guard
 *   refuses any that would.
 * - One commit per save, on the tip, pushed and never forced: a rejected push fetches, merges again and retries; offline,
 *   the commit is kept locally and the next save carries it (the sync base stays the last pushed commit, so a forced
 *   fetch that drops the local commit loses nothing: this machine's edits still differ from the base); refused for good (a hook, a protected ref, permission
 *   denied), nothing is kept and the save reports `refused`. Every other entry on the ref (the bridge's chat, contexts, a
 *   claim) is carried over by object id and mode, never decoded; only katy's own paths are rewritten.
 *
 * Who the pilot is and where the ref lives are pluggable (`StateConfig`): by default the pilot doc whose
 * `meta.git-email` is the hero's `git config user.email`, and `refs/nosedive/pilot/<pilot>/state` on origin.
 */

/** Where the conversation sits in the state ref's tree. */
export const CONVERSATION = "katy/log.jsonl";
export const DEFAULT_REF = "refs/nosedive/pilot/<pilot>/state";
export type StateConfig = { pilot: string; ref: string; remote: string };
/** Who the pilot is, given the hero: a name for the ref, or null when unknown. */
export type PilotResolver = (hero: Hero, env: NodeJS.ProcessEnv) => Promise<string | null>;

type Run = { code: number; stdout: string; stderr: string };
type RawRun = { code: number; out: Buffer; stderr: string };
/**
 * Runs git in `dir`, its output kept as bytes: each stream's chunks are collected and joined at the end, so a character
 * split across chunks (output past 64 KB) is never decoded in halves.
 */
export function gitBytes(dir: string, args: string[], input?: string | Buffer): Promise<RawRun> {
	return new Promise((done) => {
		const child = spawn(gitBin(), ["-C", dir, ...args], { windowsHide: true, ...gitSpawnScope(), stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let failed = "";
		child.stdout!.on("data", (data: Buffer) => out.push(data));
		child.stderr!.on("data", (data: Buffer) => err.push(data));
		let settled = false;
		const finish = (code: number) => {
			if (settled) return;
			settled = true;
			disarm();
			done({ code, out: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8") + failed });
		};
		// Inside the effort switchover, a deadline: a stalled push or fetch fails instead of holding the switch.
		const disarm = gitDeadline(child, (why) => {
			failed = `${failed}${failed ? "\n" : ""}${why}`;
			finish(-1);
		});
		child.on("error", (error) => {
			gitMissing(error);
			failed = error.message;
			finish(-1);
		});
		child.on("close", (code) => finish(code ?? -1));
		if (child.stdin) {
			child.stdin.on("error", () => {});
			child.stdin.end(input);
		}
	});
}
/** Runs git in `dir`; its output decoded as UTF-8 once, whole. */
export async function git(dir: string, args: string[], input?: string | Buffer): Promise<Run> {
	const run = await gitBytes(dir, args, input);
	return { code: run.code, stdout: run.out.toString("utf8"), stderr: run.stderr };
}
async function ok(dir: string, args: string[], input?: string | Buffer): Promise<string> {
	const run = await git(dir, args, input);
	if (run.code !== 0) throw new Error(`git ${args[0]}: ${run.stderr.trim() || `exit ${run.code}`}`);
	return run.stdout;
}

/**
 * What a state commit is made as: git's own identity when it has one, else the pilot's (`<pilot> <<pilot>@katy.invalid>`),
 * so a machine with no `user.email` (a CI runner, a fresh box) still saves rather than failing on "tell me who you are".
 */
async function commitIdentity(dir: string, pilot: string): Promise<string[]> {
	if ((await git(dir, ["var", "GIT_COMMITTER_IDENT"])).code === 0 && (await git(dir, ["var", "GIT_AUTHOR_IDENT"])).code === 0) return [];
	return ["-c", `user.name=${pilot}`, "-c", `user.email=${pilot}@katy.invalid`];
}

// ---- who the pilot is, and where the state lives

/**
 * The default resolver: the pilot doc in the hero's kb whose `meta.git-email` is `git config user.email`: katy's pilot
 * kind, or a hero's own `kind: pilot`, read the same and warned of once (lib/katy/pilot-kind.ts).
 */
export const pilotByGitEmail: PilotResolver = async (hero) => {
	const email = (await git(hero.dir, ["config", "user.email"])).stdout.trim().toLowerCase();
	if (!email) return null;
	let files: string[] = [];
	try {
		files = readdirSync(join(hero.dir, "kb")).filter((file) => file.endsWith(".md"));
	} catch {
		return null;
	}
	for (const file of files) {
		let text: string;
		try {
			text = readFileSync(join(hero.dir, "kb", file), "utf8");
		} catch {
			continue;
		}
		const head = frontMatter(text);
		if (!isPilotDoc(head)) continue;
		const mail = /^\s+git-email:\s*["']?([^"'\s]+)/m.exec(head)?.[1]?.toLowerCase();
		const name = /^name:\s*["']?([^"'\s]+)/m.exec(head)?.[1];
		if (mail === email && name) {
			warnBarePilot(head, join("kb", file));
			return name;
		}
	}
	return null;
};

/** `katy:` settings from the hero's `.nosedive/local/config.yaml`, then `.nosedive/config.yaml`: `state-pilot`, `state-ref`, `state-remote`. */
function configured(hero: Hero, name: string): string | null {
	for (const file of [join(hero.local, "config.yaml"), join(hero.dir, ".nosedive", "config.yaml")]) {
		if (!existsSync(file)) continue;
		const block = /^katy:\s*\r?\n((?:[ \t]+.*\r?\n?)*)/m.exec(readFileSync(file, "utf8"))?.[1] ?? "";
		const value = new RegExp(`^[ \\t]+${name}:\\s*["']?([^"'\\r\\n]+?)["']?\\s*$`, "m").exec(block)?.[1];
		if (value) return value;
	}
	return null;
}

/**
 * The pilot, the ref and the remote: env `KATY_STATE_PILOT`, `KATY_STATE_REF` (a ref, `<pilot>` filled in) and
 * `KATY_STATE_REMOTE` first, then the hero's config (`katy:` `state-pilot`, `state-ref`, `state-remote`), then `resolver`
 * (the pilot doc by git email), `refs/nosedive/pilot/<pilot>/state` and origin. Fails with `no-pilot` when nothing names one.
 */
export async function stateConfig(hero: Hero, env: NodeJS.ProcessEnv = process.env, resolver: PilotResolver = pilotByGitEmail): Promise<StateConfig> {
	const pilot = env.KATY_STATE_PILOT || configured(hero, "state-pilot") || (await resolver(hero, env));
	if (!pilot || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(pilot)) {
		throw new KatyError(`Katy can't tell who the pilot is: no pilot doc in ${join(hero.dir, "kb")} has meta.git-email equal to git config user.email. Add one, or name the pilot (KATY_STATE_PILOT, or katy: state-pilot: in .nosedive/local/config.yaml).`, 400, "no-pilot");
	}
	const ref = (env.KATY_STATE_REF || configured(hero, "state-ref") || DEFAULT_REF).replace(/<pilot>/g, pilot);
	if (!/^refs\/[A-Za-z0-9._/-]+$/.test(ref) || ref.includes("..")) throw new KatyError(`${ref} is not a ref katy can save to.`, 400, "invalid");
	return { pilot, ref, remote: env.KATY_STATE_REMOTE || configured(hero, "state-remote") || "origin" };
}

// ---- the conversation as the state keeps it

/** A log's events, and whether it is broken: a line that isn't JSON anywhere but a last line cut short by a crash. */
export function parseLog(text: string): { events: KatyEvent[]; broken: boolean } {
	const lines = text.split("\n");
	const events: KatyEvent[] = [];
	let broken = false;
	lines.forEach((line, at) => {
		if (!line.trim()) return;
		try {
			const value = JSON.parse(line);
			if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.kind !== "string") throw new Error("not an event");
			events.push(value as KatyEvent);
		} catch {
			const cutShort = at === lines.length - 1 && !text.endsWith("\n");
			if (!cutShort) broken = true;
		}
	});
	return { events, broken };
}

export const logText = (events: readonly KatyEvent[]) => events.map((event) => JSON.stringify(event) + "\n").join("");

/** Text with tokens and the given secrets redacted: brij's and the bridge's link tokens, headers and cookies. */
export function redact(text: string, secrets: readonly string[] = []): string {
	let out = text
		.replace(/([?&]t=)[A-Za-z0-9_-]{8,}/g, "$1<redacted>")
		.replace(/(x-(?:brij|bridge)-token:\s*)[^\s"'`]+/gi, "$1<redacted>")
		.replace(/((?:brij|bridge)_t_\d+=)[^;\s"'`]+/g, "$1<redacted>");
	for (const secret of secrets) if (secret.length >= 8) out = out.split(secret).join("<redacted>");
	return out;
}

/**
 * Events redacted value by value (a `token` key's string blanked), never as serialized text, so each stays valid JSON.
 * Credential shapes too (secrets.ts), as a second line behind the channel's gates: a text logged before they scrubbed it,
 * or by a path that skips them, still never reaches the state ref.
 */
export function scrubEvents(events: readonly KatyEvent[], secrets: readonly string[] = []): KatyEvent[] {
	// A message the pilot was asked about and sent as it is (`secretsKept`) keeps its maybes; a certain one never does.
	const walk = (value: unknown, scrub: (text: string) => string, key?: string): unknown => {
		if (typeof value === "string") return key === "token" && value ? "<redacted>" : redact(scrub(value), secrets);
		if (Array.isArray(value)) return value.map((each) => walk(each, scrub));
		if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, walk(each, scrub, name)]));
		return value;
	};
	return events.map((event) => walk(event, event.kind === "message" && event.from === "pilot" && event.secretsKept ? redactCertain : redactCredentials) as KatyEvent);
}

/** What makes an event the same on two machines: its id where it has one, else the whole event. */
function identity(event: KatyEvent): string {
	return "id" in event && typeof event.id === "string" ? `${event.kind}:${event.id}` : JSON.stringify(event);
}

/** The deleted threads a log's tombstones name. */
function deletedThreads(events: readonly KatyEvent[]): string[] {
	return events.flatMap((event) => event.kind === "thread" && event.action === "deleted" ? [event.thread] : []);
}

/** A log without what its deleted threads held, their tombstones kept. */
function purge(events: readonly KatyEvent[]): KatyEvent[] {
	let out = [...events];
	for (const thread of deletedThreads(events)) {
		const belongs = inThread(out, thread);
		out = out.filter((event) => !belongs(event) || (event.kind === "thread" && event.action === "deleted"));
	}
	return out;
}

/**
 * Two logs as one: every event either has, once, `a`'s order kept and `b`'s new events placed by time; then each deleted
 * thread's events dropped from both, its tombstone kept.
 */
export function mergeLogs(a: readonly KatyEvent[], b: readonly KatyEvent[]): KatyEvent[] {
	const seen = new Set(a.map(identity));
	const out = [...a];
	for (const event of b) {
		const id = identity(event);
		if (seen.has(id)) continue;
		seen.add(id);
		let at = out.length;
		while (at > 0 && String((out[at - 1] as { at?: string }).at ?? "") > String((event as { at?: string }).at ?? "")) at--;
		out.splice(at, 0, event);
	}
	return purge(out);
}

/** The ids of what the pilot and katy said: what a save must never lose, but for deleted threads. */
function said(events: readonly KatyEvent[]): Set<string> {
	return new Set(events.flatMap((event) => event.kind === "message" || event.kind === "question" || event.kind === "answer" || event.kind === "signal" ? [event.id] : []));
}

/**
 * Whether `next` may go over the state's `prev`: refused when it would drop anything said that no deleted thread in
 * `next` explains (the bridge's no-shrink rule; a union merge never does, so this is the last guard).
 */
export function guardLog(next: readonly KatyEvent[], prev: readonly KatyEvent[]): string | null {
	const have = said(next);
	const deleted = new Set(deletedThreads(next));
	const lost = prev.filter((event) => {
		if (!("id" in event) || !said([event]).size || have.has(event.id)) return false;
		return ![...deleted].some((thread) => inThread(prev, thread)(event));
	});
	return lost.length ? `refused to put a conversation missing ${lost.length} of the state's items over it` : null;
}

// ---- the commit chain

/**
 * This machine's sync record: per ref, the pushed state commit it last saved or restored (never one only this machine
 * has) and the managed files it had then (so a file it no longer has is pruned); and `pending`, the commit an offline save
 * left on the local ref with the files it had then, until a save pushes.
 */
type Pending = { commit: string; local: string[] };
type SyncEntry = { base: string | null; at: string; local?: string[]; pending?: Pending };
const syncPath = (channel: KatyChannel) => join(channel.dir, "sync.json");
async function readSync(channel: KatyChannel): Promise<Record<string, SyncEntry>> {
	let text: string;
	try {
		text = await readFile(syncPath(channel), "utf8");
	} catch (error) {
		if (missing(error)) return {};
		return unreadable(syncPath(channel), error);
	}
	try {
		const value = JSON.parse(text);
		return value && typeof value === "object" && value.refs && typeof value.refs === "object" ? value.refs : {};
	} catch {
		// Not JSON: no base, so the next save or restore takes the state's copies and keeps this machine's aside.
		return {};
	}
}
async function syncOf(channel: KatyChannel, ref: string): Promise<{ base: string | null; local: string[]; pending: Pending | null; builds: boolean }> {
	const entry = (await readSync(channel))[ref];
	const pending = entry?.pending && typeof entry.pending.commit === "string" ? { commit: entry.pending.commit, local: Array.isArray(entry.pending.local) ? entry.pending.local.map(String) : [] } : null;
	// `builds`: the sync was recorded by a katy that keeps build records (an older one left them on the ref unmanaged).
	return { base: typeof entry?.base === "string" ? entry.base : null, local: Array.isArray(entry?.local) ? entry.local.map(String) : [], pending, builds: (entry as { builds?: unknown } | undefined)?.builds === true };
}
/**
 * What a restore step compares the tip against: this machine's own offline commit when the tip is that commit (nothing on
 * it is newer than this machine), else the sync base.
 */
async function compareFiles(main: string, sync: { base: string | null; pending: Pending | null }, tip: string | null, baseFiles: Map<string, string> | null): Promise<Map<string, string> | null> {
	return tip && sync.pending?.commit === tip ? baseFilesOf(main, tip) : baseFiles;
}
/** The managed files of this machine's sync base, or null when it has none it can read (never synced, or the commit is gone). */
async function baseFilesOf(main: string, base: string | null): Promise<Map<string, string> | null> {
	if (!base || (await git(main, ["cat-file", "-e", `${base}^{commit}`])).code !== 0) return null;
	return readFiles(main, base, managed);
}
/** Records a sync: `base` (a pushed commit) clears any pending offline commit; `pending` alone keeps the base as it was. */
async function writeSync(channel: KatyChannel, ref: string, base: string | null, more: { local?: string[]; pending?: Pending } = {}) {
	const refs = await readSync(channel);
	const was = refs[ref];
	const local = more.local ?? was?.local;
	refs[ref] = { base, at: new Date().toISOString(), ...(local ? { local } : {}), ...(more.pending ? { pending: more.pending } : {}), builds: true } as typeof refs[string];
	await mkdir(dirname(syncPath(channel)), { recursive: true });
	await writeFile(syncPath(channel), `${JSON.stringify({ refs }, null, 2)}\n`, { mode: 0o600 });
}

/** The ref's tip, fetched from the remote (the source of truth); the local ref when the remote can't be reached. */
async function fetchTip(main: string, config: StateConfig): Promise<{ tip: string | null; offline: boolean }> {
	const fetched = await git(main, ["fetch", "--no-tags", "-q", config.remote, `+${config.ref}:${config.ref}`]);
	const offline = fetched.code !== 0 && !/couldn't find remote ref|no such ref/i.test(fetched.stderr);
	const local = await git(main, ["rev-parse", "-q", "--verify", `${config.ref}^{commit}`]);
	return { tip: local.code === 0 ? local.stdout.trim() : null, offline };
}

/** The conversation a state commit holds, or undefined when it has none. */
function readConversation(main: string, commit: string | null): Promise<string | undefined> {
	return readPath(main, commit, CONVERSATION);
}

/** The file at `path` in a state commit, or undefined when it has none. */
async function readPath(main: string, commit: string | null, path: string): Promise<string | undefined> {
	let tree = commit;
	const parts = path.split("/");
	for (const [at, part] of parts.entries()) {
		if (!tree) return undefined;
		const entry = (await listTree(main, tree)).find((each) => each.name.equals(Buffer.from(part)));
		if (!entry || entry.type !== (at === parts.length - 1 ? "blob" : "tree")) return undefined;
		tree = entry.oid;
	}
	return ok(main, ["cat-file", "blob", tree!]);
}

/** The state-ref paths an app's import said its old store kept there (`import` events' `drop`): the next save drops them. */
function dropsOf(events: readonly KatyEvent[]): string[] {
	return [...new Set(events.flatMap((event) => (event.kind === "import" ? event.drop ?? [] : [])))].filter((path) => path !== CONVERSATION);
}

/** The secrets a save redacts besides the token shapes: brij's token file, and the team bridge's, if this machine has them. */
export function secretsOf(hero: Hero): string[] {
	const out: string[] = [];
	for (const file of [join(hero.local, "brij", "token"), join(hero.local, "bridge", "token"), join(hero.local, "bridge-token")]) {
		try {
			const token = readFileSync(file, "utf8").trim();
			if (token) out.push(token);
		} catch { /* none */ }
	}
	return out;
}

export type SaveResult = {
	pilot: string; ref: string; commit: string | null; changed: boolean; pushed: boolean; events: number; files?: string[]; dropped?: string[]; claim?: StateClaim | null; error?: string; offline?: boolean; refused?: boolean;
	/** The state's files this save wrote here first (the tip changed them since this machine's sync base, or it had none). */
	pulled?: string[];
	/** This machine's own copies kept aside (`<file>.local-<time>`) where, with no sync base, the state's copy took their place. */
	backedUp?: string[];
	/** Files changed both here and on the state since this machine's sync base: this machine's copy went over the state's. */
	conflicts?: string[];
};

/**
 * Why a push failed: `rejected` when the remote moved on (fetch, merge again and retry), `refused` when it will keep
 * refusing (a hook or a protected ref declining it, permission denied), `offline` for anything else (unreachable).
 */
export function pushFailure(stderr: string): "rejected" | "refused" | "offline" {
	if (/\[rejected\]|non-fast-forward|fetch first|stale info|failed to update ref|cannot lock ref|incorrect old value/i.test(stderr)) return "rejected";
	if (/\[remote rejected\]|denied|deny|declined|protected|forbidden|not allowed|\b403\b/i.test(stderr)) return "refused";
	return "offline";
}

/** Why a push couldn't reach the remote, in one useful line: git's first `fatal:`/`error:` line, not its closing advice. */
export function offlineReason(config: StateConfig, stderr: string, code: number): string {
	const lines = stderr.split("\n").map((line) => line.trim()).filter(Boolean);
	const cause = (lines.find((line) => /^(fatal|error|ssh):/i.test(line)) ?? lines[0] ?? `exit ${code}`).replace(/^(fatal|error):\s*/i, "");
	return `couldn't reach ${config.remote} to push ${config.ref} (${cause}): the save is kept on this machine, and the next save carries it`;
}

export type SaveOptions = {
	env?: NodeJS.ProcessEnv;
	/** The claim to record, given the tip's (a read-modify-write a concurrent save can't lose): null drops it, undefined leaves it. */
	claim?: (held: StateClaim | null) => StateClaim | null | undefined;
	/** Tests: runs between the live log's read and the archive's, both under the log's lock. */
	afterLogRead?: () => Promise<void>;
};

/**
 * Saves katy's live state to the state ref: this machine's conversation, scrubbed and merged by event with the tip's;
 * BRAIN.md, other efforts' BRAIN.md and every managed worktree's CONTEXT.md, scrubbed and merged three ways against what
 * this machine last synced; the claim when `options.claim` sets it; the team bridge's old main-checkout contexts that a
 * BRAIN.md records folded (`foldMarker`) dropped. Before merging, the tip's files this machine is behind on are written
 * here (as a restore does; with no sync base, every one that differs, this machine's kept aside), so the commit recorded
 * as synced holds only what this machine has. One commit on the tip when anything changed, pushed and never forced; only
 * a pushed commit (or the fetched tip) becomes the sync base. A local log that isn't valid JSON lines is refused (no
 * commit); so is any merge that would lose what the state holds; a file it can't read (other than a missing one) fails
 * the save with `unreadable`.
 */
export async function saveState(hero: Hero, channel: KatyChannel, config: StateConfig, reason = "save", options: SaveOptions = {}): Promise<SaveResult> {
	const base = { pilot: config.pilot, ref: config.ref };
	const logFile = join(channel.dir, "log.jsonl");
	// The live log and the archive (lib/katy/rotate.ts) read as one snapshot, under the log's lock and released before any
	// git: a revive between two unlocked reads could take a thread out of the archive after the log was read, and this
	// save would carry it in neither.
	const { localText, archived } = await channel.snapshot(async () => {
		let localText = "";
		try {
			localText = await readFile(logFile, "utf8");
		} catch (error) {
			if (!missing(error)) unreadable(logFile, error);
		}
		await options.afterLogRead?.();
		return { localText, archived: archivedLog(channel.dir) };
	});
	const local = parseLog(localText);
	if (local.broken) {
		return { ...base, commit: null, changed: false, pushed: false, events: 0, error: `refused to save: ${logFile} has a line that isn't JSON; run katy:state restore, which keeps it aside and takes the state's` };
	}
	const secrets = secretsOf(hero);
	// The archive too: a thread rotated out before any save reached the ref still goes on it, so another machine's
	// restore has it. Merged by identity, so a thread on the ref already, or live again, adds nothing.
	const mine = scrubEvents([...archived, ...local.events], secrets);
	const sync = await syncOf(channel, config.ref);
	const baseFiles = await baseFilesOf(hero.dir, sync.base);
	const trees = worktreePaths(hero, options.env);
	const pulled: string[] = [];
	const backedUp: string[] = [];
	// What earlier attempts took from their tip (or found already equal to it), by path: synced, not edited here. A retry
	// compares against these, so a copy pulled from a tip that has moved on since is never laid over the newer one.
	const took = new Map<string, string>();
	let error: string | undefined;
	let efforts: EffortKey[] | undefined;
	for (let attempt = 0; attempt < 4; attempt++) {
		const { tip, offline } = await fetchTip(hero.dir, config);
		const theirsText = await readConversation(hero.dir, tip);
		const theirs = theirsText === undefined ? { events: [], broken: false } : parseLog(theirsText);
		// The state's copy is broken: this machine's stands in its place, merged with what of it still parses.
		const merged = mergeLogs(theirs.events, mine);
		const why = guardLog(merged, theirs.events);
		if (why) return { ...base, commit: null, changed: false, pushed: false, events: merged.length, error: why };
		const text = logText(merged);
		const talked = theirsText !== text && !(theirsText === undefined && merged.length === 0);
		const tipFiles = await readFiles(hero.dir, tip, (path) => managed(path) || OLD_CONTEXT.test(path) || path === CLAIM);
		// Behind the tip: take what it changed since this machine's base (all that differs with no base) before merging.
		const restored = restoreFiles(hero, tipFiles, await compareFiles(hero.dir, sync, tip, baseFiles), trees, false, secrets, took, sync.builds ? null : new Set([...sync.local, ...(sync.pending?.local ?? [])]));
		for (const path of restored.written) if (!pulled.includes(path)) pulled.push(path);
		backedUp.push(...restored.backedUp);
		// Brains an older katy parked by an effort's name move to the effort's id, here and on the state, once. The
		// efforts are read only when a name-keyed folder may be there that no save checked in the last day: one that
		// stays (an orphan, a leftover) is recorded, so it doesn't cost every later save a read of the efforts.
		let tipBrains = tipFiles;
		const legacyKeys = (files: Map<string, string>) => [...files.keys()].flatMap((path) => { const key = /^katy\/efforts\/([^/]+)\/BRAIN\.md$/.exec(path)?.[1]; return key !== undefined && legacyBrainKey(key) ? [key] : []; });
		const checked = checkedBrainKeys(hero);
		if ([...legacyKeys(tipFiles), ...parkedKeys(hero).filter(legacyBrainKey)].some((key) => !checked.has(key))) {
			efforts ??= await readEfforts({ main: hero.dir, pilot: config.pilot }).catch(() => []);
			// Under the switch's lock (the brains' one writer): while a switch is in flight it holds the lock and has migrated
			// itself (its own save comes here too), so this save moves nothing and checks again next time. Held only for these
			// synchronous moves, so a switch asked meanwhile is refused for no longer than that, never waits on git.
			const lock = takeBrainLock(hero.dir);
			if (lock) {
				try {
					// An id this machine already holds a brain under (the live BRAIN.md's, the marker's; a folder it had before
					// this migration) is taken: no name folder or path moves onto it.
					const moved = new Set(migrateBrains(hero, efforts).map((one) => one.to));
					const taken = [liveBrainKey(hero, efforts), ...parkedKeys(hero).filter((key) => !moved.has(key))].filter((key): key is string => key !== null);
					tipBrains = migrateBrainPaths(tipFiles, efforts, taken);
					recordCheckedBrainKeys(hero, [...legacyKeys(tipBrains), ...parkedKeys(hero).filter(legacyBrainKey)]);
				} finally {
					lock.release();
				}
			}
		}
		const localFiles = gather(hero, trees, secrets);
		for (const [path, text] of tipFiles) if (managed(path) && localFiles.get(path) === text) took.set(path, text);
		const conflicts = restored.kept.filter((path) => !took.has(path));
		const next = mergeFiles(tipBrains, new Map([...(baseFiles ?? new Map()), ...took]), localFiles, new Set([...sync.local, ...(sync.pending?.local ?? [])]));
		const changes = changesFrom(tipFiles, next);
		// The team bridge's main-checkout contexts a BRAIN.md records folded, by the tip's content: dropped; and an app's old
		// store on the ref (its import named them), dropped by this save, once.
		const folded = foldedIn(next);
		const oids = await blobOids(hero.dir, tip, (path) => OLD_CONTEXT.test(path));
		const dropped = [...oids].filter(([path, oid]) => folded.has(`${path} ${oid}`)).map(([path]) => path);
		for (const path of dropsOf(merged)) if (!dropped.includes(path) && (await readPath(hero.dir, tip, path)) !== undefined) dropped.push(path);
		changes.push(...dropped.map((path) => ({ path, text: null })));
		const held = parseClaim(tipFiles.get(CLAIM));
		const claim = options.claim?.(held);
		if (claim !== undefined) {
			const next = claim === null ? null : claimText(claim);
			if ((tipFiles.get(CLAIM) ?? null) !== next) changes.push({ path: CLAIM, text: next });
		}
		const record = (commit: string | null) => writeSync(channel, config.ref, commit, { local: [...localFiles.keys()] });
		const files = changes.map((change) => change.path).filter((path) => path !== CLAIM && !dropped.includes(path));
		const extra = { ...(claim !== undefined ? { claim } : {}), ...(pulled.length ? { pulled } : {}), ...(backedUp.length ? { backedUp } : {}), ...(conflicts.length ? { conflicts } : {}) };
		if (!talked && changes.length === 0) {
			// Offline, the tip is the local ref, maybe a commit only this machine has: never a sync base.
			if (!offline) await record(tip);
			return { ...base, commit: tip, changed: false, pushed: !offline, events: merged.length, files: [], ...extra, ...(offline ? { offline } : {}) };
		}
		if (talked) changes.push({ path: CONVERSATION, text });
		const tree = await editTree(hero.dir, tip, changes);
		const what = [talked ? "conversation" : "", files.length ? `${files.length} file${files.length === 1 ? "" : "s"}` : "", claim !== undefined && changes.some((change) => change.path === CLAIM) ? "claim" : "", dropped.length ? `dropped ${dropped.join(", ")}` : ""].filter(Boolean).join(", ");
		const commit = (await ok(hero.dir, [...(await commitIdentity(hero.dir, config.pilot)), "commit-tree", tree, ...(tip ? ["-p", tip] : [])], `state: ${config.pilot} katy ${what} (${reason})\n`)).trim();
		const push = await git(hero.dir, ["push", "-q", config.remote, `${commit}:${config.ref}`]);
		const done = { ...base, events: merged.length, files, ...(dropped.length ? { dropped } : {}), ...extra };
		if (push.code === 0) {
			await ok(hero.dir, ["update-ref", config.ref, commit]);
			await record(commit);
			return { ...done, commit, changed: true, pushed: true };
		}
		const failure = pushFailure(push.stderr);
		error = failure === "offline" ? offlineReason(config, push.stderr, push.code) : push.stderr.trim().split("\n").pop() ?? `exit ${push.code}`;
		if (failure === "refused") {
			// Refused for good: nothing kept locally, so commits don't pile up behind a push that will never go through.
			return { ...done, commit: null, changed: false, pushed: false, error: push.stderr.trim() || error, refused: true };
		}
		if (failure === "offline") {
			// Offline: the commit is kept on the local ref for the next save, which merges again and carries it. The sync base
			// stays where it was: the next forced fetch drops this commit, and this machine's edits must still count as its own.
			await git(hero.dir, ["update-ref", config.ref, commit]);
			await writeSync(channel, config.ref, sync.base, { local: sync.local, pending: { commit, local: [...localFiles.keys()] } });
			return { ...done, commit, changed: true, pushed: false, error, offline: true };
		}
	}
	return { ...base, commit: null, changed: false, pushed: false, events: 0, error: error ?? "the push kept being rejected" };
}

export type RestoreResult = {
	pilot: string; ref: string; commit: string | null; written: boolean; events: number; added: number; aside?: string; kept?: string;
	/** BRAIN.md, efforts' BRAIN.md and worktree contexts: written here, kept (changed here too), or with no home here. */
	files: FilesRestored;
	/** Who the state names as katy. */
	claim: StateClaim | null;
	/** The team bridge's main-checkout contexts still on the ref, for katy to fold into BRAIN.md once. */
	old: string[];
};

/**
 * Restores katy's live state from the state ref. The conversation: the tip's events merged into this machine's log, under
 * the log's lock, so nothing either side has is lost (but deleted threads); a local log that isn't valid JSON lines is kept
 * aside and the state's taken; a state copy that isn't leaves the local log as it is; never an empty log over a full one.
 * The files: each the state changed since this machine last synced is written, unless changed here too (`force` takes the
 * state's); with no sync base, the state's copy is taken and this machine's kept aside; this machine's machine-local
 * sections stay. Offline, the sync base stays where it was.
 */
export async function restoreState(hero: Hero, channel: KatyChannel, config: StateConfig, options: { force?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<RestoreResult> {
	const base = { pilot: config.pilot, ref: config.ref };
	const { tip, offline } = await fetchTip(hero.dir, config);
	const sync = await syncOf(channel, config.ref);
	const tipFiles = await readFiles(hero.dir, tip, (path) => managed(path) || OLD_CONTEXT.test(path) || path === CLAIM);
	const trees = worktreePaths(hero, options.env);
	const files = restoreFiles(hero, tipFiles, await compareFiles(hero.dir, sync, tip, await baseFilesOf(hero.dir, sync.base)), trees, options.force, secretsOf(hero), new Map(), sync.builds ? null : new Set([...sync.local, ...(sync.pending?.local ?? [])]));
	const rest = { files, claim: parseClaim(tipFiles.get(CLAIM)), old: [...tipFiles.keys()].filter((path) => OLD_CONTEXT.test(path)) };
	// Offline, the tip is the local ref, maybe a commit only this machine has: never a sync base.
	// A build record this machine had at its last sync, removed here and still on the tip (restore leaves it removed),
	// stays in the list: the next save prunes it from the ref rather than taking it for one this machine never had.
	const done = async () => {
		if (offline) return undefined;
		const here = [...gather(hero, trees).keys()];
		// Build records only: a markdown context another machine still edits must stay guarded by "tip unchanged since base".
		const removed = sync.local.filter((path) => /^katy\/builds\/[^/]+\.jsonl$/.test(path) && !here.includes(path) && tipFiles.has(path));
		return writeSync(channel, config.ref, tip, { local: [...here, ...removed] });
	};
	const theirsText = await readConversation(hero.dir, tip);
	if (theirsText === undefined) {
		await done();
		return { ...base, commit: tip, written: false, events: 0, added: 0, ...rest };
	}
	const theirs = parseLog(theirsText);
	if (theirs.broken) {
		await done();
		return { ...base, commit: tip, written: false, events: 0, added: 0, kept: `${config.ref}'s ${CONVERSATION} isn't valid JSON lines: kept this machine's conversation`, ...rest };
	}
	const result = await channel.rewrite((text) => {
		const local = parseLog(text);
		if (local.broken) {
			const kept = unarchived(channel.dir, theirs.events);
			return { text: logText(kept), aside: true, before: 0, after: kept.length };
		}
		// Threads the log's rotation archived here stay in the archive, unless the state has them taken up again (lib/katy/rotate.ts).
		const merged = mergeLogs(local.events, unarchived(channel.dir, theirs.events));
		return { text: logText(merged), aside: false, before: local.events.length, after: merged.length };
	});
	await done();
	return { ...base, commit: tip, written: result.changed, events: result.after, added: Math.max(0, result.after - result.before), ...(result.aside ? { aside: result.aside } : {}), ...rest };
}

export type CompactResult = { pilot: string; ref: string; before: string | null; commit: string | null; dropped: number; pushed: boolean; error?: string };

/**
 * Replaces the state ref's history with one fresh commit holding the tip's tree, so text the tip no longer holds (deleted
 * threads, pruned contexts) leaves it. Only on the pilot's word: nothing calls it on its own. Refuses when the remote can't
 * be fetched (it would compact a stale copy); pushes with a lease on the tip it fetched, so a save another machine made
 * meanwhile refuses it (run it again).
 */
export async function compactState(hero: Hero, channel: KatyChannel, config: StateConfig, options: { beforePush?: () => Promise<void> } = {}): Promise<CompactResult> {
	const base = { pilot: config.pilot, ref: config.ref };
	const fetched = await git(hero.dir, ["fetch", "--no-tags", "-q", config.remote, `+${config.ref}:${config.ref}`]);
	if (fetched.code !== 0) {
		const why = fetched.stderr.trim().split("\n").pop() ?? `exit ${fetched.code}`;
		return { ...base, before: null, commit: null, dropped: 0, pushed: false, error: /couldn't find remote ref|no such ref/i.test(fetched.stderr) ? `no ${config.ref} on ${config.remote}: nothing to compact` : `can't fetch ${config.ref} from ${config.remote} (${why})` };
	}
	const tip = (await ok(hero.dir, ["rev-parse", "--verify", `${config.ref}^{commit}`])).trim();
	const count = Number((await ok(hero.dir, ["rev-list", "--count", tip])).trim());
	if (count <= 1) return { ...base, before: tip, commit: tip, dropped: 0, pushed: true };
	const tree = (await ok(hero.dir, ["rev-parse", `${tip}^{tree}`])).trim();
	const commit = (await ok(hero.dir, ["commit-tree", tree], `state: ${config.pilot} compacted (${count - 1} older snapshots dropped)\n`)).trim();
	await options.beforePush?.();
	const push = await git(hero.dir, ["push", "-q", `--force-with-lease=${config.ref}:${tip}`, config.remote, `${commit}:${config.ref}`]);
	if (push.code !== 0) {
		const why = push.stderr.trim().split("\n").pop() ?? `exit ${push.code}`;
		return { ...base, before: tip, commit: null, dropped: 0, pushed: false, error: /stale info|rejected|fetch first/i.test(push.stderr) ? `the state moved since it was fetched (another save): run it again (${why})` : `push to ${config.remote} failed (${why})` };
	}
	await ok(hero.dir, ["update-ref", config.ref, commit]);
	// The same files: this machine's next save merges against the fresh commit.
	const sync = await syncOf(channel, config.ref);
	if (sync.base === tip) await writeSync(channel, config.ref, commit);
	return { ...base, before: tip, commit, dropped: count - 1, pushed: true };
}

/** Who the state names as katy: the tip's `claim.json`, fetched first unless `fetch` is false (then the local ref's). */
/**
 * The pilot's presence as the state ref's conversation last saved it (the local copy of the ref, no fetch), or null when
 * the ref, its conversation or a presence signal in it isn't there: katy fails closed on a log that lost its Stop.
 */
export async function readStatePresence(hero: Hero, config: StateConfig): Promise<PilotPresence | null> {
	const tip = (await git(hero.dir, ["rev-parse", "-q", "--verify", `${config.ref}^{commit}`])).stdout.trim() || null;
	if (!tip) return null;
	const run = await git(hero.dir, ["cat-file", "blob", `${tip}:${CONVERSATION}`]);
	if (run.code !== 0) return null;
	const events: KatyEvent[] = [];
	for (const line of run.stdout.split("\n")) {
		if (!line) continue;
		try {
			events.push(JSON.parse(line) as KatyEvent);
		} catch { /* a cut line */ }
	}
	const found = presenceOf(events);
	return found.since ? found : null;
}

export async function readStateClaim(hero: Hero, config: StateConfig, fetch = true): Promise<StateClaim | null> {
	const tip = fetch ? (await fetchTip(hero.dir, config)).tip : (await git(hero.dir, ["rev-parse", "-q", "--verify", `${config.ref}^{commit}`])).stdout.trim() || null;
	if (!tip) return null;
	const run = await git(hero.dir, ["cat-file", "blob", `${tip}:${CLAIM}`]);
	return run.code === 0 ? parseClaim(run.stdout) : null;
}

/**
 * The team bridge's main-checkout contexts on the local copy of the state ref (no fetch), for onboard to report: each
 * path, its object id and the marker (`foldMarker`) katy writes in BRAIN.md once it has folded that content in.
 */
export async function oldContexts(hero: Hero, config: StateConfig): Promise<{ path: string; oid: string; fold: string }[]> {
	const tip = (await git(hero.dir, ["rev-parse", "-q", "--verify", `${config.ref}^{commit}`])).stdout.trim() || null;
	return [...(await blobOids(hero.dir, tip, (path) => OLD_CONTEXT.test(path)))].map(([path, oid]) => ({ path, oid, fold: foldMarker(path, oid) }));
}

/** The object ids of a state commit's blobs that `want` picks, by path. */
async function blobOids(main: string, commit: string | null, want: (path: string) => boolean): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	if (!commit) return out;
	const run = await gitBytes(main, ["ls-tree", "-r", "-z", commit]);
	if (run.code !== 0) return out;
	for (const entry of run.out.toString("utf8").split("\0").filter(Boolean)) {
		const tab = entry.indexOf("\t");
		const [, type, oid] = entry.slice(0, tab).split(" ") as [string, string, string];
		if (type === "blob" && want(entry.slice(tab + 1))) out.set(entry.slice(tab + 1), oid);
	}
	return out;
}

// ---- an app's old conversation, imported once

/** What an import may carry: what the pilot and katy said and did, never a connection or a delivery record. */
const IMPORTED = new Set(["message", "question", "answer", "thread", "withdraw"]);
const ACTIONS = new Set(["closed", "reopened", "deleted", "seen", "close-request"]);
/** A state-ref path an import may name for dropping: relative, plain names, never katy's own. */
const PATH = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;

function invalid(at: number, why: string): never {
	throw new KatyError(`Event ${at + 1} of the import ${why}.`, 400, "invalid");
}

/**
 * An import's events, checked and rebuilt field by field (anything else dropped): messages (the pilot's with `user`,
 * katy's with `session`), questions, answers, thread actions and withdrawals, each with a uuid id and a time.
 */
export function cleanImported(raw: unknown): KatyEvent[] {
	if (!Array.isArray(raw)) throw new KatyError("An import's events are a list of katy events.", 400, "invalid");
	if (raw.length > 50_000) throw new KatyError("An import takes at most 50000 events.", 413, "invalid");
	const id = (value: unknown, at: number, what: string) => (typeof value === "string" && ID.test(value) ? value : invalid(at, `names its ${what} by a uuid`));
	const maybeId = (value: unknown, at: number, what: string) => (value === undefined || value === null || value === "" ? undefined : id(value, at, what));
	const text = (value: unknown, at: number, what: string, max = MAX_TEXT) => (typeof value === "string" && value.trim() ? value.slice(0, max) : invalid(at, `has no ${what}`));
	const who = (value: unknown, at: number, what: string) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 200) : invalid(at, `names no ${what}`));
	return raw.map((event: any, at): KatyEvent => {
		if (!event || typeof event !== "object" || !IMPORTED.has(event.kind)) invalid(at, "is not a message, question, answer, thread action or withdrawal");
		const when = typeof event.at === "string" && event.at.length <= 40 && !Number.isNaN(Date.parse(event.at)) ? event.at : invalid(at, "has no time");
		const thread = maybeId(event.thread, at, "thread");
		const t = thread ? { thread } : {};
		if (event.kind === "message") {
			if (event.from === "pilot") {
				const images = Array.isArray(event.images) ? event.images.map(String).filter((name: string) => IMAGE.test(name)).slice(0, MAX_IMAGES) : [];
				const command = event.command && typeof event.command.name === "string" && SLUG.test(event.command.name) ? { name: event.command.name, ...(typeof event.command.instruction === "string" && event.command.instruction.trim() ? { instruction: event.command.instruction.slice(0, MAX_TEXT) } : {}) } : undefined;
				return { kind: "message", id: id(event.id, at, "id"), at: when, from: "pilot", text: text(event.text, at, "text"), ...t, user: who(event.user, at, "pilot (user)"), ...(images.length ? { images } : {}), ...(command ? { command } : {}) };
			}
			if (event.from === "katy") {
				const session = typeof event.session === "string" && SESSION.test(event.session) ? event.session : invalid(at, "names no session katy spoke in");
				const replyTo = maybeId(event.replyTo, at, "reply-to");
				return { kind: "message", id: id(event.id, at, "id"), at: when, from: "katy", text: text(event.text, at, "text"), ...t, session, ...(typeof event.title === "string" && event.title.trim() ? { title: event.title.trim().slice(0, 120) } : {}), ...(replyTo ? { replyTo } : {}), ...(event.proposal === true ? { proposal: true as const } : {}) };
			}
			return invalid(at, "is a message from neither the pilot nor katy");
		}
		if (event.kind === "question") {
			const options = Array.isArray(event.options) ? event.options : [];
			if (options.length < 1 || options.length > MAX_OPTIONS) invalid(at, `has 1 to ${MAX_OPTIONS} options`);
			const clean = options.map((option: any) => ({ id: id(option?.id, at, "option"), label: text(option?.label, at, "option label", MAX_LABEL), ...(typeof option?.hint === "string" && option.hint.trim() ? { hint: option.hint.slice(0, MAX_HINT) } : {}) }));
			const recommended = maybeId(event.recommended, at, "recommended option");
			if (recommended && !clean.some((option: { id: string }) => option.id === recommended)) invalid(at, "recommends none of its options");
			const session = typeof event.session === "string" && SESSION.test(event.session) ? event.session : invalid(at, "names no session katy asked in");
			const replyTo = maybeId(event.replyTo, at, "reply-to");
			return { kind: "question", id: id(event.id, at, "id"), at: when, text: text(event.text, at, "question"), options: clean, session, ...t, ...(recommended ? { recommended } : {}), ...(replyTo ? { replyTo } : {}) };
		}
		if (event.kind === "answer") {
			return { kind: "answer", id: id(event.id, at, "id"), at: when, question: id(event.question, at, "question"), option: id(event.option, at, "option"), user: who(event.user, at, "pilot (user)") };
		}
		if (event.kind === "thread") {
			if (!ACTIONS.has(event.action)) invalid(at, "is no thread action katy knows");
			const by = event.by === "katy" ? "katy" : event.by === "pilot" ? "pilot" : invalid(at, "says neither the pilot nor katy did it");
			return {
				kind: "thread", id: id(event.id, at, "id"), at: when, thread: id(event.thread, at, "thread"), action: event.action, by,
				...(by === "pilot" ? { user: who(event.user, at, "pilot (user)") } : { session: typeof event.session === "string" && SESSION.test(event.session) ? event.session : invalid(at, "names no session") }),
				...(typeof event.count === "number" && Number.isInteger(event.count) && event.count >= 0 ? { count: event.count } : {}),
			};
		}
		const retract = maybeId(event.retract, at, "retract");
		return { kind: "withdraw", at: when, id: id(event.id, at, "id"), ...(retract ? { retract } : {}) };
	});
}

export type ImportResult = { source: string; added: number; kept: number; heard: number; drop: string[]; id: string | null };

/**
 * An app's old conversation, imported into katy's once (`katy:import`): `events` (checked by `cleanImported`) that the log
 * hasn't got, by event, placed by time among katy's own (as a restore merges them); those of `heard` the old store had
 * heard, marked heard, so no katy is handed them again; and `drop`, the old store's paths on the pilot's state ref, which
 * the next save drops. Idempotent: an event the log has already is skipped, and an import that adds nothing writes nothing.
 * Two machines importing the same old store (with the same ids) add each event once.
 */
export async function importEvents(channel: KatyChannel, source: unknown, raw: unknown, options: { heard?: readonly unknown[]; drop?: readonly unknown[]; now?: () => number } = {}): Promise<ImportResult> {
	const name = typeof source === "string" && SLUG.test(source) ? source : null;
	if (!name) throw new KatyError(`An import names its source in lowercase kebab (the app's old store), not ${JSON.stringify(source)}.`, 400, "invalid");
	const events = cleanImported(raw);
	const drop = [...new Set((options.drop ?? []).map(String).map((path) => path.trim()).filter(Boolean))];
	for (const path of drop) if (!PATH.test(path) || path.split("/").some((part) => part === "." || part === "..") || path === CONVERSATION) throw new KatyError(`An import drops a path on the state ref, plain and relative, never katy's own: not ${JSON.stringify(path)}.`, 400, "invalid");
	const wanted = new Set((options.heard ?? []).map(String));
	const ids = new Set(events.flatMap((event) => ("id" in event && event.kind !== "withdraw" ? [event.id] : [])));
	let result: ImportResult = { source: name, added: 0, kept: 0, heard: 0, drop, id: null };
	await channel.rewrite((text) => {
		const local = parseLog(text);
		if (local.broken) throw new KatyError(`${join(channel.dir, "log.jsonl")} has a line that isn't JSON: run katy:restore-state first, which keeps it aside.`, 409, "broken");
		const have = new Set(local.events.map(identity));
		const fresh = events.filter((event) => !have.has(identity(event)));
		// An approval card that ran out of time (lib/katy/approval-retry.ts) is answered by the pilot's click only, never
		// by an imported answer.
		const asks = new Set(local.events.flatMap((event) => (event.kind === "question" && event.approval ? [event.id] : [])));
		const forged = fresh.find((event) => event.kind === "answer" && asks.has(event.question));
		if (forged) throw new KatyError("An import never answers an approval that ran out of time: only the pilot's own click in an app does. Nothing was imported.", 403, "not-pilot");
		const dropNew = drop.filter((path) => !dropsOf(local.events).includes(path));
		if (fresh.length === 0 && dropNew.length === 0) {
			result = { ...result, kept: events.length };
			return { text, aside: false, before: local.events.length, after: local.events.length };
		}
		const freshIds = fresh.flatMap((event) => ("id" in event && event.kind !== "withdraw" ? [event.id] : []));
		const heard = freshIds.filter((each) => wanted.has(each) && ids.has(each));
		const marker: KatyEvent = { kind: "import", id: randomUUID(), at: new Date((options.now ?? Date.now)()).toISOString(), source: name, ids: freshIds, heard, ...(drop.length ? { drop } : {}) };
		const merged = [...mergeLogs(local.events, fresh), marker];
		result = { source: name, added: fresh.length, kept: events.length - fresh.length, heard: heard.length, drop, id: marker.id };
		return { text: logText(merged), aside: false, before: local.events.length, after: merged.length };
	});
	return result;
}

export type StateFile = { pilot: string; ref: string; commit: string | null; path: string; text: string | null };

/** One file at the tip of the pilot's state ref (fetched first): what an app migrating from an old store there reads. */
export async function readStateFile(hero: Hero, config: StateConfig, path: unknown): Promise<StateFile> {
	const name = typeof path === "string" ? path.trim() : "";
	if (!PATH.test(name) || name.split("/").some((part) => part === "." || part === "..")) throw new KatyError(`A path on the state ref is plain and relative, not ${JSON.stringify(path)}.`, 400, "invalid");
	const { tip } = await fetchTip(hero.dir, config);
	const text = await readPath(hero.dir, tip, name);
	return { pilot: config.pilot, ref: config.ref, commit: tip, path: name, text: text ?? null };
}


/**
 * The switch lock (`takeSwitching`), taken for a save's brain migration: null while a switch, or another save's
 * migration, holds it (that one moves the brains; this save leaves them). Never waits. A dead switch's record is left
 * alone too (null): `takeSwitching` would clear it as stale, and only `reapSwitch`, before the next switch, may, after it
 * tells that switch's thread and puts the checkout back; a dead save's own record (`BRAIN_MIGRATION`) is cleared.
 */
export function takeBrainLock(main: string): ReturnType<typeof takeSwitching> | null {
	let held: { to?: unknown } | null = null;
	try {
		held = JSON.parse(readFileSync(switchingFile(main), "utf8")) as { to?: unknown };
	} catch {}
	if (held && held.to !== BRAIN_MIGRATION && !readSwitching(main)) return null;
	try {
		return takeSwitching(main, BRAIN_MIGRATION);
	} catch (error) {
		if ((error as { code?: unknown }).code === "switching") return null;
		throw error;
	}
}
