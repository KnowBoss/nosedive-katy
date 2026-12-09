import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { inThread, KatyError, type KatyChannel, type KatyEvent } from "./channel.ts";
import type { Hero } from "./hero.ts";

/**
 * Katy's state code: the conversation (katy's `log.jsonl`) saved to and restored from the pilot's state ref, so a katy on
 * another machine picks it up. Ported from team-nosedive's bridge state (`capes/bridge`, `bridge --save-state`) with its
 * fixed rules (brij "Chat state"):
 *
 * - Scrub: tokens are redacted as values of the parsed events, then serialized again; never the serialized text.
 * - Never invalid: a local log with a line that isn't JSON is never committed; restore keeps it aside
 *   (`log.jsonl.broken-<time>`) and takes the state's. A state copy that isn't JSON leaves the local log as it is.
 * - Merge by event: every event either side has, once, in time order; a deleted thread's tombstone drops what the thread
 *   held from both sides. So a save never puts fewer events over the state's (but for deleted threads), and a guard
 *   refuses any that would.
 * - One commit per save, on the tip, pushed and never forced: a rejected push fetches, merges again and retries; offline,
 *   the commit is kept locally and the next save carries it; refused for good (a hook, a protected ref, permission
 *   denied), nothing is kept and the save reports `refused`. Every other entry on the ref (the bridge's chat, contexts, a
 *   claim) is carried over by object id and mode, never decoded; only `katy/log.jsonl` is rewritten.
 *
 * Who the pilot is and where the ref lives are pluggable (`StateConfig`): by default the `kind: pilot` doc whose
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
export function gitBytes(dir: string, args: string[], input?: string | Buffer, env: Record<string, string> = {}): Promise<RawRun> {
	return new Promise((done) => {
		const child = spawn("git", ["-C", dir, ...args], { windowsHide: true, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } });
		const out: Buffer[] = [];
		const err: Buffer[] = [];
		let failed = "";
		child.stdout!.on("data", (data: Buffer) => out.push(data));
		child.stderr!.on("data", (data: Buffer) => err.push(data));
		const finish = (code: number) => done({ code, out: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8") + failed });
		child.on("error", (error) => {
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
export async function git(dir: string, args: string[], input?: string | Buffer, env?: Record<string, string>): Promise<Run> {
	const run = await gitBytes(dir, args, input, env);
	return { code: run.code, stdout: run.out.toString("utf8"), stderr: run.stderr };
}
async function ok(dir: string, args: string[], input?: string | Buffer, env?: Record<string, string>): Promise<string> {
	const run = await git(dir, args, input, env);
	if (run.code !== 0) throw new Error(`git ${args[0]}: ${run.stderr.trim() || `exit ${run.code}`}`);
	return run.stdout;
}

/** Who signs a state commit when git knows no one on this machine (a CI runner, a fresh box): katy itself. */
export const KATY_IDENT = { name: "katy", email: "katy@nosedive.local" };

/**
 * The identity env a state commit needs: none when git has an author and a committer here (the machine's own identity
 * signs it), else katy's (`KATY_IDENT`) for whichever is missing, on that one git call only; never written to any config.
 */
export async function commitIdentity(dir: string): Promise<Record<string, string>> {
	const env: Record<string, string> = {};
	for (const [role, key] of [["AUTHOR", "GIT_AUTHOR_IDENT"], ["COMMITTER", "GIT_COMMITTER_IDENT"]] as const) {
		if ((await git(dir, ["var", key])).code === 0) continue;
		env[`GIT_${role}_NAME`] = KATY_IDENT.name;
		env[`GIT_${role}_EMAIL`] = KATY_IDENT.email;
	}
	return env;
}

// ---- who the pilot is, and where the state lives

/** The default resolver: the `kind: pilot` doc in the hero's kb whose `meta.git-email` is `git config user.email`. */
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
		const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
		if (!head || !/^kind:\s*pilot\s*$/m.test(head)) continue;
		const mail = /^\s+git-email:\s*["']?([^"'\s]+)/m.exec(head)?.[1]?.toLowerCase();
		const name = /^name:\s*["']?([^"'\s]+)/m.exec(head)?.[1];
		if (mail === email && name) return name;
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
		throw new KatyError(`Katy can't tell who the pilot is: no kind: pilot doc in ${join(hero.dir, "kb")} has meta.git-email equal to git config user.email. Add one, or name the pilot (KATY_STATE_PILOT, or katy: state-pilot: in .nosedive/local/config.yaml).`, 400, "no-pilot");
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

/** Events redacted value by value (a `token` key's string blanked), never as serialized text, so each stays valid JSON. */
export function scrubEvents(events: readonly KatyEvent[], secrets: readonly string[] = []): KatyEvent[] {
	const walk = (value: unknown, key?: string): unknown => {
		if (typeof value === "string") return key === "token" && value ? "<redacted>" : redact(value, secrets);
		if (Array.isArray(value)) return value.map((each) => walk(each));
		if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, walk(each, name)]));
		return value;
	};
	return events.map((event) => walk(event) as KatyEvent);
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

/** This machine's sync record: per ref, the state commit it last saved or restored. */
const syncPath = (channel: KatyChannel) => join(channel.dir, "sync.json");
async function readSync(channel: KatyChannel): Promise<Record<string, { base: string | null; at: string }>> {
	try {
		const value = JSON.parse(await readFile(syncPath(channel), "utf8"));
		return value && typeof value === "object" && value.refs && typeof value.refs === "object" ? value.refs : {};
	} catch {
		return {};
	}
}
async function writeSync(channel: KatyChannel, ref: string, base: string | null) {
	const refs = await readSync(channel);
	refs[ref] = { base, at: new Date().toISOString() };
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

/** A tree's entries as `ls-tree -z` prints them, kept as bytes: `<mode> <type> <oid>`, the name, the whole entry. */
async function listTree(main: string, tree: string): Promise<{ mode: string; type: string; oid: string; name: Buffer; raw: Buffer }[]> {
	const run = await gitBytes(main, ["ls-tree", "-z", tree]);
	if (run.code !== 0) throw new Error(`git ls-tree: ${run.stderr.trim() || `exit ${run.code}`}`);
	const entries = [];
	for (let start = 0, end = run.out.indexOf(0); end !== -1; start = end + 1, end = run.out.indexOf(0, start)) {
		const raw = run.out.subarray(start, end);
		const tab = raw.indexOf(9);
		const [mode, type, oid] = raw.subarray(0, tab).toString("latin1").split(" ") as [string, string, string];
		entries.push({ mode, type, oid, name: raw.subarray(tab + 1), raw });
	}
	return entries;
}

/** The conversation a state commit holds, or undefined when it has none. */
async function readConversation(main: string, commit: string | null): Promise<string | undefined> {
	let tree = commit;
	const parts = CONVERSATION.split("/");
	for (const [at, part] of parts.entries()) {
		if (!tree) return undefined;
		const entry = (await listTree(main, tree)).find((each) => each.name.equals(Buffer.from(part)));
		if (!entry || entry.type !== (at === parts.length - 1 ? "blob" : "tree")) return undefined;
		tree = entry.oid;
	}
	return ok(main, ["cat-file", "blob", tree!]);
}

/**
 * `tree` (a tree-ish, or null for none) with the blob at `path` set to `blob`, as a new tree's sha. Only the trees on the
 * way to `path` are rewritten; every other entry, at any depth, is carried by its object id and mode, its bytes and its
 * name never decoded.
 */
async function setBlob(main: string, tree: string | null, path: readonly string[], blob: string): Promise<string> {
	const [name, ...rest] = path as [string, ...string[]];
	const entries = tree ? await listTree(main, tree) : [];
	const at = entries.findIndex((each) => each.name.equals(Buffer.from(name)));
	const old = at === -1 ? undefined : entries[at];
	const entry = rest.length
		? `040000 tree ${await setBlob(main, old?.type === "tree" ? old.oid : null, rest, blob)}\t${name}`
		: `100644 blob ${blob}\t${name}`;
	const lines = [...entries.filter((_, each) => each !== at).map((each) => each.raw), Buffer.from(entry)];
	return (await ok(main, ["mktree", "-z"], Buffer.concat(lines.flatMap((line) => [line, Buffer.from([0])])))).trim();
}

/** The secrets a save redacts besides the token shapes: brij's token file, if this machine has one. */
function secretsOf(hero: Hero): string[] {
	const out: string[] = [];
	for (const app of ["brij", "bridge"]) {
		try {
			const token = readFileSync(join(hero.local, app, "token"), "utf8").trim();
			if (token) out.push(token);
		} catch { /* none */ }
	}
	return out;
}

export type SaveResult = { pilot: string; ref: string; commit: string | null; changed: boolean; pushed: boolean; events: number; error?: string; offline?: boolean; refused?: boolean };

/**
 * Why a push failed: `rejected` when the remote moved on (fetch, merge again and retry), `refused` when it will keep
 * refusing (a hook or a protected ref declining it, permission denied), `offline` for anything else (unreachable).
 */
export function pushFailure(stderr: string): "rejected" | "refused" | "offline" {
	if (/\[rejected\]|non-fast-forward|fetch first|stale info|failed to update ref|cannot lock ref|incorrect old value/i.test(stderr)) return "rejected";
	if (/\[remote rejected\]|denied|deny|declined|protected|forbidden|not allowed|\b403\b/i.test(stderr)) return "refused";
	return "offline";
}

/**
 * Saves katy's conversation to the state ref: this machine's log, scrubbed, merged by event with the tip's, one commit
 * on the tip when anything changed, pushed and never forced. A local log that isn't valid JSON lines is refused (no
 * commit); so is any merge that would lose what the state holds.
 */
export async function saveState(hero: Hero, channel: KatyChannel, config: StateConfig, reason = "save"): Promise<SaveResult> {
	const base = { pilot: config.pilot, ref: config.ref };
	const localText = await readFile(join(channel.dir, "log.jsonl"), "utf8").catch(() => "");
	const local = parseLog(localText);
	if (local.broken) {
		return { ...base, commit: null, changed: false, pushed: false, events: 0, error: `refused to save: ${join(channel.dir, "log.jsonl")} has a line that isn't JSON; run katy:restore-state, which keeps it aside and takes the state's` };
	}
	const mine = scrubEvents(local.events, secretsOf(hero));
	let error: string | undefined;
	for (let attempt = 0; attempt < 4; attempt++) {
		const { tip, offline } = await fetchTip(hero.dir, config);
		const theirsText = await readConversation(hero.dir, tip);
		const theirs = theirsText === undefined ? { events: [], broken: false } : parseLog(theirsText);
		// The state's copy is broken: this machine's stands in its place, merged with what of it still parses.
		const merged = mergeLogs(theirs.events, mine);
		const why = guardLog(merged, theirs.events);
		if (why) return { ...base, commit: null, changed: false, pushed: false, events: merged.length, error: why };
		const text = logText(merged);
		if (theirsText === text) {
			await writeSync(channel, config.ref, tip);
			return { ...base, commit: tip, changed: false, pushed: !offline, events: merged.length, ...(offline ? { offline } : {}) };
		}
		if (!tip && merged.length === 0) return { ...base, commit: null, changed: false, pushed: true, events: 0 };
		const blob = (await ok(hero.dir, ["hash-object", "-w", "--stdin"], text)).trim();
		const tree = await setBlob(hero.dir, tip, CONVERSATION.split("/"), blob);
		const commit = (await ok(hero.dir, ["commit-tree", tree, ...(tip ? ["-p", tip] : [])], `state: ${config.pilot} katy conversation (${reason})\n`, await commitIdentity(hero.dir))).trim();
		const push = await git(hero.dir, ["push", "-q", config.remote, `${commit}:${config.ref}`]);
		if (push.code === 0) {
			await ok(hero.dir, ["update-ref", config.ref, commit]);
			await writeSync(channel, config.ref, commit);
			return { ...base, commit, changed: true, pushed: true, events: merged.length };
		}
		error = push.stderr.trim().split("\n").pop() ?? `exit ${push.code}`;
		const failure = pushFailure(push.stderr);
		if (failure === "refused") {
			// Refused for good: nothing kept locally, so commits don't pile up behind a push that will never go through.
			return { ...base, commit: null, changed: false, pushed: false, events: merged.length, error: push.stderr.trim() || error, refused: true };
		}
		if (failure === "offline") {
			// Offline: kept locally; the next save, merged again, carries it.
			await git(hero.dir, ["update-ref", config.ref, commit]);
			return { ...base, commit, changed: true, pushed: false, events: merged.length, error, offline: true };
		}
	}
	return { ...base, commit: null, changed: false, pushed: false, events: 0, error: error ?? "the push kept being rejected" };
}

export type RestoreResult = { pilot: string; ref: string; commit: string | null; written: boolean; events: number; added: number; aside?: string; kept?: string };

/**
 * Restores katy's conversation from the state ref: the tip's events merged into this machine's log, under the log's lock,
 * so nothing either side has is lost (but deleted threads). A local log that isn't valid JSON lines is kept aside and the
 * state's taken; a state copy that isn't leaves the local log as it is. Never writes an empty log over a full one.
 */
export async function restoreState(hero: Hero, channel: KatyChannel, config: StateConfig): Promise<RestoreResult> {
	const base = { pilot: config.pilot, ref: config.ref };
	const { tip } = await fetchTip(hero.dir, config);
	const theirsText = await readConversation(hero.dir, tip);
	if (theirsText === undefined) return { ...base, commit: tip, written: false, events: 0, added: 0 };
	const theirs = parseLog(theirsText);
	if (theirs.broken) {
		return { ...base, commit: tip, written: false, events: 0, added: 0, kept: `${config.ref}'s ${CONVERSATION} isn't valid JSON lines: kept this machine's conversation` };
	}
	const result = await channel.rewrite((text) => {
		const local = parseLog(text);
		if (local.broken) return { text: logText(theirs.events), aside: true, before: 0, after: theirs.events.length };
		const merged = mergeLogs(local.events, theirs.events);
		return { text: logText(merged), aside: false, before: local.events.length, after: merged.length };
	});
	await writeSync(channel, config.ref, tip);
	return { ...base, commit: tip, written: result.changed, events: result.after, added: Math.max(0, result.after - result.before), ...(result.aside ? { aside: result.aside } : {}) };
}
