import { copyFileSync, type Dirent, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { KatyError, SESSION } from "./channel.ts";
import { type EffortTree, isTreeBlock, treeBlock, withTree } from "./effort-tree.ts";
import { git, gitBytes } from "./state.ts";
import { git as gitSync, nosediveHome, type Hero } from "./hero.ts";
import { HERO_MODE, isHeroMode, OLD_HERO_MODE } from "./hero-mode.ts";

/**
 * Katy's live state besides the conversation: BRAIN.md (the main checkout's live state, per effort), each managed
 * worktree's CONTEXT.md and katy's claim, as files on the pilot's state ref (goal katy-brain-is-live-state). Ported from
 * an earlier bridge cape's state (`bridge --save-state`):
 *
 *   katy/BRAIN.md                     <main>/.nosedive/local/BRAIN.md (the current effort's)
 *   katy/efforts/<key>/BRAIN.md       <main>/.nosedive/local/katy/efforts/<key>/BRAIN.md (a parked brain: <key> is the
 *                                     effort's id, `hero` for the hero mode; an older katy's, by effort name or
 *                                     under `main`, the hero mode's old name, migrates)
 *   context/feats/<name>.md           <main>/.nosedive/local/feats/<name>/.nosedive/local/CONTEXT.md
 *   context/worktrees/<name>.md       <main>/.nosedive/local/worktrees/<name>/.nosedive/local/CONTEXT.md
 *   context/adhoc/<name>.md           ~/.nosedive/worktrees/<name>/.nosedive/local/CONTEXT.md
 *   katy/builds/<id>.jsonl            <main>/.nosedive/local/katy/builds/<id>.jsonl (a build record: katy-build)
 *   claim.json                        none: which session is katy (harness, session, host, since, mode, tookOver)
 *
 * Every file is scrubbed (`scrubFile`): a markdown file keeps no `## Machine-local` section and no line naming a pid, a
 * port, a localhost address or a /tmp/ path; a build record keeps every event, those values redacted in it; no token.
 * A build record merges as the union of its events (`unionJsonl`), never last-writer-wins. A save merges three ways against the commit this machine last synced with, so a machine never
 * drops what another wrote, and a file this machine had and has no more (a removed worktree) is pruned. It first takes
 * what the tip changed since (with no sync base, the tip's copy of each file, this machine's kept aside), so the commit it
 * records as synced holds only what this machine has. Any other entry
 * on the ref is carried over by object id.
 */

export const BRAIN = "katy/BRAIN.md";
export const CLAIM = "claim.json";
/** The team bridge's main-checkout context, folded into BRAIN.md once (`context/main-checkout.md`, `context/<effort>/main-checkout.md`). */
export const OLD_CONTEXT = /^context\/(?:(?!feats\/|worktrees\/|adhoc\/)[^/]+\/)?main-checkout\.md$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Whether katy keeps a state path from this machine's files (else it is carried over untouched). */
export const managed = (path: string) => path === BRAIN || /^katy\/efforts\/[^/]+\/BRAIN\.md$/.test(path) || /^context\/(feats|worktrees|adhoc)\/[^/]+\.md$/.test(path) || BUILD.test(path);
/** A build record's state path (`katy/builds/<id>.jsonl`), its id in group 1. */
const BUILD = /^katy\/builds\/([^/]+)\.jsonl$/;
const buildFileOf = (hero: Hero, id: string) => join(hero.local, "katy", "builds", `${id}.jsonl`);

/** Whether a file system error means only that the file isn't there. Anything else (a directory, no permission, an I/O error) is not "missing". */
export const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** Fails a state step that can't read a file: it must not be taken as missing, or a save would prune what the ref holds. */
export function unreadable(file: string, error: unknown): never {
	throw new KatyError(`katy can't read ${file} (${(error as NodeJS.ErrnoException)?.code ?? (error as Error)?.message}): nothing was saved; fix it and run it again.`, 500, "unreadable");
}

/** A file's text, null only when it isn't there; any other error fails with `unreadable`. */
export const read = (file: string): string | null => {
	try {
		return readFileSync(file, "utf8");
	} catch (error) {
		if (missing(error)) return null;
		return unreadable(file, error);
	}
};
const contextOf = (dir: string) => join(dir, ".nosedive", "local", "CONTEXT.md");
export const brainFile = (hero: Hero) => join(hero.local, "BRAIN.md");
/** A parked brain's file on this machine, by its key (an effort's id, `hero`, or an unmatched folder's name). */
export const effortBrainFile = (hero: Hero, key: string) => join(hero.local, "katy", "efforts", key, "BRAIN.md");
/** A parked brain's path on the state ref. */
export const brainPath = (key: string) => `katy/efforts/${key}/BRAIN.md`;

// ---- what is state, and what never is

const MACHINE_LOCAL = /machine[- ]local/i;
const LOCAL_LINE = /\bpids?\b[\s:=#]*\d{2,}|\bports?\b[\s:=#]*\d{2,}|(?:\blocalhost|\b127\.0\.0\.1|\b0\.0\.0\.0|\[::1?\]):\d+|(?:^|[\s(`'"=:/])\/tmp\//i;

/** Text with tokens and the given secrets redacted: brij's and the bridge's link tokens, headers, cookies and JSON token values. */
export function redactText(text: string, secrets: readonly string[] = []): string {
	let out = text
		.replace(/([?&]t=)[A-Za-z0-9_-]{8,}/g, "$1<redacted>")
		.replace(/(x-(?:brij|bridge)-token:\s*)[^\s"'`]+/gi, "$1<redacted>")
		.replace(/("token"\s*:\s*")[^"]+/g, "$1<redacted>")
		.replace(/((?:brij|bridge)_t_\d+=)[^;\s"'`]+/g, "$1<redacted>");
	for (const secret of secrets) if (secret.length >= 8) out = out.split(secret).join("<redacted>");
	return out;
}

/**
 * A markdown file as the state keeps it: without any section whose heading says machine-local, without any line naming a
 * pid, a port, a localhost address with a port or a /tmp/ path, tokens and secrets redacted.
 */
export function scrubText(text: string, secrets: readonly string[] = []): string {
	const out: string[] = [];
	let skip = 0;
	for (const line of text.split("\n")) {
		const heading = /^(#{1,6})\s+(.*)$/.exec(line);
		if (heading) {
			const level = heading[1]!.length;
			if (skip && level <= skip) skip = 0;
			if (!skip && MACHINE_LOCAL.test(heading[2]!)) {
				skip = level;
				continue;
			}
		}
		if (skip || LOCAL_LINE.test(line)) continue;
		out.push(line);
	}
	return redactText(out.join("\n"), secrets);
}

/** What in a value names this machine: a pid or port number, a localhost or 0.0.0.0 address with its port, a /tmp/ path (`file:///tmp/...` and `path=/tmp/...` too). */
const LOCAL_SPANS: [RegExp, string][] = [
	[/\b(pids?|ports?)\b([\s:=#]*)\d{2,}/gi, "$1$2<machine-local>"],
	[/(?:\blocalhost|\b127\.0\.0\.1|\b0\.0\.0\.0|\[::1?\]):\d+/gi, "<machine-local>"],
	[/(^|[\s(\[`'"=:/])(?:\/private)?\/tmp\/[^\s)\]`'",;]*/gi, "$1<machine-local>"],
	// A URL with an explicit port: a dev server or a VM's tunnel (`http://myvm:4966/`, `http://10.0.0.4:4966/`).
	[/\bhttps?:\/\/[^\s/:@]+:\d{2,5}\b[^\s)]*/gi, "<machine-local>"],
	// A dev tunnel (its port is in the host name), macOS and Windows temp dirs, a bare `:3000`, an ssh port.
	// Bounded before the literal, so a long value with no spaces scans in linear time.
	[/[^\s/]{1,253}\.devtunnels\.ms\b\S*/gi, "<machine-local>"],
	// A bare IPv4 address with a port (`10.0.0.4:4966`).
	[/\b(?:\d{1,3}\.){3}\d{1,3}:\d{2,5}\b/g, "<machine-local>"],
	[/(?:\/private)?\/var\/folders\/\S*|\b[a-z]:\\Users\\[^\s\\]+\\AppData\\Local\\Temp\\?\S*/gi, "<machine-local>"],
	[/(?:^|\s):\d{2,5}\b/g, " <machine-local>"],
	[/\bssh\b[^\n]{0,200}?\s-p\s*\d{2,5}/gi, "<machine-local>"],
];

/**
 * A value as the state keeps it: `<machine-local>` whole when it names this machine (as BRAIN.md's line is dropped
 * whole: a span can't be bounded safely, "ports 3000 and 3001"), else as it is.
 */
export const scrubValue = (text: string) => (LOCAL_LINE.test(text) || LOCAL_SPANS.some(([re]) => (re.lastIndex = 0, (!re.source.includes("devtunnels") || /devtunnels\.ms/i.test(text)) && re.test(text))) ? "<machine-local>" : text);

const keepVerdict = (raw: string, scrubbed: string) => {
	const verdict = /^\s*(pass|fail)\b/i.exec(raw)?.[1];
	return verdict && !/^\s*(pass|fail)\b/i.test(scrubbed) ? `${verdict}: ${scrubbed}` : scrubbed;
};

/**
 * A JSON-lines file (a build record) as the state keeps it: every line kept, scrubbed field by field (a string value
 * naming a pid, a port, a localhost address or a /tmp/ path is `<machine-local>`), so no event is lost to a port in its text;
 * a line that isn't JSON (cut short by a crash) is dropped; tokens and secrets redacted.
 */
export function scrubJsonl(text: string, secrets: readonly string[] = []): string {
	const walk = (value: unknown): unknown => {
		if (typeof value === "string") return scrubValue(redactText(value, secrets));
		if (Array.isArray(value)) return value.map(walk);
		// A PR's check keeps its verdict when its text is redacted ("pass: moot in /tmp/x" is "pass: <machine-local>"):
		// another machine must still see that it passed.
		if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, key === "check" && typeof inner === "string" ? keepVerdict(inner, walk(inner) as string) : walk(inner)]));
		return value;
	};
	const out: string[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		let value: unknown;
		try {
			value = JSON.parse(line);
		} catch {
			continue;
		}
		out.push(JSON.stringify(walk(value)));
	}
	// Each value is redacted above (tokens and secrets too): a second pass over the serialized line could cut a JSON
	// escape (`\"`) and leave a line that no longer parses, an event lost on the ref.
	return out.length ? `${out.join("\n")}\n` : "";
}

/** One event of a build record, parsed, with the key the merge dedupes it by: its id, else (older events) its scrubbed form. */
function eventsOf(text: string, secrets: readonly string[]): { key: string; seq: number; at: string; start: boolean; line: string }[] {
	const out: { key: string; seq: number; at: string; start: boolean; line: string }[] = [];
	// Older events carry no `seq`: their time stands in, so they sort among the rest as before.
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		let event: Record<string, unknown>;
		try {
			event = JSON.parse(line) as Record<string, unknown>;
		} catch {
			continue;
		}
		if (!event || typeof event !== "object") continue;
		const key = typeof event.id === "string" && event.id ? `id:${event.id}` : `ev:${scrubJsonl(line, secrets).trim()}`;
		out.push({ key, seq: typeof event.seq === "number" ? event.seq : Date.parse(String(event.at ?? "")) || 0, at: String(event.at ?? ""), start: event.op === "start", line });
	}
	return out;
}

/**
 * Two copies of a build record merged as the union of their events (an append-only log: no machine's event is lost),
 * deduped by event id, the first copy's line kept where both have it (this machine's, unscrubbed); its start first,
 * then by `seq` (a hybrid logical clock: what a machine wrote after seeing an event comes after it, the rest by time),
 * then by time and event id, so both machines order ties the same way.
 */
export function unionJsonl(mine: string, theirs: string, secrets: readonly string[] = []): string {
	const seen = new Set<string>();
	const all = [...eventsOf(mine, secrets), ...eventsOf(theirs, secrets)].filter((event) => !seen.has(event.key) && (seen.add(event.key), true));
	const ordered = all.map((event, at) => ({ ...event, n: at })).sort((a, b) => Number(b.start) - Number(a.start) || a.seq - b.seq || (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : a.n - b.n));
	return ordered.length ? `${ordered.map((event) => event.line).join("\n")}\n` : "";
}

/** A state file scrubbed as its kind needs: a build record field by field, markdown line by line. */
export const scrubFile = (path: string, text: string, secrets: readonly string[] = []) => (path.endsWith(".jsonl") ? scrubJsonl(text, secrets) : scrubText(text, secrets));

/** A markdown file's machine-local sections, as they are: kept on this machine when a restore writes the state's copy. */
export function machineLocal(text: string): string {
	const out: string[] = [];
	let keep = 0;
	for (const line of text.split("\n")) {
		const heading = /^(#{1,6})\s+(.*)$/.exec(line);
		if (heading) {
			const level = heading[1]!.length;
			if (keep && level <= keep) keep = 0;
			if (!keep && MACHINE_LOCAL.test(heading[2]!)) keep = level;
		}
		if (keep) out.push(line);
	}
	return out.join("\n").replace(/\n+$/, "");
}

/** The state's copy of a file with this machine's machine-local sections laid back on, at the end. */
export function withMachineLocal(stateText: string, localText: string | null): string {
	const mine = localText === null ? "" : machineLocal(localText);
	return mine ? `${stateText.replace(/\n*$/, "")}\n\n${mine}\n` : stateText;
}

// ---- where each state path lives on this machine

/** The hero's managed worktrees by state path: those under `.nosedive/local/feats|worktrees` and `~/.nosedive/worktrees`. */
export function worktreePaths(hero: Hero, env: NodeJS.ProcessEnv = process.env): Map<string, string> {
	const out = new Map<string, string>();
	const list = gitSync(hero.dir, "worktree", "list", "--porcelain").out;
	const home = join(nosediveHome(env), "worktrees");
	const under = (path: string, base: string) => {
		const rel = relative(base, path);
		return rel && !rel.startsWith("..") && !isAbsolute(rel) && !rel.includes(sep) && NAME.test(rel) ? rel : null;
	};
	for (const block of list.split(/\r?\n\r?\n/)) {
		const raw = /^worktree (.+)$/m.exec(block)?.[1];
		if (!raw) continue;
		const path = resolve(raw);
		const feat = under(path, join(hero.local, "feats"));
		const old = under(path, join(hero.local, "worktrees"));
		const adhoc = under(path, home);
		if (feat) out.set(`context/feats/${feat}.md`, path);
		else if (old) out.set(`context/worktrees/${old}.md`, path);
		else if (adhoc) out.set(`context/adhoc/${adhoc}.md`, path);
	}
	return out;
}

/** A state path's file on this machine, or null when it has none here (a worktree that isn't here). */
export function localPath(hero: Hero, path: string, worktrees: Map<string, string>): string | null {
	if (path === BRAIN) return brainFile(hero);
	const effort = /^katy\/efforts\/([^/]+)\/BRAIN\.md$/.exec(path)?.[1];
	if (effort) return NAME.test(effort) ? effortBrainFile(hero, effort) : null;
	const build = BUILD.exec(path)?.[1];
	if (build) return NAME.test(build) ? buildFileOf(hero, build) : null;
	const dir = worktrees.get(path);
	return dir ? contextOf(dir) : null;
}

/** This machine's state files, scrubbed: BRAIN.md, other efforts' BRAIN.md, every managed worktree's CONTEXT.md and the build records. */
export function gather(hero: Hero, worktrees: Map<string, string>, secrets: readonly string[] = []): Map<string, string> {
	const files = new Map<string, string>();
	const add = (path: string, file: string) => {
		const text = read(file);
		if (text !== null) files.set(path, scrubFile(path, text, secrets));
	};
	add(BRAIN, brainFile(hero));
	let efforts: string[] = [];
	const dir = join(hero.local, "katy", "efforts");
	try {
		efforts = effortFolders(dir);
	} catch (error) {
		if (!missing(error)) unreadable(dir, error);
	}
	for (const effort of efforts) add(`katy/efforts/${effort}/BRAIN.md`, effortBrainFile(hero, effort));
	const builds = join(hero.local, "katy", "builds");
	try {
		for (const name of readdirSync(builds)) {
			const id = /^(.+)\.jsonl$/.exec(name)?.[1];
			if (id && NAME.test(id)) add(`katy/builds/${id}.jsonl`, buildFileOf(hero, id));
		}
	} catch (error) {
		if (!missing(error)) unreadable(builds, error);
	}
	for (const [path, dir] of worktrees) add(path, contextOf(dir));
	return files;
}

// ---- trees

export type TreeEntry = { mode: string; type: string; oid: string; name: Buffer; raw: Buffer };

/** A tree's entries as `ls-tree -z` prints them, kept as bytes. */
export async function listTree(main: string, tree: string): Promise<TreeEntry[]> {
	const run = await gitBytes(main, ["ls-tree", "-z", tree]);
	if (run.code !== 0) throw new Error(`git ls-tree: ${run.stderr.trim() || `exit ${run.code}`}`);
	const entries: TreeEntry[] = [];
	for (let start = 0, end = run.out.indexOf(0); end !== -1; start = end + 1, end = run.out.indexOf(0, start)) {
		const raw = run.out.subarray(start, end);
		const tab = raw.indexOf(9);
		const [mode, type, oid] = raw.subarray(0, tab).toString("latin1").split(" ") as [string, string, string];
		entries.push({ mode, type, oid, name: raw.subarray(tab + 1), raw });
	}
	return entries;
}

async function must(main: string, args: string[], input?: string | Buffer): Promise<string> {
	const run = await git(main, args, input);
	if (run.code !== 0) throw new Error(`git ${args[0]}: ${run.stderr.trim() || `exit ${run.code}`}`);
	return run.stdout;
}

/** The files at the given paths of a state commit (those `want` picks), by path. */
export async function readFiles(main: string, commit: string | null, want: (path: string) => boolean): Promise<Map<string, string>> {
	const files = new Map<string, string>();
	if (!commit) return files;
	const run = await gitBytes(main, ["ls-tree", "-r", "-z", commit]);
	if (run.code !== 0) return files;
	for (const entry of run.out.toString("utf8").split("\0").filter(Boolean)) {
		const tab = entry.indexOf("\t");
		const path = entry.slice(tab + 1);
		const [, type, oid] = entry.slice(0, tab).split(" ") as [string, string, string];
		if (type !== "blob" || !want(path)) continue;
		files.set(path, (await gitBytes(main, ["cat-file", "blob", oid])).out.toString("utf8"));
	}
	return files;
}

export type TreeChange = { path: string; text: string | null };

/**
 * `tree` (or none) with each change applied: a path set to its text, or dropped (null), a tree left empty dropped too.
 * Only the trees on the way to a changed path are rewritten; every other entry keeps its object id, mode and name bytes.
 */
export async function editTree(main: string, tree: string | null, changes: readonly TreeChange[]): Promise<string> {
	const edit = async (at: string | null, list: readonly { parts: string[]; text: string | null }[], root: boolean): Promise<string | null> => {
		const entries = at ? await listTree(main, at) : [];
		const groups = new Map<string, { parts: string[]; text: string | null }[]>();
		for (const change of list) {
			const [head, ...rest] = change.parts as [string, ...string[]];
			groups.set(head, [...(groups.get(head) ?? []), { parts: rest, text: change.text }]);
		}
		const touched = [...groups.keys()].map((name) => Buffer.from(name));
		const lines: Buffer[] = entries.filter((entry) => !touched.some((name) => entry.name.equals(name))).map((entry) => entry.raw);
		for (const [name, group] of groups) {
			const leaf = group.find((change) => change.parts.length === 0);
			if (leaf) {
				if (leaf.text !== null) lines.push(Buffer.from(`100644 blob ${(await must(main, ["hash-object", "-w", "--stdin"], leaf.text)).trim()}\t${name}`));
				continue;
			}
			const old = entries.find((entry) => entry.name.equals(Buffer.from(name)));
			const sub = await edit(old?.type === "tree" ? old.oid : null, group, false);
			if (sub) lines.push(Buffer.from(`040000 tree ${sub}\t${name}`));
			else if (old && old.type !== "tree") lines.push(old.raw);
		}
		if (!lines.length && !root) return null;
		return (await must(main, ["mktree", "-z"], Buffer.concat(lines.flatMap((line) => [line, Buffer.from([0])])))).trim();
	};
	if (!changes.length && tree) return (await must(main, ["rev-parse", `${tree}^{tree}`])).trim();
	return (await edit(tree ? (await must(main, ["rev-parse", `${tree}^{tree}`])).trim() : null, changes.map((change) => ({ parts: change.path.split("/"), text: change.text })), true))!;
}

// ---- the merge

/**
 * The managed files to save: the tip's, with this machine's changes since it last synced laid over. A file this machine
 * has wins when it changed since that sync (or there was none); one it had then and has no more is pruned, unless the tip
 * changed it since.
 */
export function mergeFiles(tip: Map<string, string>, base: Map<string, string>, local: Map<string, string>, hadLocally: ReadonlySet<string>): Map<string, string> {
	const out = new Map([...tip].filter(([path]) => managed(path)));
	for (const [path, text] of local) {
		if (base.get(path) === text) continue;
		// A build record is an append-only log: this machine's events laid over the tip's, never in place of them.
		const theirs = BUILD.test(path) ? tip.get(path) : undefined;
		out.set(path, theirs === undefined ? text : unionJsonl(text, theirs));
	}
	for (const path of hadLocally) if (managed(path) && !local.has(path) && tip.get(path) === base.get(path)) out.delete(path);
	return out;
}

/** What turns the tip's managed files into `next`: each path set or dropped. */
export function changesFrom(tip: Map<string, string>, next: Map<string, string>): TreeChange[] {
	const out: TreeChange[] = [];
	for (const [path, text] of next) if (tip.get(path) !== text) out.push({ path, text });
	for (const path of tip.keys()) if (managed(path) && !next.has(path)) out.push({ path, text: null });
	return out;
}

/** What a restore did with each managed file of the state; `backedUp`, the files this machine's own copies were kept aside in. */
export type FilesRestored = { written: string[]; kept: string[]; unplaced: string[]; backedUp: string[] };

/** Where a file this machine had is kept aside when the state's copy takes its place: `<file>.local-<time>`. */
export const backupName = (file: string, at = new Date()) => `${file}.local-${at.toISOString().replace(/[:.]/g, "-")}`;

/**
 * Writes the state's managed files on this machine: each whose tip changed since this machine last synced (or that is
 * missing here) is written, this machine's machine-local sections kept; one changed here too is kept (`force` takes the
 * state's). With no sync base (a fresh or upgraded machine) nothing here is known to be newer: the state's copy is taken
 * and this machine's, when it differs, is kept aside (`backedUp`, `<file>.local-<time>`). A context whose worktree isn't
 * here stays in the state, `unplaced`. A save runs this first, so what it records as synced is what this machine has.
 * `known` overrides the base for the paths it names: a save that retries passes what it took from the previous tip, so
 * that copy counts as synced, not as an edit made here. `hadLocally`, the files this machine had at its last sync when an
 * older katy recorded it (null once this katy has): a build record it never had is written even when the tip didn't
 * change it, since the older katy carried it unmanaged.
 */
export function restoreFiles(hero: Hero, tip: Map<string, string>, base: Map<string, string> | null, worktrees: Map<string, string>, force = false, secrets: readonly string[] = [], known: ReadonlyMap<string, string> = new Map(), hadLocally: ReadonlySet<string> | null = null): FilesRestored {
	const out: FilesRestored = { written: [], kept: [], unplaced: [], backedUp: [] };
	const local = gather(hero, worktrees, secrets);
	for (const [path, text] of tip) {
		if (!managed(path)) continue;
		const file = localPath(hero, path, worktrees);
		if (!file) {
			out.unplaced.push(path);
			continue;
		}
		const mine = local.get(path);
		if (mine === text) continue;
		// A build record this machine has takes the tip's events it lacks (a union, never a copy kept aside): one it
		// doesn't have follows the rules below, so a record it removed stays removed.
		if (BUILD.test(path) && mine !== undefined) {
			const raw = read(file);
			// `force` takes the state's copy, as for any other file.
			const merged = raw === null || force ? text : unionJsonl(raw, text, secrets);
			if (raw !== merged && scrubJsonl(merged, secrets) !== mine) {
				writeFileSync(file, merged);
				out.written.push(path);
			}
			continue;
		}
		const hasBase = known.has(path) || base !== null;
		const was = known.has(path) ? known.get(path) : base?.get(path);
		// A build record missing here that this machine never had (it synced under an older katy, which left the record on
		// the ref unmanaged) is written though the tip didn't change since: it isn't one this machine removed.
		const neverHad = BUILD.test(path) && mine === undefined && hadLocally !== null && !hadLocally.has(path);
		if (!force && hasBase && was === text && !neverHad) continue;
		const changedHere = mine !== undefined && (!hasBase || was !== mine);
		if (changedHere && !force && hasBase) {
			out.kept.push(path);
			continue;
		}
		if (changedHere && !force) {
			const aside = backupName(file);
			copyFileSync(file, aside);
			out.backedUp.push(aside);
		}
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, withMachineLocal(text, read(file)));
		out.written.push(path);
	}
	return out;
}

// ---- the claim

export type StateClaim = {
	harness: string;
	session: string;
	host: string;
	since: string;
	mode?: string;
	tookOver?: { from: { harness: string; session: string; host: string; since: string }; at: string };
};

export function parseClaim(text: string | undefined | null): StateClaim | null {
	if (!text) return null;
	try {
		const value = JSON.parse(text) as StateClaim;
		// The session goes onto shell lines (the compaction hook's onboard command), so it must be one as connect takes it (SESSION).
		return value && typeof value.session === "string" && SESSION.test(value.session) && typeof value.harness === "string" ? value : null;
	} catch {
		return null;
	}
}

export const describeClaim = (claim: StateClaim) => `${claim.harness} session ${claim.session} on ${claim.host}, since ${claim.since}`;

/**
 * The claim to record for `session`: the held one renewed (its `since` kept) when it is this session's, else a new one,
 * with `tookOver` naming the session it replaced.
 */
export function nextClaim(held: StateClaim | null, session: string, harness: string, mode: string, at = new Date().toISOString(), host = hostname()): StateClaim {
	if (held && held.session !== session) {
		return { harness, session, host, since: at, mode, tookOver: { from: { harness: held.harness, session: held.session, host: held.host, since: held.since }, at } };
	}
	return { harness, session, host, since: held?.since ?? at, mode, ...(held?.tookOver ? { tookOver: held.tookOver } : {}) };
}

export const claimText = (claim: StateClaim) => `${JSON.stringify(claim, null, 2)}\n`;

// ---- the one-time migration from the team bridge's CONTEXT.md

/**
 * The line katy writes in BRAIN.md (any effort's) once it has folded an old main-checkout context in: the path and the
 * object id of the content it folded. A save drops an old path from the ref only when the state's BRAIN.md names it with
 * the tip's content, so no clone drops what nobody folded, and a context the bridge rewrote since is kept.
 */
export const foldMarker = (path: string, oid: string) => `<!-- katy:folded ${path} ${oid} -->`;

/** The old contexts the BRAIN.md files in `files` say were folded in, as `<path> <oid>`. */
export function foldedIn(files: Map<string, string>): Set<string> {
	const out = new Set<string>();
	for (const [path, text] of files) {
		if (path !== BRAIN && !/^katy\/efforts\/[^/]+\/BRAIN\.md$/.test(path)) continue;
		for (const match of text.matchAll(/<!--\s*katy:folded\s+(\S+)\s+([0-9a-f]{40}|[0-9a-f]{64})\s*-->/g)) out.add(`${match[1]} ${match[2]}`);
	}
	return out;
}

// ---- efforts' brains (keyed by effort id)

/** The hero mode's brain key (`hero`, the mode with no effort): fixed, never an effort's. An older katy parked it under `main` (`migrateHeroBrain`). */
export const HERO_BRAIN_KEY = HERO_MODE;
/** A brain's key and the name it goes by: an effort's id and current name, `hero` for the hero mode, or an unmatched folder's name. */
export type BrainRef = { key: string; name: string };
/** What a brain is matched by: an effort's id and its current name. */
export type EffortKey = { id: string; name: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An effort's brain key: its id (a rename needs no move), else its name when its doc has no id. */
const keyOf = (effort: EffortKey) => (effort.id && NAME.test(effort.id) ? effort.id : effort.name);

/** The brain `value` (`hero`, or its old name `main`; an effort's id or its name) names among `efforts`; an unknown value stands for itself. */
export function brainRef(value: string, efforts: readonly EffortKey[]): BrainRef {
	if (isHeroMode(value)) return { key: HERO_BRAIN_KEY, name: HERO_BRAIN_KEY };
	const effort = efforts.find((e) => e.id && e.id === value) ?? efforts.find((e) => e.name === value);
	return effort ? { key: keyOf(effort), name: effort.name } : { key: value, name: value };
}

/** Whether a parked brain's folder may be an older katy's: keyed by an effort's name, or the hero mode's old `main` (neither `hero` nor an id). */
export const legacyBrainKey = (key: string) => key !== HERO_BRAIN_KEY && !UUID.test(key);

const effortsDir = (hero: Hero) => join(hero.local, "katy", "efforts");

/**
 * The entries of `katy/efforts/` that may be a parked brain's folder: by name, and a directory (a symlink only when it
 * leads to one). A stray file there (a brain archive put there by hand, or a link to one) is no effort's folder: reading
 * `<file>/BRAIN.md` would fail with ENOTDIR.
 */
function effortFolders(dir: string): string[] {
	const isFolder = (entry: Dirent) => {
		if (entry.isDirectory()) return true;
		if (!entry.isSymbolicLink()) return false;
		try {
			return statSync(join(dir, entry.name)).isDirectory();
		} catch {
			return false;
		}
	};
	return readdirSync(dir, { withFileTypes: true }).filter((entry) => NAME.test(entry.name) && isFolder(entry)).map((entry) => entry.name);
}

/** The folders under `katy/efforts/` that hold a BRAIN.md. */
export function parkedKeys(hero: Hero): string[] {
	const dir = effortsDir(hero);
	try {
		return effortFolders(dir).filter((name) => read(join(dir, name, "BRAIN.md")) !== null).sort();
	} catch (error) {
		if (missing(error)) return [];
		return unreadable(dir, error);
	}
}

/**
 * Moves each brain an older katy parked by an effort's name to that effort's id (`katy/efforts/<name>/` to
 * `katy/efforts/<id>/`), and the marker with it: only under a lock, on an effort switch or a state save (a read never
 * moves anything: `listBrains` resolves a name-keyed folder in memory). A name whose id already has a brain stays where
 * it is (never merged, never dropped: `katy:status` lists it as a `leftover`), as does a folder matching no effort. The
 * live BRAIN.md is its key's brain too (`liveBrainKey`, `fallback` when no switch was recorded): a name folder is never
 * moved onto it, or the next switch would park the live brain over it. The hero mode's brain moves from `main` first
 * (`migrateHeroBrain`).
 */
export function migrateBrains(hero: Hero, efforts: readonly EffortKey[], fallback?: string): { from: string; to: string }[] {
	const out: { from: string; to: string }[] = [];
	if (migrateHeroBrain(hero, fallback).moved) out.push({ from: OLD_HERO_MODE, to: HERO_BRAIN_KEY });
	const keys = parkedKeys(hero);
	const live = liveBrainKey(hero, efforts, fallback);
	for (const effort of efforts) {
		const key = keyOf(effort);
		// An effort an older katy let take a hero-mode name (`hero`, `main`): its name folder is the hero mode's, never moved to its id.
		if (isHeroMode(effort.name) || key === effort.name || !keys.includes(effort.name) || keys.includes(key) || key === live) continue;
		renameSync(join(effortsDir(hero), effort.name), join(effortsDir(hero), key));
		out.push({ from: effort.name, to: key });
	}
	const marked = currentBrainEffort(hero);
	if (marked) {
		const ref = brainRef(marked, efforts);
		if (ref.key !== marked) writeMarker(hero, ref);
	}
	return out;
}

/** What `migrateHeroBrain` did: the folder `moved` to `hero`, `dropped` (the hero's brain holds the same text), `kept` beside the hero's (its text differs), and whether the brain marker said `main`. */
export type HeroBrainMigration = { moved: boolean; dropped: boolean; kept: boolean; marker: boolean };

/**
 * The hero mode's brain moved from its old key (katy-rpc 1.26.22): the brain marker saying `main` says `hero`, and the
 * parked `katy/efforts/main/` moves to `katy/efforts/hero/`: only under a lock, on an effort switch or a state save
 * (`migrateBrains`), as the name-to-id move is; a read (`katy:status`, `katy:brain`) moves nothing: `listBrains`
 * resolves `main` to the hero in memory. Nothing is lost: when the hero already has a brain (a parked `hero` folder, or
 * the live BRAIN.md is the hero's: the marker's, else `fallback`), `main` is dropped only when it holds the same text,
 * else it stays (`kept`), listed as a `leftover` of the hero's. A `hero` folder with no BRAIN.md in it takes `main`'s
 * file. With no marker and no `fallback`, the live brain's owner is unknown: the folder stays until a switch or save that
 * knows it. A folder another process moved away mid-move is no error: nothing is left to move.
 */
export function migrateHeroBrain(hero: Hero, fallback?: string): HeroBrainMigration {
	const out: HeroBrainMigration = { moved: false, dropped: false, kept: false, marker: false };
	if (currentBrainEffort(hero) === OLD_HERO_MODE) {
		writeMarker(hero, { key: HERO_BRAIN_KEY, name: HERO_BRAIN_KEY });
		out.marker = true;
	}
	const old = read(effortBrainFile(hero, OLD_HERO_MODE));
	if (old === null) return out;
	const owner = currentBrainEffort(hero) ?? fallback;
	if (owner === undefined) return { ...out, kept: true };
	const liveIsHero = isHeroMode(owner);
	const there = read(effortBrainFile(hero, HERO_BRAIN_KEY)) ?? (liveIsHero ? read(brainFile(hero)) : null);
	const from = dirname(effortBrainFile(hero, OLD_HERO_MODE));
	if (there === null) {
		const to = dirname(effortBrainFile(hero, HERO_BRAIN_KEY));
		try {
			// A `hero` folder with no BRAIN.md (left by a failed write) can't be renamed onto: `main`'s file moves into it.
			if (existsSync(to)) {
				renameSync(effortBrainFile(hero, OLD_HERO_MODE), effortBrainFile(hero, HERO_BRAIN_KEY));
				rmSync(from, { recursive: true, force: true });
			} else renameSync(from, to);
		} catch (error) {
			if (missing(error)) return out;
			throw error;
		}
		out.moved = true;
	} else if (there === old) {
		rmSync(from, { recursive: true, force: true });
		out.dropped = true;
	} else out.kept = true;
	return out;
}

// The name-like brain keys a save looked up and left where they were (orphans, leftovers): until a day has passed, they
// are no reason for the next save to read the efforts again (a late effort doc is still found the day after).
const checkedFile = (hero: Hero) => join(hero.local, "katy", "brain-keys.json");
const CHECKED_MS = 24 * 60 * 60 * 1000;

/** The name-like brain keys a save already checked against the efforts in the last day. */
export function checkedBrainKeys(hero: Hero, now = Date.now()): Set<string> {
	try {
		const value = JSON.parse(read(checkedFile(hero)) ?? "") as { keys?: unknown; at?: unknown };
		const at = typeof value.at === "string" ? Date.parse(value.at) : NaN;
		if (!Array.isArray(value.keys) || Number.isNaN(at) || now - at > CHECKED_MS || at > now) return new Set();
		return new Set(value.keys.filter((key): key is string => typeof key === "string"));
	} catch {
		return new Set();
	}
}

/** Records the name-like brain keys a save checked and left; a new set starts the day's clock again. */
export function recordCheckedBrainKeys(hero: Hero, keys: Iterable<string>, now = Date.now()) {
	const sorted = [...new Set(keys)].sort();
	mkdirSync(dirname(checkedFile(hero)), { recursive: true });
	writeFileSync(checkedFile(hero), `${JSON.stringify({ keys: sorted, at: new Date(now).toISOString() }, null, 2)}\n`);
}

/**
 * The state's parked brains moved from an effort's name to its id (`katy/efforts/<name>/BRAIN.md` to `<id>`), as
 * `migrateBrains` moves this machine's, and the hero mode's from `main` to `hero`: the name's path is dropped when the id's holds the same text or none (then it
 * takes the name's); when they differ, both stay. `taken`, the keys this machine holds a brain under (its live BRAIN.md's,
 * `liveBrainKey`, and its parked folders'): a state with no path for such an id has not saved it yet (it was the live
 * one), so the name's path stays put rather than take the id's place.
 */
export function migrateBrainPaths(files: Map<string, string>, efforts: readonly EffortKey[], taken: Iterable<string> = []): Map<string, string> {
	const out = new Map(files);
	const has = new Set(taken);
	// The hero mode's, an older katy's `katy/efforts/main/`, the same way (both stay when they differ); an effort an older katy
	// let take a hero-mode name never claims the hero mode's path.
	for (const effort of [{ id: HERO_BRAIN_KEY, name: OLD_HERO_MODE }, ...efforts.filter((e) => !isHeroMode(e.name))]) {
		const key = keyOf(effort);
		if (key === effort.name) continue;
		const old = out.get(brainPath(effort.name));
		if (old === undefined) continue;
		const now = out.get(brainPath(key));
		if (now === undefined ? has.has(key) : now !== old) continue;
		out.set(brainPath(key), old);
		out.delete(brainPath(effort.name));
	}
	return out;
}

/**
 * One brain as `katy:status` lists it. `legacy`: an older katy parked it by its effort's name, and it is listed under the
 * effort's id (`key`) until the next switch or save moves it there. `leftover`: a folder under an effort's old name that
 * stayed because the effort's id has a brain of its own (a parked one, or the live BRAIN.md): kept under its own name,
 * its effort named, never merged.
 * `orphaned`: a folder matching no effort.
 */
export type BrainEntry = { key: string; effortId: string | null; effort: string | null; current: boolean; orphaned: boolean; leftover: boolean; legacy: boolean; path: string; changedAt: string; bytes: number };

/**
 * Every brain on this machine: the live BRAIN.md (`current`, its key from the marker, else `fallback`) first, then each
 * parked one by when it last changed, newest first. Read only: it moves and writes nothing (a switch or a save, under
 * their lock, does the moving), so a name-keyed folder is resolved here in memory: listed under its effort's id
 * (`legacy`), or by its own name as a `leftover` when the id has a brain too; the hero mode's old `main` folder the same,
 * under `hero` (moved there only by a switch or a save: `migrateHeroBrain`). A key matching no
 * effort (and not `hero`) is
 * `orphaned`: kept, named, never dropped. A folder a concurrent switch moves away mid-read is skipped, never an error.
 */
export function listBrains(hero: Hero, efforts: readonly EffortKey[], fallback: string = HERO_BRAIN_KEY): BrainEntry[] {
	const folders = parkedKeys(hero);
	const live = liveBrainKey(hero, efforts, fallback) ?? HERO_BRAIN_KEY;
	const entry = (folder: string, file: string, current: boolean): BrainEntry | null => {
		let stat;
		try {
			stat = statSync(file);
		} catch (error) {
			if (missing(error)) return null;
			return unreadable(file, error);
		}
		if (!stat.isFile()) return null;
		let key = folder;
		let legacy = false;
		let leftover = false;
		let effort = folder === HERO_BRAIN_KEY ? null : efforts.find((e) => keyOf(e) === folder) ?? null;
		// The hero mode's brain under its old key, `main`: listed as the hero's, or a leftover when the hero has its own.
		const oldHero = folder === OLD_HERO_MODE && !current;
		if (oldHero) {
			if (folders.includes(HERO_BRAIN_KEY) || live === HERO_BRAIN_KEY) leftover = true;
			else [key, legacy] = [HERO_BRAIN_KEY, true];
		} else if (folder !== HERO_BRAIN_KEY && !effort && !current) {
			// An older katy's folder, by an effort's name: listed under the id, or a leftover when the id has its own.
			effort = efforts.find((e) => e.name === folder && keyOf(e) !== e.name) ?? null;
			if (effort && (folders.includes(keyOf(effort)) || keyOf(effort) === live)) leftover = true;
			else if (effort) [key, legacy] = [keyOf(effort), true];
		}
		const orphaned = key !== HERO_BRAIN_KEY && !effort && !oldHero;
		return { key, effortId: effort && effort.id ? effort.id : null, effort: key === HERO_BRAIN_KEY || oldHero ? HERO_BRAIN_KEY : effort ? effort.name : null, current, orphaned, leftover, legacy, path: file, changedAt: stat.mtime.toISOString(), bytes: stat.size };
	};
	const liveEntry = entry(live, brainFile(hero), true);
	const parked = folders.map((folder) => entry(folder, effortBrainFile(hero, folder), false)).filter((one): one is BrainEntry => one !== null);
	parked.sort((a, b) => (a.changedAt < b.changedAt ? 1 : a.changedAt > b.changedAt ? -1 : a.key.localeCompare(b.key)));
	return [...(liveEntry ? [liveEntry] : []), ...parked];
}

/** A brain's `## Waiting on the pilot` section's body (a carried one's too), trimmed; null when it has none or it is empty. */
export function waitingOnPilot(text: string): string | null {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const start = lines.findIndex((line) => /^#{1,6}\s+Waiting on the pilot\b/i.test(line));
	if (start < 0) return null;
	const level = /^(#+)/.exec(lines[start]!)![1]!.length;
	const body: string[] = [];
	for (const line of lines.slice(start + 1)) {
		const heading = /^(#{1,6})\s/.exec(line);
		if (heading && heading[1]!.length <= level) break;
		body.push(line);
	}
	const out = body.join("\n").trim();
	return out ? out : null;
}

const brainLabel = (ref: BrainRef) => (ref.key === HERO_BRAIN_KEY ? "the hero" : `effort ${ref.name}`);

/** The line a carried waiting list opens with, naming the brain it was carried from. */
const carriedLine = (ref: BrainRef) => `Carried from ${brainLabel(ref)}'s brain: still open there until settled.`;

/**
 * A waiting list without the `carriedLine`s an earlier switch put on top, so a carried list names one brain, not a stack. Only
 * the labels `brainLabel` writes match (the hero's, an effort's); any other line, and the rest's indentation, is kept as written.
 * The three-switch test in live-state.test.ts fails if this and `carriedLine` drift apart.
 */
const withoutCarriedLines = (waiting: string) => waiting.replace(/^(?:Carried from (?:the hero|effort [^\n]+)'s brain: still open there until settled\.(?:\n+|$))+/, "");

/**
 * A fresh brain for `to`: katy's tree block on top when katy read its tree (`treeBlock`: the overview), then a dated line naming
 * it; when a brain was replaced, a line linking it (its effort's name and where it is parked) and its
 * `## Waiting on the pilot`, marked as carried from it (one such line: an earlier switch's is dropped, never stacked). A plain
 * string is both key and name.
 */
export function freshBrain(toRef: string | BrainRef, replaced: { ref: BrainRef; text: string } | null = null, at = new Date(), tree: EffortTree | null = null): string {
	const to = asRef(toRef);
	const parts = [`${at.toISOString().slice(0, 10)}: katy started this brain for ${brainLabel(to)}.`];
	if (replaced) {
		parts.push(`Replaced ${brainLabel(replaced.ref)}'s brain, parked at \`${brainPath(replaced.ref.key)}\` (\`.nosedive/local/${brainPath(replaced.ref.key)}\` here; \`katy:brain ${replaced.ref.key}\` reads it).`);
		const carried = waitingOnPilot(replaced.text);
		const waiting = carried ? withoutCarriedLines(carried) : null;
		if (waiting) parts.push(`## Waiting on the pilot\n\n${carriedLine(replaced.ref)}\n\n${waiting}`);
	}
	const started = `${parts.join("\n\n")}\n`;
	return tree ? `${treeBlock(tree).block}\n${started}` : started;
}

/**
 * Whether `text` is still just the fresh brain a switch from `replacedBy` to `brain` started (`freshBrain`, on the day its
 * started line names): with the link to `replacedBy`'s brain (`replacedText`, its waiting list carried) or with none,
 * below katy's tree block when katy read its tree.
 */
function isFreshBrain(whole: string, brain: BrainRef, replacedBy: BrainRef, replacedText: string | null): boolean {
	const line = /^(\d{4}-\d{2}-\d{2}): katy started this brain for /m.exec(whole);
	const day = line?.[1];
	if (!line || !day) return false;
	// Above the started line only katy's own tree block may sit, and the blank line after it.
	if (line.index > 0 && !isTreeBlock(whole.slice(0, line.index))) return false;
	const text = whole.slice(line.index);
	const at = new Date(`${day}T00:00:00.000Z`);
	if (Number.isNaN(at.getTime())) return false;
	return text === freshBrain(brain, null, at) || (replacedText !== null && text === freshBrain(brain, { ref: replacedBy, text: replacedText }, at));
}

// Its own file: katy:effort's marker (`katy/effort.json`, efforts.ts) says where the checkout is, in another shape (null
// for the hero mode), and is written last on a switch; this one says which brain BRAIN.md is (its key, and the effort's name).
const markerFile = (hero: Hero) => join(hero.local, "katy", "brain.json");

/** Which brain BRAIN.md is now: its key (an effort's id, `hero` for the hero mode; an older katy wrote the effort's name, or `main`), or null when no switch was ever recorded. */
export function currentBrainEffort(hero: Hero): string | null {
	try {
		const value = JSON.parse(read(markerFile(hero)) ?? "") as { effort?: unknown };
		return typeof value.effort === "string" ? value.effort : null;
	} catch {
		return null;
	}
}

/**
 * The live BRAIN.md's key: the marker's (an older katy's effort name resolved to its id), else `fallback`'s, else null.
 * That key has a brain already, though no folder holds it: a name folder never migrates onto it.
 */
export function liveBrainKey(hero: Hero, efforts: readonly EffortKey[], fallback?: string): string | null {
	const value = currentBrainEffort(hero) ?? fallback;
	return value === undefined ? null : brainRef(value, efforts).key;
}

function writeMarker(hero: Hero, ref: BrainRef) {
	mkdirSync(dirname(markerFile(hero)), { recursive: true });
	writeFileSync(markerFile(hero), `${JSON.stringify({ effort: ref.key, name: ref.name, at: new Date().toISOString() }, null, 2)}\n`);
}

// A plain string is both key and name; `main` or `hero` is the hero mode's.
const asRef = (value: string | BrainRef): BrainRef => (typeof value !== "string" ? value : isHeroMode(value) ? { key: HERO_BRAIN_KEY, name: HERO_BRAIN_KEY } : { key: value, name: value });

/**
 * Puts the incoming brain in place (katy-efforts calls this on a switch; `hero` is the hero mode), each side a key (an
 * effort's id, `hero`) and the name it goes by: the outgoing BRAIN.md is parked under its key (`katy/efforts/<key>/BRAIN.md`),
 * `save` runs (the state then holds it), and the incoming one's copy (this machine's, else the state's `incoming`) becomes
 * BRAIN.md, or a fresh one (`freshBrain`) linking the brain it replaced and carrying its waiting list. `link: false` is a
 * failed switch putting the brain back: it links nothing, and parks nothing new: a BRAIN.md that is still just the fresh
 * one the switch started (its link line and carried waiting list) is dropped rather than kept as `from`'s brain. A plain
 * string is both key and name. For an effort, `tree` reads its feat tree into katy's delimited block: a fresh brain opens
 * with its overview, a kept one has its block rewritten with the overview and "Since you were last here" under it, all
 * outside the block kept (`withTree`, which also migrates a brain from before the block); a tree that can't be read
 * leaves the brain as it was. The hero mode reads none.
 */
export async function switchBrain(hero: Hero, fromRef: string | BrainRef, toRef: string | BrainRef, options: { save?: () => Promise<unknown>; incoming?: (to: BrainRef) => Promise<string | null>; link?: boolean; tree?: () => Promise<EffortTree | null> } = {}): Promise<{ from: string; to: string; swapped: boolean; source: "local" | "state" | "new"; replaced?: string; tree?: "summary" | "since" | "unchanged" }> {
	const from = asRef(fromRef);
	const to = asRef(toRef);
	for (const key of [from.key, to.key]) if (!NAME.test(key)) throw new Error(`${JSON.stringify(key)} is not a brain key`);
	if (from.key === to.key) return { from: from.key, to: to.key, swapped: false, source: "local" };
	// The tree first (it reads only the main checkout, and `next` may take up to 20 s): BRAIN.md is read and parked only
	// after it, so a save the pilot makes while the tree is read is in what gets parked. The read no longer widens the
	// window, but it doesn't close it: between parking and writing the incoming brain, `save` still runs and, with no
	// brain kept on this machine, so does `incoming` (a git fetch), and a save the pilot makes then can be overwritten.
	const tree = to.key !== HERO_BRAIN_KEY && options.tree ? await options.tree().catch(() => null) : null;
	const current = read(brainFile(hero));
	const untouched = options.link === false && current !== null && isFreshBrain(current, from, to, read(effortBrainFile(hero, to.key)));
	if (current !== null && !untouched) {
		mkdirSync(dirname(effortBrainFile(hero, from.key)), { recursive: true });
		writeFileSync(effortBrainFile(hero, from.key), current);
	}
	await options.save?.();
	const kept = read(effortBrainFile(hero, to.key));
	const fromState = kept === null ? await options.incoming?.(to) ?? null : null;
	const replaced = kept === null && fromState === null && current !== null && options.link !== false;
	const prior = kept ?? fromState;
	const opened = prior !== null && tree ? withTree(prior, tree) : null;
	const text = prior === null ? freshBrain(to, replaced && current !== null ? { ref: from, text: current } : null, new Date(), tree) : opened ? opened.text : prior;
	mkdirSync(dirname(brainFile(hero)), { recursive: true });
	writeFileSync(brainFile(hero), text);
	if (kept !== null) rmSync(dirname(effortBrainFile(hero, to.key)), { recursive: true, force: true });
	writeMarker(hero, to);
	const how = !tree ? null : opened ? opened.how : "summary";
	return { from: from.key, to: to.key, swapped: true, source: kept !== null ? "local" : fromState !== null ? "state" : "new", ...(replaced ? { replaced: from.key } : {}), ...(how ? { tree: how } : {}) };
}
