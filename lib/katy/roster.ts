import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { KatyError } from "./channel.ts";
import { git, type Hero } from "./hero.ts";
import { parseWorktrees } from "./status.ts";

// Katy's subagent roster, ported from an earlier bridge cape: the local context defines a list of subagents in place of
// a max concurrent number, each with a random unique "first-last" name so katy and the pilot both know who is being
// talked about, kept in local context only: `katy: { subagents: [...] }` in the main checkout's
// `.nosedive/local/config.yaml`, its length the limit. Who works where is each worktree's own git config
// (`nosedive.agent`, `nosedive.feat`, `nosedive.dive`, `nosedive.agentSince`, set with `git config --worktree`), so
// katy derives it and nothing is posted anywhere. Work outside the hero (a cape clone, a dock, any git work tree) has
// no hero worktree config to hold it: katy records it in the main checkout's `.nosedive/local/katy/agents.json`
// instead.

/** How many names a missing roster gets. */
export const DEFAULT_ROSTER = 4;
/** A roster name: lowercase `first-last`. */
export const AGENT_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;
const FIRST = ["ada", "milo", "iris", "otto", "nell", "felix", "june", "hugo", "mira", "theo", "cora", "ezra", "lena", "jasper", "ruby", "silas", "vera", "arlo", "maud", "rhys", "tess", "nico", "elsa", "bram", "ines", "leon", "wren", "oscar", "pia", "joel", "nora", "kai", "lotte", "remy", "sage", "ivo", "dora", "emil", "zara", "finn"];
const LAST = ["voss", "hart", "quill", "marsh", "keane", "lund", "pryce", "rowe", "stroud", "vance", "wilde", "ashby", "brandt", "colt", "drake", "ellery", "frost", "garnet", "holm", "ivers", "juno", "kestrel", "lark", "moss", "north", "orrin", "penn", "reyes", "sloane", "thorne", "upton", "vale", "wynn", "yates", "zeller", "bishop", "calder", "dunmore", "fenn", "gray"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A random `first-last` name not in `taken`. */
export function randomName(taken: Iterable<string> = [], pick: (n: number) => number = randomInt): string {
	const used = new Set(taken);
	for (let i = 0; i < 200; i++) {
		const n = `${FIRST[pick(FIRST.length)]}-${LAST[pick(LAST.length)]}`;
		if (!used.has(n)) return n;
	}
	for (const f of FIRST) for (const l of LAST) if (!used.has(`${f}-${l}`)) return `${f}-${l}`;
	throw new KatyError("No roster name is left.", 409, "conflict");
}

/** `n` random unique names. */
export function randomNames(n: number, taken: Iterable<string> = []): string[] {
	const out: string[] = [];
	for (let i = 0; i < n; i++) out.push(randomName([...taken, ...out]));
	return out;
}

/** The hero's local config, where the roster lives: `.nosedive/local/config.yaml` in its main checkout. */
export const configFile = (hero: Pick<Hero, "local">) => join(hero.local, "config.yaml");

const read = (file: string) => {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
};

/** Splits a YAML flow collection's inside on its top-level commas (not those in quotes). */
function flowItems(inner: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let quote: string | null = null;
	let cur = "";
	for (const c of inner) {
		if (quote) {
			if (c === quote) quote = null;
			cur += c;
			continue;
		}
		if (c === "'" || c === '"') quote = c;
		if (c === "[" || c === "{") depth++;
		if (c === "]" || c === "}") depth--;
		if (c === "," && depth === 0) {
			out.push(cur.trim());
			cur = "";
		} else cur += c;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}
const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, "$2");
/**
 * A YAML value with its inline comment dropped: a `#` at the start or after whitespace, outside quotes, starts one (so
 * `a#b` and `"a #b"` are kept whole).
 */
export function uncomment(s: string): string {
	let quote: string | null = null;
	for (let i = 0; i < s.length; i++) {
		const c = s[i]!;
		if (quote) {
			if (c === quote) quote = null;
		} else if (c === "'" || c === '"') quote = c;
		else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]!))) return s.slice(0, i).trimEnd();
	}
	return s.trimEnd();
}
const listOf = (flow: string) => {
	const m = uncomment(flow).trim().match(/^\[(.*)\]$/);
	return m ? flowItems(m[1]!).map(unquote).filter(Boolean) : null;
};
/** A blank or whole-line comment line, which a block list may hold between its items. */
const filler = (line: string) => !line.trim() || /^\s*#/.test(line);
/** A mapping entry's line: its indent, key and value (the value's inline comment dropped). */
const entryLine = (line: string) => {
	const m = line.match(/^(\s+)([\w-]+):\s*(.*)$/);
	return m ? { indent: m[1]!, key: m[2]!, value: uncomment(m[3]!).trim() } : null;
};

/** The key katy's roster lives under in the pilot's local config: `katy: { subagents: [...] }`. */
export const ROSTER_KEY = "katy";
/** Where a roster used to live (`orchestrator: { subagents: [...] }`), deprecated: read once to move it under `katy:`, never written. */
export const OLD_ROSTER_KEY = "orchestrator";

/** Where a top-level mapping sits in a config's lines: a flow line, or a block of indented lines after its key. */
function mappingBlock(lines: string[], key: string): { at: number; end: number; flow: Map<string, string> | null } | null {
	const head = new RegExp(`^${key}:`);
	const at = lines.findIndex((l) => head.test(l));
	if (at < 0) return null;
	const rest = uncomment(lines[at]!.replace(head, "")).trim();
	if (rest.startsWith("{")) {
		const inner = rest.replace(/^\{/, "").replace(/\}$/, "");
		const flow = new Map<string, string>();
		for (const item of flowItems(inner)) {
			const i = item.indexOf(":");
			if (i > 0) flow.set(item.slice(0, i).trim(), item.slice(i + 1).trim());
		}
		return { at, end: at + 1, flow };
	}
	let end = at + 1;
	while (end < lines.length && (/^\s+\S/.test(lines[end]!) || !lines[end]!.trim())) end++;
	while (end > at + 1 && !lines[end - 1]!.trim()) end--;
	return { at, end, flow: null };
}

/** A block list's items from line `from` on: `- item` lines, blank and comment lines between them skipped. */
function blockItems(lines: string[], from: number, end: number): { items: string[]; last: number } {
	const items: string[] = [];
	let last = from - 1;
	for (let j = from; j < end; j++) {
		if (filler(lines[j]!)) continue;
		const item = lines[j]!.match(/^\s+-(?:\s+(.*))?$/);
		if (!item) break;
		items.push(unquote(uncomment(item[1] ?? "")));
		last = j;
	}
	return { items, last };
}

/**
 * The value of `entry` in the `key` mapping, its inline comment dropped: a scalar or flow list as written, a block
 * list as its items (unquoted); else undefined.
 */
function entryOf(text: string | null, key: string, entry: string): string | string[] | undefined {
	const lines = (text ?? "").split("\n");
	const b = mappingBlock(lines, key);
	if (!b) return undefined;
	if (b.flow) {
		const v = b.flow.get(entry);
		return v === undefined ? undefined : uncomment(v);
	}
	for (let i = b.at + 1; i < b.end; i++) {
		const m = entryLine(lines[i]!);
		if (!m || m.key !== entry) continue;
		return m.value || blockItems(lines, i + 1, b.end).items;
	}
	return undefined;
}

/**
 * The roster a config text names: the `subagents` list under `key` (`katy`, or `orchestrator` for the deprecated
 * place), else null. `concurrent-subagents` is no longer read.
 */
export function parseRoster(text: string | null, key: string = ROSTER_KEY): string[] | null {
	const s = entryOf(text, key, "subagents");
	if (s === undefined) return null;
	return Array.isArray(s) ? s.filter(Boolean) : (listOf(s) ?? []);
}

/**
 * Whether the roster's length is a hard limit (the default: katy's agent-start hook refuses a subagent when every name is
 * busy) or a soft one (`katy: { subagents-limit: soft }`: the subagent runs unnamed, with a warning).
 */
export function rosterLimit(text: string | null, key: string = ROSTER_KEY): "hard" | "soft" {
	const v = entryOf(text, key, "subagents-limit");
	return typeof v === "string" && unquote(v) === "soft" ? "soft" : "hard";
}

/** A config text with `entry: value` set under the top-level `key` mapping (made when missing), the rest of the file kept. */
function withEntry(text: string | null, key: string, entry: string, value: string): string {
	const line = `${entry}: ${value}`;
	const src = text ?? "";
	const lines = src.split("\n");
	const b = mappingBlock(lines, key);
	if (!b) return `${src}${src && !src.endsWith("\n") ? "\n" : ""}${key}:\n  ${line}\n`;
	if (b.flow) {
		b.flow.delete(entry);
		const keep = [...b.flow].map(([k, v]) => `  ${k}: ${v}`);
		lines.splice(b.at, 1, `${key}:`, ...keep, `  ${line}`);
		return lines.join("\n");
	}
	const body = lines.slice(b.at + 1, b.end);
	const indent = body.find((l) => l.trim())?.match(/^(\s+)/)?.[1] ?? "  ";
	const kept: string[] = [];
	let placed = false;
	for (let i = 0; i < body.length; i++) {
		const m = entryLine(body[i]!);
		if (m && m.indent === indent && m.key === entry) {
			if (!placed) kept.push(`${indent}${line}`);
			placed = true;
			// A block list's items go with it, comment lines among them too.
			if (!m.value) i = blockItems(body, i + 1, body.length).last;
			continue;
		}
		kept.push(body[i]!);
	}
	if (!placed) kept.unshift(`${indent}${line}`);
	lines.splice(b.at + 1, body.length, ...kept);
	return lines.join("\n");
}

/**
 * A config text with the roster set to `names`, the rest of the file kept: the `subagents` entry is written (or replaced)
 * as one flow list under `katy`. Anything under `orchestrator` is left as it is.
 */
export function withRoster(text: string | null, names: string[]): string {
	const item = (n: string) => (/^[\w.-]+$/.test(n) ? n : `'${n.replace(/'/g, "''")}'`);
	return withEntry(text, ROSTER_KEY, "subagents", `[${names.map(item).join(", ")}]`);
}

/**
 * A config text to write with the roster in it, checked: one that wouldn't read back as `names` is refused (katy
 * changed nothing), so a write never loses the roster or has it migrated again on the next read.
 */
function checked(text: string, names: string[], file: string): string {
	const back = parseRoster(text);
	if (!back || back.length !== names.length || back.some((n, i) => n !== names[i])) throw new KatyError(`Katy couldn't write the roster (${names.join(", ")}) into ${file} so it reads back the same; fix its katy: entry by hand. Katy changed nothing.`, 409, "bad-config");
	return text;
}

/** Writes the local config whole, through a temp file renamed into place, so a reader never sees half of it. */
function writeConfig(file: string, text: string): void {
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	let mode: number | undefined;
	try {
		mode = statSync(file).mode & 0o777;
	} catch { /* a new file */ }
	writeFileSync(temp, text, mode === undefined ? undefined : { mode });
	renameSync(temp, file);
}

/** Writes a roster into the hero's local config, the rest kept. */
export function writeRoster(hero: Pick<Hero, "local">, names: string[]): void {
	const file = configFile(hero);
	writeConfig(file, checked(withRoster(read(file), names), names, file));
}

/**
 * The roster, made when missing. `katy.subagents` when it has names; else a deprecated `orchestrator.subagents` list is
 * moved under `katy:` with the same names (and `subagents-limit: soft` with it), the old key left as it is and never
 * read again (`migrated` lists the names); else DEFAULT_ROSTER random unique names are written in (`generated` lists
 * them). `concurrent-subagents` is ignored.
 */
export function ensureRoster(hero: Pick<Hero, "local">): { names: string[]; generated: string[]; migrated: string[] } {
	const file = configFile(hero);
	const text = read(file);
	const names = parseRoster(text);
	if (names && names.length) return { names, generated: [], migrated: [] };
	const old = parseRoster(text, OLD_ROSTER_KEY);
	if (old && old.length) {
		// The limit first, so the roster (written at the top of katy:) comes before it.
		const soft = rosterLimit(text, OLD_ROSTER_KEY) === "soft" && entryOf(text, ROSTER_KEY, "subagents-limit") === undefined;
		const next = withRoster(soft ? withEntry(text, ROSTER_KEY, "subagents-limit", "soft") : text, old);
		writeConfig(file, checked(next, old, file));
		return { names: old, generated: [], migrated: old };
	}
	const made = randomNames(DEFAULT_ROSTER);
	writeRoster(hero, made);
	return { names: made, generated: made, migrated: [] };
}

/** Adds a name to the roster (`name`, else a new random one); returns it. A name already on it is refused. */
export function hire(hero: Pick<Hero, "local">, name?: string): string {
	const { names } = ensureRoster(hero);
	if (name && !AGENT_NAME.test(name)) throw new KatyError(`An agent is a first-last name, not ${JSON.stringify(name)}.`, 400, "invalid");
	if (name && names.includes(name)) throw new KatyError(`${name} is already on the roster.`, 409, "conflict");
	const hired = name || randomName(names);
	writeRoster(hero, [...names, hired]);
	return hired;
}

/** Takes a name off the roster: refused while it is busy, or if it is the last one. */
export function fire(hero: Hero, name: string): void {
	const { names } = ensureRoster(hero);
	if (!names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}).`, 404, "missing");
	const busy = assignments(hero).find((a) => a.agent === name);
	if (busy) throw new KatyError(`${name} is busy in ${busy.path} until its work ends (katy:agent ${name} --done).`, 409, "busy");
	const held = started(hero).find((r) => r.agent === name);
	if (held) throw new KatyError(`${name} is busy (${held.description}) until its subagent stops (katy:agent ${name} --done).`, 409, "busy");
	if (names.length === 1) throw new KatyError("The roster keeps at least one subagent.", 409, "last");
	writeRoster(hero, names.filter((n) => n !== name));
}

/** Whether the repo reads per-worktree config (`extensions.worktreeConfig`); katy never sets it. */
export function worktreeConfigOn(dir: string): boolean {
	return git(dir, "config", "--bool", "--get", "extensions.worktreeConfig").out === "true";
}

export type WorktreeAgent = { agent: string | null; feat: string | null; dive: string | null; since: string | null };

/** A worktree's own `nosedive.agent`, `nosedive.feat`, `nosedive.dive` and `nosedive.agentSince` (ISO); null when unset. */
export function worktreeAgent(dir: string): WorktreeAgent {
	const get = (key: string) => {
		const r = git(dir, "config", "--worktree", "--get", key);
		return r.ok ? r.out || null : null;
	};
	const agent = get("nosedive.agent");
	return { agent, feat: get("nosedive.feat"), dive: get("nosedive.dive"), since: agent ? get("nosedive.agentSince") : null };
}

/**
 * Where a subagent works: a hero worktree, or (`external`) a git work tree outside the hero, with its repo (origin URL,
 * null for a hero worktree or a repo with no origin). `pr` is the pull request its work goes to, when katy named one.
 */
export type Assignment = { path: string; branch: string | null; repo: string | null; pr: string | null; external: boolean } & WorktreeAgent;

/** An agent working outside the hero, as `agents.json` keeps it. */
type ExternalRecord = { path: string; agent: string; repo: string | null; branch: string | null; pr: string | null; feat: string | null; dive: string | null; since: string };

/** Where katy keeps who works outside the hero: the main checkout's `.nosedive/local/katy/agents.json`. */
export const externalFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "agents.json");

/**
 * The records in `agents.json` (none when it is missing). A file that doesn't parse lists none, and `strict` refuses it
 * (`bad-agents-file`), so a write never replaces records katy couldn't read.
 */
function readExternal(hero: Pick<Hero, "local">, strict = false): ExternalRecord[] {
	const text = read(externalFile(hero));
	if (!text) return [];
	let list: unknown;
	try {
		list = (JSON.parse(text) as { worktrees?: unknown }).worktrees;
	} catch {
		list = null;
	}
	if (!Array.isArray(list)) {
		if (strict) throw new KatyError(`${externalFile(hero)} isn't katy's agents file ({"worktrees":[...]}): fix or remove it first; katy changed nothing.`, 409, "bad-agents-file");
		return [];
	}
	return list.filter((each): each is ExternalRecord => Boolean(each) && typeof each.path === "string" && typeof each.agent === "string");
}

/** Writes `agents.json` whole, through a temp file renamed into place, so a reader never sees half of it. */
function writeExternal(hero: Pick<Hero, "local">, list: ExternalRecord[]): void {
	const file = externalFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ worktrees: list }, null, "\t")}\n`);
	renameSync(temp, file);
}

/** A work tree's branch now (null when detached or gone). */
const branchOf = (dir: string) => {
	const r = existsSync(dir) ? git(dir, "symbolic-ref", "-q", "--short", "HEAD") : { ok: false, out: "" };
	return r.ok && r.out ? r.out : null;
};

/** A work tree's origin URL now (null with no origin or gone). */
const originOf = (dir: string) => {
	const r = existsSync(dir) ? git(dir, "remote", "get-url", "origin") : { ok: false, out: "" };
	return r.ok && r.out ? r.out : null;
};

/** An outside record as an assignment: its branch and repo read now, the recorded ones when it can't be read. */
const fromExternal = (r: ExternalRecord): Assignment => ({ path: r.path, branch: branchOf(r.path) ?? r.branch, repo: originOf(r.path) ?? r.repo, pr: r.pr, external: true, agent: r.agent, feat: r.feat, dive: r.dive, since: r.since });

/** Every worktree of the hero but its main checkout, with its assignment, then the work trees outside the hero an agent works in. */
export function assignments(hero: Pick<Hero, "dir" | "local">): Assignment[] {
	const on = worktreeConfigOn(hero.dir);
	const list = git(hero.dir, "worktree", "list", "--porcelain");
	const own = (list.ok ? parseWorktrees(list.out) : [])
		.filter((w) => resolve(w.path) !== resolve(hero.dir))
		.map((w) => {
			const here = on && existsSync(w.path);
			const pr = here ? git(w.path, "config", "--worktree", "--get", "nosedive.pr") : { ok: false, out: "" };
			return { path: w.path, branch: w.branch, repo: null, pr: pr.ok && pr.out ? pr.out : null, external: false, ...(here ? worktreeAgent(w.path) : { agent: null, feat: null, dive: null, since: null }) };
		});
	return [...own, ...readExternal(hero).map(fromExternal)];
}

/** At most this many changed files' mtimes are read for a worktree's last activity. */
export const ACTIVITY_FILES = 200;

/**
 * A worktree's last activity, ISO: the latest of its HEAD commit's time, the newest mtime among the files `git status`
 * lists as changed or untracked (at most ACTIVITY_FILES of them), and `since` (when its agent was assigned). Null when
 * none is known.
 */
export function lastActivity(dir: string, since: string | null = null): string | null {
	const times: number[] = [];
	const head = git(dir, "log", "-1", "--format=%ct");
	if (head.ok && head.out) times.push(Number(head.out) * 1000);
	// Raw, not trimmed: a porcelain line starts with its status columns, a space among them.
	const st = spawnSync("git", ["-C", dir, "status", "--porcelain=v1", "-z", "--untracked-files=all"], { encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
	if (st.status === 0) {
		const parts = st.stdout.split("\0");
		const paths: string[] = [];
		for (let i = 0; i < parts.length && paths.length < ACTIVITY_FILES; i++) {
			const entry = parts[i]!;
			if (entry.length < 4) continue;
			paths.push(entry.slice(3));
			// A rename or copy is followed by its old path: skip it.
			if (entry[0] === "R" || entry[0] === "C") i++;
		}
		for (const path of paths) {
			try {
				times.push(statSync(join(dir, path)).mtimeMs);
			} catch {
				// Deleted: its deletion has no time of its own.
			}
		}
	}
	if (since && !Number.isNaN(Date.parse(since))) times.push(Date.parse(since));
	const ok = times.filter((t) => Number.isFinite(t) && t > 0);
	return ok.length ? new Date(Math.max(...ok)).toISOString() : null;
}

/**
 * `started`: the subagent katy's hooks hold the name for (its description, type, `agentId` and start), else null.
 * `unplaced`: busy over UNPLACED_AFTER with no worktree, so katy should have it run `katy:agent <name> --worktree`.
 */
export type RosterEntry = { name: string; busy: boolean; worktree: Assignment | null; activeAt: string | null; started: { description: string; type: string; agentId: string | null; since: string } | null; unplaced: boolean };

/**
 * The roster with who is busy where, busy names first, the most recently active at the top, then idle ones by name.
 */
export function rosterView(hero: Hero, now = Date.now()): { roster: RosterEntry[]; generated: string[]; migrated: string[]; config: string; worktreeConfig: boolean; limit: "hard" | "soft" } {
	const { names, generated, migrated } = ensureRoster(hero);
	const list = assignments(hero);
	const held = started(hero, now);
	const roster = names.map((name) => {
		const w = list.find((a) => a.agent === name) ?? null;
		const r = held.find((each) => each.agent === name) ?? null;
		const start = r ? { description: r.description, type: r.type, agentId: r.agentId, since: r.since } : null;
		const activeAt = w && existsSync(w.path) ? lastActivity(w.path, w.since) : r?.since ?? null;
		return { name, busy: Boolean(w || r), worktree: w, activeAt, started: start, unplaced: Boolean(r && !w && now - (Date.parse(r.since) || now) > UNPLACED_AFTER) };
	});
	const at = (r: RosterEntry) => (r.activeAt ? Date.parse(r.activeAt) || 0 : 0);
	roster.sort((a, b) => (a.busy !== b.busy ? (a.busy ? -1 : 1) : a.busy && at(a) !== at(b) ? at(b) - at(a) : a.name.localeCompare(b.name)));
	return { roster, generated, migrated, config: configFile(hero), worktreeConfig: worktreeConfigOn(hero.dir), limit: rosterLimit(read(configFile(hero))) };
}

/** A pull request's URL, as `--pr` takes it. */
const PR_URL = /^https?:\/\/\S+$/;

/**
 * Gives a roster name a worktree (and its feat, dive and pull request). The name must be on the roster and idle
 * elsewhere, the work tree free of any other agent. A hero worktree (not its main checkout, which is katy's) records it
 * in its own git config: `git config --worktree nosedive.agent` (and `nosedive.feat`, `nosedive.dive`, `nosedive.pr`),
 * which needs `extensions.worktreeConfig`; katy never sets repo-level config. Any other git work tree (a cape clone, a
 * dock) is recorded in `agents.json`, with its repo (origin URL) and branch.
 */
export function assign(hero: Hero, name: string, worktree: string, ids: { feat?: string | null; dive?: string | null; pr?: string | null } = {}): Assignment {
	const { names } = ensureRoster(hero);
	if (!names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}): pick one of those, or have the pilot hire one.`, 404, "missing");
	for (const flag of ["feat", "dive"] as const) if (ids[flag] && !UUID.test(ids[flag]!)) throw new KatyError(`--${flag} takes a ${flag} doc's id, not ${ids[flag]}.`, 400, "invalid");
	if (ids.pr && !PR_URL.test(ids.pr)) throw new KatyError(`--pr takes a pull request's URL, not ${ids.pr}.`, 400, "invalid");
	const asked = resolve(worktree);
	if (!existsSync(asked)) throw new KatyError(`${worktree} is missing.`, 404, "missing");
	const top = git(asked, "rev-parse", "--show-toplevel");
	if (!top.ok || !top.out) throw new KatyError(`${worktree} isn't a git work tree.`, 400, "not-a-worktree");
	const path = resolve(top.out);
	if (path === resolve(hero.dir)) throw new KatyError(`${worktree} is the hero's main checkout, which is katy's.`, 400, "not-a-worktree");
	const list = assignments(hero);
	const w = list.find((a) => !a.external && resolve(a.path) === path);
	const other = list.find((a) => a.external && resolve(a.path) === path);
	const elsewhere = list.find((a) => a.agent === name && resolve(a.path) !== path);
	if (elsewhere) throw new KatyError(`${name} already works in ${elsewhere.path}; release it there first (katy:agent ${name} --done).`, 409, "busy");
	const holder = w?.agent ?? other?.agent ?? null;
	if (holder && holder !== name) throw new KatyError(`${holder} already works in ${path}: one subagent per worktree.`, 409, "taken");
	if (!w) {
		// Outside the hero: kept in agents.json, its repo and branch read now.
		const since = other?.since ?? new Date().toISOString();
		const record: ExternalRecord = { path, agent: name, repo: originOf(path), branch: branchOf(path), pr: ids.pr || other?.pr || null, feat: ids.feat || other?.feat || null, dive: ids.dive || other?.dive || null, since };
		writeExternal(hero, [...readExternal(hero, true).filter((r) => resolve(r.path) !== path), record]);
		return fromExternal(record);
	}
	if (!worktreeConfigOn(hero.dir)) throw new KatyError(`${hero.dir} doesn't have extensions.worktreeConfig on; the pilot turns it on (git -C ${hero.dir} config extensions.worktreeConfig true): katy never sets repo config.`, 409, "no-worktree-config");
	const set = (key: string, value: string) => {
		const r = git(w.path, "config", "--worktree", key, value);
		if (!r.ok) throw new KatyError(`git config --worktree ${key} failed in ${w.path}.`, 500, "git");
	};
	// When the name came to this worktree: a re-assignment of the same name keeps it.
	if (w.agent !== name) set("nosedive.agentSince", new Date().toISOString());
	set("nosedive.agent", name);
	if (ids.feat) set("nosedive.feat", ids.feat);
	if (ids.dive) set("nosedive.dive", ids.dive);
	if (ids.pr) set("nosedive.pr", ids.pr);
	return assignments(hero).find((a) => !a.external && resolve(a.path) === path) ?? w;
}

/**
 * Releases a roster name: unsets `nosedive.agent` and `nosedive.agentSince` in the hero worktree it works in (its feat,
 * dive and pull request stay, for the next one), or drops its record of a work tree outside the hero, and drops the
 * hold katy's agent hooks have on it (remembered, so a resumed subagent gets the name back). An idle name is a no-op
 * (null); a name neither on the roster nor busy fails.
 */
export function release(hero: Hero, name: string): Assignment | null {
	const { names } = ensureRoster(hero);
	const w = assignments(hero).find((a) => a.agent === name) ?? null;
	const held = unhold(hero, (r) => r.agent === name);
	if (!w && !held && !names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}).`, 404, "missing");
	if (w?.external) writeExternal(hero, readExternal(hero, true).filter((r) => resolve(r.path) !== resolve(w.path)));
	else if (w) {
		git(w.path, "config", "--worktree", "--unset", "nosedive.agent");
		git(w.path, "config", "--worktree", "--unset", "nosedive.agentSince");
	}
	return w;
}

// ---- names katy's agent hooks hold (goal katy-agent-hooks: mechanical, not left to the model)
//
// Claude Code's PreToolUse on the Agent tool reserves a name for the subagent katy's session starts, SubagentStart binds
// it to the subagent's `agent_id`, and SubagentStop releases it. A name so held is busy even before the subagent has a
// worktree (`katy:agent <name> --worktree` gives it one). Kept in the main checkout's `.nosedive/local/katy/started.json`.

/**
 * A name held for a subagent katy's session started: its Agent call (`tool`), and once it runs, its `agentId` and its
 * own transcript (`transcript`, where Claude Code keeps it), whose writes say it is still alive.
 */
export type StartedRecord = { agent: string; session: string; tool: string | null; agentId: string | null; description: string; type: string; since: string; transcript?: string | null };
/** A subagent a name was released from, so a resumed subagent gets the same name back. */
type PastRecord = { agentId: string; agent: string; description: string; type: string; at: string };
/**
 * An Agent call a subagent made in katy's session: its subagent starts with katy's session id too, so SubagentStart
 * takes this, in call order, rather than one of katy's holds.
 */
export type NestedCall = { tool: string | null; type: string; since: string };
export type StartedFile = { started: StartedRecord[]; past: PastRecord[]; nested: NestedCall[] };

/** A reservation no subagent took within this long (its Agent call was denied or failed) is dropped. */
export const UNBOUND_TTL = 10 * 60_000;
/** A nested call whose subagent never started within this long is dropped. */
const NESTED_TTL = 2 * 60_000;
/**
 * A bound hold whose subagent's transcript hasn't been written for this long is dropped: its SubagentStop never came
 * (the session was killed, or ended mid-run).
 */
export const IDLE_TTL = 60 * 60_000;
/** A name busy this long with no worktree is flagged (`unplaced`). */
export const UNPLACED_AFTER = 5 * 60_000;
/** How many released subagents are remembered for a resume. */
const PAST_KEPT = 50;

export const startedFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "started.json");

function readStartedFile(hero: Pick<Hero, "local">): StartedFile {
	const text = read(startedFile(hero));
	try {
		const value = text ? JSON.parse(text) as Partial<StartedFile> : {};
		const started = Array.isArray(value.started) ? value.started.filter((r): r is StartedRecord => Boolean(r) && typeof r.agent === "string" && typeof r.since === "string") : [];
		const past = Array.isArray(value.past) ? value.past.filter((r): r is PastRecord => Boolean(r) && typeof r.agent === "string" && typeof r.agentId === "string") : [];
		const nested = Array.isArray(value.nested) ? value.nested.filter((r): r is NestedCall => Boolean(r) && typeof r.since === "string") : [];
		return { started, past, nested };
	} catch {
		return { started: [], past: [], nested: [] };
	}
}

function writeStartedFile(hero: Pick<Hero, "local">, value: StartedFile): void {
	const file = startedFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ started: value.started, past: value.past.slice(-PAST_KEPT), nested: value.nested }, null, "\t")}\n`);
	renameSync(temp, file);
}

/** When a file was last written, else null. */
const mtime = (file: string) => {
	try {
		return statSync(file).mtimeMs;
	} catch {
		return null;
	}
};

/**
 * The live holds: an unbound one older than UNBOUND_TTL is gone, and a bound one whose subagent's transcript hasn't been
 * written for IDLE_TTL (its stop never came).
 */
const live = (list: StartedRecord[], now: number) => list.filter((r) => {
	if (!r.agentId) return now - (Date.parse(r.since) || 0) < UNBOUND_TTL;
	const at = r.transcript ? mtime(r.transcript) : null;
	return Math.max(at ?? 0, Date.parse(r.since) || 0) > now - IDLE_TTL;
});

/** The names katy's hooks hold now. */
export function started(hero: Pick<Hero, "local">, now = Date.now()): StartedRecord[] {
	return live(readStartedFile(hero).started, now);
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Whether a pid is a running process. */
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
};

/** A lock older than this is stale whoever holds it: the work under it takes milliseconds. */
const LOCK_STALE_MS = 3_000;

/**
 * Runs `work` on started.json under its lock, so parallel Agent calls, each its own hook process, never take the same
 * name. The lock is a directory made atomically, holding its owner (`pid token`). One whose owner died, or older than
 * LOCK_STALE_MS, is stale: a waiter renames it aside (only one rename wins) and tries again. Released only by its owner.
 */
export function withStarted<T>(hero: Pick<Hero, "local">, work: (value: StartedFile, now: number) => { value?: StartedFile; result: T }): T {
	const lock = `${startedFile(hero)}.lock`;
	const token = `${process.pid} ${randomInt(2 ** 40)}`;
	mkdirSync(dirname(lock), { recursive: true });
	const deadline = Date.now() + 8_000;
	for (let attempt = 0; ; attempt++) {
		try {
			mkdirSync(lock);
			writeFileSync(join(lock, "owner"), token);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			const owner = read(join(lock, "owner"));
			const pid = Number(owner?.split(" ")[0]);
			const age = Date.now() - (mtime(lock) ?? Date.now());
			// No owner yet is a lock being made: stale only by age.
			if ((owner && Number.isInteger(pid) && pid > 0 && !alive(pid)) || age > LOCK_STALE_MS) {
				const aside = `${lock}.stale.${process.pid}.${attempt}`;
				try {
					renameSync(lock, aside);
					rmSync(aside, { recursive: true, force: true });
				} catch { /* another waiter took it aside first */ }
			} else if (Date.now() > deadline) throw new KatyError("Katy's roster is locked by another process; try again.", 503, "busy");
			else sleep(Math.min(50, 5 + attempt * 5));
		}
	}
	try {
		const now = Date.now();
		const current = readStartedFile(hero);
		const { value, result } = work({ started: live(current.started, now), past: current.past, nested: current.nested.filter((n) => now - (Date.parse(n.since) || 0) < NESTED_TTL) }, now);
		if (value) writeStartedFile(hero, value);
		return result;
	} finally {
		// Only our own lock: one taken aside as stale and made again is another's.
		if (read(join(lock, "owner")) === token) rmSync(lock, { recursive: true, force: true });
	}
}

/** Every name busy now: in a worktree (`katy:agent`) or held by katy's hooks. */
export function busyNames(hero: Hero): Set<string> {
	return new Set([...assignments(hero).flatMap((a) => (a.agent ? [a.agent] : [])), ...started(hero).map((r) => r.agent)]);
}

/** The name katy's hooks bound to a subagent (`agent_id`), else null. */
export function nameOfAgent(hero: Pick<Hero, "local">, agentId: string): string | null {
	return started(hero).find((r) => r.agentId === agentId)?.agent ?? null;
}

/** Drops the first hold `match` finds, remembering its subagent for a resume; returns it, or null when none matched. */
export function unhold(hero: Pick<Hero, "local">, match: (r: StartedRecord) => boolean): StartedRecord | null {
	return withStarted(hero, (value, now) => {
		const found = value.started.find(match);
		if (!found) return { result: null };
		const past = found.agentId ? [...value.past.filter((p) => p.agentId !== found.agentId), { agentId: found.agentId, agent: found.agent, description: found.description, type: found.type, at: new Date(now).toISOString() }] : value.past;
		return { value: { ...value, started: value.started.filter((r) => r !== found), past }, result: found };
	});
}

/** The names katy's hooks hold for over UNPLACED_AFTER with no worktree yet (read only: no roster is made). */
export function unplaced(hero: Pick<Hero, "dir" | "local">, now = Date.now()): { name: string; description: string; since: string }[] {
	const placed = new Set(assignments(hero).flatMap((a) => (a.agent ? [a.agent] : [])));
	return started(hero, now).filter((r) => !placed.has(r.agent) && now - (Date.parse(r.since) || now) > UNPLACED_AFTER).map((r) => ({ name: r.agent, description: r.description, since: r.since }));
}
