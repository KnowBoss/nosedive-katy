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
 *   the commit is kept locally and the next save carries it. Every other path on the ref (the bridge's chat, contexts, a
 *   claim) is carried over untouched.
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
export function git(dir: string, args: string[], input?: string): Promise<Run> {
	return new Promise((done) => {
		const child = spawn("git", ["-C", dir, ...args], { windowsHide: true, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
		let stdout = "";
		let stderr = "";
		child.stdout!.on("data", (data) => (stdout += data));
		child.stderr!.on("data", (data) => (stderr += data));
		child.on("error", (error) => done({ code: -1, stdout, stderr: stderr + error.message }));
		child.on("close", (code) => done({ code: code ?? -1, stdout, stderr }));
		if (child.stdin) {
			child.stdin.on("error", () => {});
			child.stdin.end(input);
		}
	});
}
async function ok(dir: string, args: string[], input?: string): Promise<string> {
	const run = await git(dir, args, input);
	if (run.code !== 0) throw new Error(`git ${args[0]}: ${run.stderr.trim() || `exit ${run.code}`}`);
	return run.stdout;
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

/** A state commit's files. */
async function readTree(main: string, commit: string | null): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	if (!commit) return files;
	const listed = await git(main, ["ls-tree", "-r", "-z", commit]);
	if (listed.code !== 0) return files;
	for (const entry of listed.stdout.split("\0").filter(Boolean)) {
		const [info, path] = entry.split("\t") as [string, string];
		files.set(path, await ok(main, ["cat-file", "blob", info.split(" ")[2]!]));
	}
	return files;
}

/** Files as a git tree, nested directories included; its sha. */
async function writeTree(main: string, files: Map<string, string>): Promise<string> {
	type Dir = { files: Map<string, string>; dirs: Map<string, Dir> };
	const root: Dir = { files: new Map(), dirs: new Map() };
	for (const [path, text] of files) {
		const parts = path.split("/");
		let dir = root;
		for (const part of parts.slice(0, -1)) {
			if (!dir.dirs.has(part)) dir.dirs.set(part, { files: new Map(), dirs: new Map() });
			dir = dir.dirs.get(part)!;
		}
		dir.files.set(parts.at(-1)!, text);
	}
	const make = async (dir: Dir): Promise<string> => {
		const lines: string[] = [];
		for (const [name, text] of dir.files) lines.push(`100644 blob ${(await ok(main, ["hash-object", "-w", "--stdin"], text)).trim()}\t${name}`);
		for (const [name, sub] of dir.dirs) lines.push(`040000 tree ${await make(sub)}\t${name}`);
		return (await ok(main, ["mktree", "-z"], lines.map((line) => `${line}\0`).join(""))).trim();
	};
	return make(root);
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

export type SaveResult = { pilot: string; ref: string; commit: string | null; changed: boolean; pushed: boolean; events: number; error?: string; offline?: boolean };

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
		const files = await readTree(hero.dir, tip);
		const theirsText = files.get(CONVERSATION);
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
		files.set(CONVERSATION, text);
		const tree = await writeTree(hero.dir, files);
		const commit = (await ok(hero.dir, ["commit-tree", tree, ...(tip ? ["-p", tip] : [])], `state: ${config.pilot} katy conversation (${reason})\n`)).trim();
		const push = await git(hero.dir, ["push", "-q", config.remote, `${commit}:${config.ref}`]);
		if (push.code === 0) {
			await ok(hero.dir, ["update-ref", config.ref, commit]);
			await writeSync(channel, config.ref, commit);
			return { ...base, commit, changed: true, pushed: true, events: merged.length };
		}
		error = push.stderr.trim().split("\n").pop() ?? `exit ${push.code}`;
		if (!/rejected|non-fast-forward|fetch first|stale info|failed to update ref|cannot lock/i.test(push.stderr)) {
			// Offline or refused for good: kept locally; the next save, merged again, carries it.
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
	const theirsText = tip ? (await readTree(hero.dir, tip)).get(CONVERSATION) : undefined;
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
