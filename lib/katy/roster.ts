import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

/**
 * Splits a YAML flow collection's inside on its top-level commas (not those in quotes); null when a bracket or quote in
 * it doesn't close.
 */
function flowItems(inner: string): string[] | null {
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
		if (depth < 0) return null;
		if (c === "," && depth === 0) {
			out.push(cur.trim());
			cur = "";
		} else cur += c;
	}
	if (quote || depth) return null;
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
/** A blank or whole-line comment line, which a block mapping or list may hold between its entries or items. */
const filler = (line: string) => !line.trim() || /^\s*#/.test(line);

/** The key katy's roster lives under in the pilot's local config: `katy: { subagents: [...] }`. */
export const ROSTER_KEY = "katy";
/** Where a roster used to live (`orchestrator: { subagents: [...] }`), deprecated: read once to move it under `katy:`, never written. */
export const OLD_ROSTER_KEY = "orchestrator";

// Katy reads and edits the local config line by line, not with a YAML library, so it fails closed: whatever it can't be
// sure it reads (and rewrites) exactly is refused, `bad-config`, the file left as it is for the pilot to fix by hand.

/** A config katy can't be sure it reads or edits right: refused, the file untouched. */
const badConfig = (where: string, why: string) => new KatyError(`Katy can't be sure how to read ${where}: ${why}. Fix it by hand (the roster is katy: then an indented subagents: [first-last, ...]); katy changed nothing.`, 409, "bad-config");
/** A config katy can't get at (a dangling symlink, a read or lock it isn't allowed): refused, the file untouched, no format hint. */
const unusableConfig = (where: string, why: string) => new KatyError(`Katy can't use ${where}: ${why}. Fix it by hand; katy changed nothing.`, 409, "bad-config");

/** A UTF-8 byte order mark: read past at a config's start, and written back when it was there. */
const BOM = "\uFEFF";

/**
 * A config text's lines (past a leading byte order mark, `bom`), and their line ending (CRLF when its lines end so,
 * else LF); one mixing both is refused.
 */
function linesOf(text: string, where: string): { lines: string[]; eol: string; bom: string } {
	const bom = text.startsWith(BOM) ? BOM : "";
	const body = text.slice(bom.length);
	const crlf = body.split("\r\n").length - 1;
	const lf = body.split("\n").length - 1;
	if (crlf && crlf !== lf) throw badConfig(where, "its lines end in both CRLF and LF");
	return { lines: body.split(/\r?\n/), eol: crlf ? "\r\n" : "\n", bom };
}

/** The roster's keys, current and deprecated. */
const KEYS = () => [ROSTER_KEY, OLD_ROSTER_KEY];

/**
 * Refuses a line that looks like a roster key but isn't one katy reads as it: quoted (`"katy":`), a space before its
 * colon (`katy :`), or more after the colon (`katy:x`). Katy would take such a key for missing, and migrate again or
 * write a second `katy:`.
 */
function noLookalikeKeys(lines: string[], where: string): void {
	for (const key of KEYS()) {
		const near = new RegExp(`^${BOM}?['"]?${key}['"]?\\s*:`);
		const exact = new RegExp(`^${key}:(?=\\s|$)`);
		const at = lines.findIndex((l) => near.test(l) && !exact.test(l));
		if (at >= 0) throw badConfig(where, `line ${at + 1} (${lines[at]!.trim()}) looks like the ${key}: key, which katy can't read as one; write it as ${key}: at column 0, unquoted, nothing between ${key} and its colon`);
	}
}

/** An entry of a top-level mapping: its key, its value as written (an inline comment kept), the lines under it, its own line. */
type Entry = { key: string; value: string; more: string[]; line: string };
/** A top-level mapping's body in order: its entries, and the blank and comment lines between them. */
type Token = { entry: Entry } | { filler: string };
/**
 * A top-level mapping in a config's lines: its key's line (`at`), past its last line (`end`), its body, its entries'
 * indent, and whether it is a one-line flow mapping (`comment`: an inline comment on its key's line).
 */
type Mapping = { at: number; end: number; flow: boolean; indent: string; comment: string; tokens: Token[] };

/** A plain mapping key katy reads: no quotes, no colon. */
const PLAIN_KEY = /^[A-Za-z_][\w.-]*$/;
const entriesOf = (m: Mapping | null) => (m?.tokens ?? []).flatMap((t) => ("entry" in t ? [t.entry] : []));

/**
 * The top-level `key` mapping in a config's lines, else null. Refused rather than guessed at: the key twice or quoted, a
 * value on its line that isn't a one-line flow mapping (`katy: null`, a scalar, a list, a flow mapping over several
 * lines), a column-0 comment with more of the block after it, a line indented less than its first entry or with a tab, a
 * line that isn't a plain `key: value` entry (a quoted or complex key), and an entry twice.
 */
function mappingOf(lines: string[], key: string, where: string): Mapping | null {
	const head = new RegExp(`^${key}:(?=\\s|$)`);
	const ats = lines.flatMap((l, i) => (head.test(l) ? [i] : []));
	if (!ats.length) return null;
	if (ats.length > 1) throw badConfig(where, `${key}: is in it ${ats.length} times`);
	const at = ats[0]!;
	const raw = lines[at]!.slice(key.length + 1);
	const rest = uncomment(raw).trim();
	const comment = raw.slice(uncomment(raw).length).trim();
	let end = at + 1;
	while (end < lines.length && (/^[ \t]+\S/.test(lines[end]!) || !lines[end]!.trim())) end++;
	// A comment at column 0 doesn't end a YAML block: indented lines after one are still the block's.
	let next = end;
	while (next < lines.length && filler(lines[next]!)) next++;
	if (next < lines.length && /^[ \t]/.test(lines[next]!)) throw badConfig(where, `a comment at column 0 (line ${end + 1}) sits inside ${key}:; indent it like ${key}:'s entries, or move it out of the block`);
	while (end > at + 1 && !lines[end - 1]!.trim()) end--;
	const body = lines.slice(at + 1, end);
	const seen = new Set<string>();
	const add = (name: string) => {
		if (seen.has(name)) throw badConfig(where, `${name} is in ${key}: twice`);
		seen.add(name);
	};
	if (rest.startsWith("{")) {
		if (!rest.endsWith("}")) throw badConfig(where, `${key}:'s flow mapping runs over several lines; write ${key}: as a block (${key}:, then one indented entry per line)`);
		if (body.some((l) => !filler(l))) throw badConfig(where, `indented lines follow ${key}:'s flow mapping`);
		const items = flowItems(rest.slice(1, -1));
		if (!items) throw badConfig(where, `${key}:'s flow mapping has a bracket or quote that doesn't close`);
		const tokens: Token[] = [];
		for (const item of items.filter(Boolean)) {
			if (/^['"]/.test(item)) throw badConfig(where, `${key}:'s flow mapping has a quoted key (${item}); write ${key}: as a block with plain keys`);
			const m = item.match(/^([^:\s]+):(?:\s+([\s\S]*))?$/);
			if (!m || !PLAIN_KEY.test(m[1]!)) throw badConfig(where, `${key}:'s flow mapping has an entry katy can't read (${item})`);
			add(m[1]!);
			const value = (m[2] ?? "").trim();
			tokens.push({ entry: { key: m[1]!, value, more: [], line: `  ${m[1]}:${value ? ` ${value}` : ""}` } });
		}
		return { at, end: at + 1, flow: true, indent: "  ", comment, tokens };
	}
	if (rest) throw badConfig(where, `${key}: has a value on its own line (${rest}) where katy expects a mapping: ${key}:, then one indented entry per line`);
	const firstAt = body.findIndex((l) => !filler(l));
	const indent = firstAt < 0 ? "  " : body[firstAt]!.match(/^[ \t]*/)![0];
	const tokens: Token[] = [];
	let cur: Entry | null = null;
	for (const [i, line] of body.entries()) {
		if (filler(line)) {
			tokens.push({ filler: line });
			continue;
		}
		const n = `line ${at + 2 + i}`;
		const ind = line.match(/^[ \t]*/)![0];
		if (ind.includes("\t")) throw badConfig(where, `${n} is indented with a tab`);
		if (ind.length < indent.length) throw badConfig(where, `${n} is indented less than ${key}:'s first entry (line ${at + 2 + firstAt}); indent all of ${key}:'s entries alike`);
		// Deeper lines, and a block list's `- item` lines at the entry's own indent, are the entry's.
		if (cur && (ind.length > indent.length || (/^[ \t]*-(\s|$)/.test(line) && !uncomment(cur.value).trim()))) {
			const between: string[] = [];
			while (tokens.length && "filler" in tokens[tokens.length - 1]!) between.unshift((tokens.pop() as { filler: string }).filler);
			cur.more.push(...between, line);
			continue;
		}
		const m = line.match(/^[ \t]+([^:\s]+):(?:[ \t]+(.*))?$/);
		if (!m || !PLAIN_KEY.test(m[1]!)) throw badConfig(where, `katy can't read ${n} (${line.trim()}) as a plain key: value entry of ${key}:`);
		add(m[1]!);
		cur = { key: m[1]!, value: (m[2] ?? "").trim(), more: [], line };
		tokens.push({ entry: cur });
	}
	return { at, end, flow: false, indent, comment, tokens };
}

/**
 * The top-level `key` mapping in a config text (null when the text or the mapping is missing), with its lines, line
 * ending and byte order mark. A line that looks like a roster key but isn't one katy reads is refused.
 */
function parsed(text: string | null, key: string, where: string): { lines: string[]; eol: string; bom: string; mapping: Mapping | null } {
	const { lines, eol, bom } = linesOf(text ?? "", where);
	if (text !== null) noLookalikeKeys(lines, where);
	return { lines, eol, bom, mapping: text === null ? null : mappingOf(lines, key, where) };
}

const entryIn = (text: string | null, key: string, entry: string, where: string) => entriesOf(parsed(text, key, where).mapping).find((e) => e.key === entry);

/**
 * A `subagents` entry's names: a one-line flow list, or a block list of `- name` lines, each name plain or quoted with
 * no escapes in it. Anything else (a list over several lines, a continued item, a nested one, a scalar) is refused.
 */
function namesOf(e: Entry, key: string, where: string): string[] {
	const what = `${key}.subagents`;
	const name = (raw: string) => {
		const s = raw.trim();
		const q = s.match(/^(['"])(.*)\1$/);
		if (q && (q[2]!.includes(q[1]!) || (q[1] === '"' && q[2]!.includes("\\")))) throw badConfig(where, `${what} has a quoted name with an escape in it (${s})`);
		if (!q && (/^[[{&*!|>'"?%@`]/.test(s) || /^-(\s|$)/.test(s) || /:(\s|$)/.test(s))) throw badConfig(where, `${what} has an item katy can't read as a name (${s})`);
		return q ? q[2]! : s;
	};
	const value = uncomment(e.value).trim();
	if (value) {
		if (e.more.some((l) => !filler(l))) throw badConfig(where, `${what} runs over several lines; write it on one line ([first-last, ...]) or as a block list, one "- first-last" per line`);
		if (!value.startsWith("[") || !value.endsWith("]")) throw badConfig(where, `${what} isn't a list (${value})`);
		const items = flowItems(value.slice(1, -1));
		if (!items) throw badConfig(where, `${what}'s list has a bracket or quote that doesn't close`);
		return items.filter(Boolean).map(name).filter(Boolean);
	}
	const out: string[] = [];
	let itemIndent: string | null = null;
	for (const l of e.more) {
		if (filler(l)) continue;
		const m = l.match(/^([ \t]*)-(?:[ \t]+(.*))?$/);
		if (!m || (itemIndent !== null && m[1] !== itemIndent)) throw badConfig(where, `${what} has a line that isn't a "- first-last" item (${l.trim()})`);
		itemIndent = m[1]!;
		const n = name(uncomment(m[2] ?? ""));
		if (n) out.push(n);
	}
	return out;
}

/**
 * The roster a config text names: the `subagents` list under `key` (`katy`, or `orchestrator` for the deprecated
 * place), else null. `concurrent-subagents` is no longer read. A config katy can't be sure it reads is refused
 * (`bad-config`), never read as no roster.
 */
export function parseRoster(text: string | null, key: string = ROSTER_KEY, where = "the local config"): string[] | null {
	const e = entryIn(text, key, "subagents", where);
	return e ? namesOf(e, key, where) : null;
}

/**
 * Whether the roster's length is a hard limit (the default: katy's agent-start hook refuses a subagent when every name is
 * busy) or a soft one (`katy: { subagents-limit: soft }`: the subagent runs unnamed, with a warning).
 */
export function rosterLimit(text: string | null, key: string = ROSTER_KEY, where = "the local config"): "hard" | "soft" {
	const e = entryIn(text, key, "subagents-limit", where);
	return e && unquote(uncomment(e.value)) === "soft" ? "soft" : "hard";
}

/**
 * A config text with `entry: value` set under the top-level `key` mapping (made when missing), the rest of the file kept,
 * its line ending too. A new entry goes first in a block mapping, last in a flow one (rewritten as a block).
 */
function withEntry(text: string | null, key: string, entry: string, value: string, where = "the local config"): string {
	const src = text ?? "";
	const { lines, eol, bom, mapping: m } = parsed(text, key, where);
	const own = (indent: string) => `${indent}${entry}: ${value}`;
	if (!m) return `${src}${src && src !== bom && !src.endsWith("\n") ? eol : ""}${key}:${eol}${own("  ")}${eol}`;
	const body: string[] = [];
	let first: number | null = null;
	let placed = false;
	for (const t of m.tokens) {
		if ("filler" in t) {
			body.push(t.filler);
			continue;
		}
		first ??= body.length;
		// A block list's items, and the comment lines among them, go with the entry they are replaced with.
		if (t.entry.key === entry) {
			body.push(own(m.indent));
			placed = true;
		} else body.push(t.entry.line, ...t.entry.more);
	}
	if (!placed) body.splice(m.flow ? body.length : first ?? body.length, 0, own(m.indent));
	const head = m.flow ? `${key}:${m.comment ? ` ${m.comment}` : ""}` : lines[m.at]!;
	return bom + [...lines.slice(0, m.at), head, ...body, ...lines.slice(m.end)].join(eol);
}

/**
 * A config text with the roster set to `names`, the rest of the file kept: the `subagents` entry is written (or replaced)
 * as one flow list under `katy`. Anything under `orchestrator` is left as it is.
 */
export function withRoster(text: string | null, names: string[], where = "the local config"): string {
	const item = (n: string) => (/^[\w.-]+$/.test(n) ? n : `'${n.replace(/'/g, "''")}'`);
	return withEntry(text, ROSTER_KEY, "subagents", `[${names.map(item).join(", ")}]`, where);
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * A config text to write in place of `before`, checked: refused (bad-config, katy changed nothing) unless it reads back
 * as `names`, keeps `before`'s line ending, every line outside `katy:` and every entry under it but the `edited` ones as
 * they were, and has no entry twice; so a write never loses the roster or anything else, or has it migrated again.
 */
function checked(before: string | null, after: string, names: string[], edited: string[], where: string): string {
	const was = parsed(before, ROSTER_KEY, where);
	const now = parsed(after, ROSTER_KEY, where);
	const back = entriesOf(now.mapping).find((e) => e.key === "subagents");
	if (!back || !same(namesOf(back, ROSTER_KEY, where), names)) throw new KatyError(`Katy couldn't write the roster (${names.join(", ")}) into ${where} so it reads back the same; fix its katy: entry by hand. Katy changed nothing.`, 409, "bad-config");
	const refuse = (why: string) => badConfig(where, `katy's edit of its roster would also change ${why}`);
	if (before?.includes("\n") && was.eol !== now.eol) throw refuse("its line endings");
	if (was.bom !== now.bom) throw refuse("its byte order mark");
	const outside = (p: typeof was) => {
		const l = p.mapping ? [...p.lines.slice(0, p.mapping.at), ...p.lines.slice(p.mapping.end)] : [...p.lines];
		if (l[l.length - 1] === "") l.pop();
		return l;
	};
	if (!same(outside(was), outside(now))) throw refuse("lines outside katy:");
	const kept = (m: Mapping | null) => (m?.tokens ?? []).flatMap((t) => ("filler" in t ? [`#${t.filler}`] : edited.includes(t.entry.key) ? [] : [JSON.stringify([t.entry.key, t.entry.value, t.entry.more])]));
	if (!same(kept(was.mapping), kept(now.mapping))) throw refuse("other entries under katy:");
	return after;
}

/**
 * The file a config path is: a symlink's target (so a write replaces the target, never the link), else the path. A
 * symlink to a missing file is refused.
 */
function configTarget(file: string): string {
	try {
		return realpathSync(file);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT") throw unusableConfig(file, `katy can't resolve it (${code})`);
		let link = false;
		try {
			link = lstatSync(file).isSymbolicLink();
		} catch { /* no file there */ }
		if (link) throw unusableConfig(file, "it is a symlink to a file that isn't there; point it at one, or remove it");
		return file;
	}
}

/** A config file's text, null when it is missing; one that can't be read is refused, never taken for missing. */
function readConfig(target: string, where: string): string | null {
	try {
		return readFileSync(target, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return null;
		throw unusableConfig(where, `katy can't read it (${code})`);
	}
}

/**
 * Writes a config file whole, through a temp file beside it renamed into place, so a reader never sees half of it: its
 * mode kept (set on the temp file, past the umask), the temp file removed when the write or rename fails.
 */
export function writeConfigFile(target: string, text: string): void {
	mkdirSync(dirname(target), { recursive: true });
	const temp = `${target}.${process.pid}.${randomInt(2 ** 40)}.tmp`;
	let mode: number | undefined;
	try {
		mode = statSync(target).mode & 0o777;
	} catch { /* a new file */ }
	try {
		writeFileSync(temp, text, mode === undefined ? undefined : { mode });
		if (mode !== undefined) chmodSync(temp, mode);
		renameSync(temp, target);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

/** What a step on the local config's text decides: its answer, and the text to write in its place (none: nothing to write). */
type ConfigStep<T> = { result: T; write?: string };

/**
 * Runs `step` on the local config's text (null when missing). Read first, with no lock, so a read-only
 * `.nosedive/local` still reads the roster: a step with nothing to write is answered at once. A step that writes runs
 * again under the config's lock, on the text read again there, and its text is written; so parallel hires, fires and
 * migrations, each maybe its own process, never lose one another's names. A lock katy can't make is refused
 * (bad-config), the file untouched.
 */
function withConfig<T>(hero: Pick<Hero, "local">, step: (text: string | null, file: string) => ConfigStep<T>): T {
	const file = configFile(hero);
	const target = configTarget(file);
	const first = step(readConfig(target, file), file);
	if (first.write === undefined) return first.result;
	const lock = `${target}.lock`;
	return withLock(lock, "local config", () => {
		const again = step(readConfig(target, file), file);
		if (again.write !== undefined) writeConfigFile(target, again.write);
		return again.result;
	}, { staleMs: CONFIG_LOCK_STALE_MS, cantLock: (code) => unusableConfig(file, `katy can't make its lock (${lock}: ${code}) to write it; make ${dirname(lock)} writable`) });
}

/** The roster in a config text, made when missing (see ensureRoster), and the text to write when it was made. */
function rosterIn(text: string | null, file: string): { names: string[]; generated: string[]; migrated: string[]; write?: string } {
	const names = parseRoster(text, ROSTER_KEY, file);
	if (names && names.length) return { names, generated: [], migrated: [] };
	const old = [...new Set(parseRoster(text, OLD_ROSTER_KEY, file) ?? [])];
	if (old.length) {
		// The limit first, so the roster (written at the top of katy:) comes before it.
		const soft = rosterLimit(text, OLD_ROSTER_KEY, file) === "soft" && !entryIn(text, ROSTER_KEY, "subagents-limit", file);
		const next = withRoster(soft ? withEntry(text, ROSTER_KEY, "subagents-limit", "soft", file) : text, old, file);
		return { names: old, generated: [], migrated: old, write: checked(text, next, old, soft ? ["subagents", "subagents-limit"] : ["subagents"], file) };
	}
	const made = randomNames(DEFAULT_ROSTER);
	return { names: made, generated: made, migrated: [], write: rosterText(text, made, file) };
}

/** A config text with its roster set to `names`, the rest kept, checked. */
const rosterText = (text: string | null, names: string[], file: string) => checked(text, withRoster(text, names, file), names, ["subagents"], file);

/** Writes a roster into the hero's local config, the rest kept. */
export function writeRoster(hero: Pick<Hero, "local">, names: string[]): void {
	withConfig(hero, (text, file) => ({ result: undefined, write: rosterText(text, names, file) }));
}

/**
 * The roster, made when missing. `katy.subagents` when it has names; else a deprecated `orchestrator.subagents` list is
 * moved under `katy:` with the same names (on that migration, a name listed twice is kept once, the first; and
 * `subagents-limit: soft` comes with it), the old key left as it is (`migrated` lists the names); else DEFAULT_ROSTER
 * random unique names are written in (`generated` lists them). Once `katy.subagents` has names the old key isn't read;
 * an empty `katy.subagents` (`[]`) counts as missing, so the old list migrates again, else new names are made.
 * `concurrent-subagents` is ignored.
 */
export function ensureRoster(hero: Pick<Hero, "local">): { names: string[]; generated: string[]; migrated: string[] } {
	return withConfig(hero, (text, file) => {
		const { write, ...result } = rosterIn(text, file);
		return { result, write };
	});
}

/** Adds a name to the roster (`name`, else a new random one); returns it. A name already on it is refused. */
export function hire(hero: Pick<Hero, "local">, name?: string): string {
	if (name && !AGENT_NAME.test(name)) throw new KatyError(`An agent is a first-last name, not ${JSON.stringify(name)}.`, 400, "invalid");
	return withConfig(hero, (text, file) => {
		const { names, write } = rosterIn(text, file);
		if (name && names.includes(name)) throw new KatyError(`${name} is already on the roster.`, 409, "conflict");
		const hired = name || randomName(names);
		return { result: hired, write: rosterText(write ?? text, [...names, hired], file) };
	});
}

/**
 * Takes a name off the roster: refused while it is busy, or if it is the last one. Who is busy is read before the
 * config's lock is taken, so the lock is held only for the write.
 */
export function fire(hero: Hero, name: string): void {
	const busy = assignments(hero).find((a) => a.agent === name);
	const held = started(hero).find((r) => r.agent === name);
	withConfig(hero, (text, file) => {
		const { names, write } = rosterIn(text, file);
		if (!names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}).`, 404, "missing");
		if (busy) throw new KatyError(`${name} is busy in ${busy.path} until its work ends (katy:agent ${name} --done).`, 409, "busy");
		if (held) throw new KatyError(`${name} is busy (${held.description}) until its subagent stops (katy:agent ${name} --done).`, 409, "busy");
		if (names.length === 1) throw new KatyError("The roster keeps at least one subagent.", 409, "last");
		return { result: undefined, write: rosterText(write ?? text, names.filter((n) => n !== name), file) };
	});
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

/** A path with its symlinks resolved (git reports real paths; a hero may be reached through a link), else resolved as is. */
const realPath = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
};

/** Every worktree of the hero but its main checkout, with its assignment, then the work trees outside the hero an agent works in. */
export function assignments(hero: Pick<Hero, "dir" | "local">): Assignment[] {
	const on = worktreeConfigOn(hero.dir);
	const list = git(hero.dir, "worktree", "list", "--porcelain");
	const main = realPath(hero.dir);
	const own = (list.ok ? parseWorktrees(list.out) : [])
		.filter((w) => realPath(w.path) !== main)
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
 * `full`: every name is busy, so the next subagent katy starts gets none (an app says so rather than show nothing).
 */
export function rosterView(hero: Hero, now = Date.now()): { roster: RosterEntry[]; full: boolean; generated: string[]; migrated: string[]; config: string; worktreeConfig: boolean; limit: "hard" | "soft" } {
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
	return { roster, full: roster.every((r) => r.busy), generated, migrated, config: configFile(hero), worktreeConfig: worktreeConfigOn(hero.dir), limit: rosterLimit(read(configFile(hero))) };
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
	if (realPath(path) === realPath(hero.dir)) throw new KatyError(`${worktree} is the hero's main checkout, which is katy's.`, 400, "not-a-worktree");
	const list = assignments(hero);
	const w = list.find((a) => !a.external && resolve(a.path) === path);
	const other = list.find((a) => a.external && resolve(a.path) === path);
	const elsewhere = list.find((a) => a.agent === name && resolve(a.path) !== path);
	if (elsewhere) throw new KatyError(`${name} already works in ${elsewhere.path}; release it there first (katy:agent ${name} --done).`, 409, "busy");
	const holder = w?.agent ?? other?.agent ?? null;
	if (holder && holder !== name) throw new KatyError(`${holder} already works in ${path}: one subagent per worktree.`, 409, "taken");
	// A live hold of the name: its subagent still runs.
	const running = started(hero).some((r) => r.agent === name);
	if (!w) {
		// Outside the hero: kept in agents.json, its repo and branch read now.
		const since = (running && other?.since) || new Date().toISOString();
		const record: ExternalRecord = { path, agent: name, repo: originOf(path), branch: branchOf(path), pr: ids.pr || other?.pr || null, feat: ids.feat || other?.feat || null, dive: ids.dive || other?.dive || null, since };
		writeExternal(hero, [...readExternal(hero, true).filter((r) => resolve(r.path) !== path), record]);
		return fromExternal(record);
	}
	if (!worktreeConfigOn(hero.dir)) throw new KatyError(`${hero.dir} doesn't have extensions.worktreeConfig on; the pilot turns it on (git -C ${hero.dir} config extensions.worktreeConfig true): katy never sets repo config.`, 409, "no-worktree-config");
	const set = (key: string, value: string) => {
		const r = git(w.path, "config", "--worktree", key, value);
		if (!r.ok) throw new KatyError(`git config --worktree ${key} failed in ${w.path}.`, 500, "git");
	};
	// When the name came to this worktree: a re-assignment of the same name keeps it while its subagent runs; with none
	// running (it finished, or katy places the name before starting the next one) it is the name's next work, so its time
	// is now, and a prune of the finished subagent's hold leaves it placed.
	if (w.agent !== name || !running) set("nosedive.agentSince", new Date().toISOString());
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
	if (w) unplace(hero, w);
	return w;
}

/** Takes a worktree's agent off it: `nosedive.agent` and `nosedive.agentSince` unset in a hero worktree, its record dropped from `agents.json` outside. */
export function unplace(hero: Pick<Hero, "local">, w: Assignment): void {
	if (w.external) writeExternal(hero, readExternal(hero, true).filter((r) => resolve(r.path) !== resolve(w.path)));
	else {
		git(w.path, "config", "--worktree", "--unset", "nosedive.agent");
		git(w.path, "config", "--worktree", "--unset", "nosedive.agentSince");
	}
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
export type StartedRecord = { agent: string; session: string; tool: string | null; agentId: string | null; description: string; type: string; since: string; transcript?: string | null; worktree?: string | null };

/**
 * What Claude Code keeps about a subagent in `agent-<id>.meta.json` beside its transcript (undocumented): the Agent call
 * that started it (`toolUseId`), its description and type, how deep it was spawned (1: by the session itself, 2: by a
 * subagent) and, once it has stopped, `finished`.
 */
export type SubagentMeta = { toolUseId: string | null; description: string | null; agentType: string | null; spawnDepth: number | null; finished: boolean };

const metaFile = (transcript: string) => transcript.replace(/\.jsonl$/, ".meta.json");

/** A subagent's meta file, from its transcript's path; null when it can't be read. */
export function subagentMeta(transcript: string | null | undefined): SubagentMeta | null {
	if (!transcript) return null;
	try {
		const meta = JSON.parse(readFileSync(metaFile(transcript), "utf8")) as Record<string, unknown>;
		const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
		return { toolUseId: s(meta.toolUseId), description: s(meta.description), agentType: s(meta.agentType), spawnDepth: typeof meta.spawnDepth === "number" ? meta.spawnDepth : null, finished: meta.finished === true };
	} catch {
		return null;
	}
}

/**
 * Whether a subagent has stopped though no SubagentStop said so (its session had no stop hook loaded): its meta file says
 * `finished`, marked at or after its hold began (`since`: a resumed subagent's meta file says `finished` from its first
 * run until it stops again, and its SubagentStart can come before its transcript is written), and its transcript
 * wasn't written after that (a resume writes it again).
 */
export function finishedAgent(record: Pick<StartedRecord, "transcript" | "since">): boolean {
	const { transcript } = record;
	if (!transcript || !subagentMeta(transcript)?.finished) return false;
	const marked = mtime(metaFile(transcript)) ?? 0;
	if (marked < (Date.parse(record.since) || 0)) return false;
	return (mtime(transcript) ?? 0) <= marked;
}
/** A subagent a name was released from, so a resumed subagent gets the same name back. */
type PastRecord = { agentId: string; agent: string; description: string; type: string; at: string; tool?: string | null };
/**
 * An Agent call a subagent made in katy's session: its subagent starts with katy's session id too, so SubagentStart
 * takes this, in call order, rather than one of katy's holds.
 */
export type NestedCall = { tool: string | null; type: string; since: string };
/**
 * A subagent SubagentStart couldn't match to one hold: several of its type were pending, and Claude Code writes the meta
 * file that names its Agent call only after SubagentStart's hooks. It runs with no name until a later pass reads the
 * meta file (reconciled) and binds it to its own call's hold. `conflict`: the call its meta file names, whose hold
 * another subagent holds (kept waiting, so the clash shows in started.json, never resolved by a guess).
 */
export type WaitingAgent = { agentId: string; session: string; type: string; transcript: string; since: string; conflict?: string };
export type StartedFile = { started: StartedRecord[]; past: PastRecord[]; nested: NestedCall[]; waiting: WaitingAgent[] };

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
		const waiting = Array.isArray(value.waiting) ? value.waiting.filter((r): r is WaitingAgent => Boolean(r) && typeof r.agentId === "string" && typeof r.transcript === "string" && typeof r.since === "string") : [];
		return { started, past, nested, waiting };
	} catch {
		return { started: [], past: [], nested: [], waiting: [] };
	}
}

function writeStartedFile(hero: Pick<Hero, "local">, value: StartedFile): void {
	const file = startedFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ started: value.started, past: value.past.slice(-PAST_KEPT), nested: value.nested, waiting: value.waiting }, null, "\t")}\n`);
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
 * The live holds: an unbound one older than UNBOUND_TTL is gone, and a bound one whose subagent Claude Code says has
 * finished, or whose transcript hasn't been written for IDLE_TTL (its stop never came).
 */
const live = (list: StartedRecord[], now: number, waiting: WaitingAgent[] = []) => list.filter((r) => {
	// An unbound hold stays while a subagent of its type that may be its own waits (its meta file isn't written yet).
	if (!r.agentId) return now - (Date.parse(r.since) || 0) < UNBOUND_TTL || waiting.some((w) => w.session === r.session && w.type === r.type && waitingLive(w, now));
	if (finishedAgent(r)) return false;
	const at = r.transcript ? mtime(r.transcript) : null;
	return Math.max(at ?? 0, Date.parse(r.since) || 0) > now - IDLE_TTL;
});

/** A waiting subagent still runs: not marked finished, and its transcript (or its start) newer than IDLE_TTL. */
const waitingLive = (w: WaitingAgent, now: number) => !finishedAgent(w) && Math.max(mtime(w.transcript) ?? 0, Date.parse(w.since) || 0) > now - IDLE_TTL;

/** The names katy's hooks hold now, as the meta files Claude Code has written so far bind them (read only). */
export function started(hero: Pick<Hero, "local">, now = Date.now()): StartedRecord[] {
	const { value } = reconciled(readStartedFile(hero));
	return live(value.started, now, value.waiting);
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
 * The local config's lock is stale only after this long while its owner lives (a dead owner's is taken at once): a
 * slow write must never be taken over mid-way, and losing a name is worse than a waiter's "try again".
 */
const CONFIG_LOCK_STALE_MS = 30_000;

/** The locks this process holds: taken again inside, one runs at once. */
const holding = new Set<string>();

/**
 * Runs `work` under the lock `lock` (katy's `what`, for the message when it stays taken). The lock is a directory made
 * atomically, holding its owner (`pid token`). One whose owner died, or older than `staleMs` (LOCK_STALE_MS), is
 * stale: a waiter renames it aside (only one rename wins) and tries again. Released only by its owner. A lock that
 * can't be made (not just taken) is `cantLock`'s error when given, else the error itself.
 */
function withLock<T>(lock: string, what: string, work: () => T, opts: { staleMs?: number; cantLock?: (code: string) => Error } = {}): T {
	if (holding.has(lock)) return work();
	const token = `${process.pid} ${randomInt(2 ** 40)}`;
	const staleMs = opts.staleMs ?? LOCK_STALE_MS;
	const refuse = (error: unknown) => (opts.cantLock ? opts.cantLock((error as NodeJS.ErrnoException).code ?? String(error)) : error);
	try {
		mkdirSync(dirname(lock), { recursive: true });
	} catch (error) {
		throw refuse(error);
	}
	const deadline = Date.now() + 8_000;
	for (let attempt = 0; ; attempt++) {
		try {
			mkdirSync(lock);
			writeFileSync(join(lock, "owner"), token);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw refuse(error);
			const owner = read(join(lock, "owner"));
			const pid = Number(owner?.split(" ")[0]);
			const age = Date.now() - (mtime(lock) ?? Date.now());
			// No owner yet is a lock being made: stale only by age.
			if ((owner && Number.isInteger(pid) && pid > 0 && !alive(pid)) || age > staleMs) {
				const aside = `${lock}.stale.${process.pid}.${attempt}`;
				try {
					renameSync(lock, aside);
					rmSync(aside, { recursive: true, force: true });
				} catch { /* another waiter took it aside first */ }
			} else if (Date.now() > deadline) throw new KatyError(`Katy's ${what} is locked by another process; try again.`, 503, "busy");
			else sleep(Math.min(50, 5 + attempt * 5));
		}
	}
	holding.add(lock);
	try {
		return work();
	} finally {
		holding.delete(lock);
		// Only our own lock: one taken aside as stale and made again is another's.
		if (read(join(lock, "owner")) === token) rmSync(lock, { recursive: true, force: true });
	}
}

/**
 * Runs `work` on started.json under its lock, so parallel Agent calls, each its own hook process, never take the same
 * name. A bound hold no longer live is remembered as released (so a resumed subagent gets its name back) and dropped.
 * `freed`: the names this call dropped because Claude Code's meta file says their subagent finished (no SubagentStop
 * came), each with when it was marked finished. Once `work` is done, each of those `work` didn't hold again is taken
 * off its worktree (with `hero.dir`), as SubagentStop's release would have, so a resumed subagent can be placed again;
 * not one its name was given after its subagent was marked finished (the assignment's `since` is newer, see
 * prunedOff), which is the name's next work.
 */
export function withStarted<T>(hero: Pick<Hero, "local"> & { dir?: string }, work: (value: StartedFile, now: number, freed: ReadonlyMap<string, number>) => { value?: StartedFile; result: T }): T {
	let off: (readonly [string, number])[] = [];
	let bound: StartedRecord[] = [];
	const out = withLock(`${startedFile(hero)}.lock`, "roster", () => {
		const now = Date.now();
		// Reconciled before the prune, so a hold a waiting subagent's meta file names is bound before it could age out.
		const { value: current, changed, late } = reconciled(readStartedFile(hero));
		bound = late;
		const waiting = current.waiting.filter((w) => waitingLive(w, now));
		const kept = live(current.started, now, waiting);
		const gone = current.started.filter((r) => r.agentId && !kept.includes(r));
		const past = gone.length ? [...current.past.filter((p) => !gone.some((r) => r.agentId === p.agentId)), ...gone.map((r) => ({ agentId: r.agentId!, agent: r.agent, description: r.description, type: r.type, at: new Date(now).toISOString(), tool: r.tool }))] : current.past;
		const pruned = { started: kept, past, nested: current.nested.filter((n) => now - (Date.parse(n.since) || 0) < NESTED_TTL), waiting };
		// Each name freed, with when its subagent was marked finished (no earlier than its hold began).
		const finishedAt = new Map(gone.filter((r) => finishedAgent(r)).map((r) => [r.agent, Math.max(mtime(metaFile(r.transcript!)) ?? 0, Date.parse(r.since) || 0)] as const));
		const { value, result } = work(pruned, now, finishedAt);
		if (value) writeStartedFile(hero, value);
		else if (gone.length || changed || waiting.length !== current.waiting.length) writeStartedFile(hero, pruned);
		off = [...finishedAt].filter(([name]) => !(value ?? pruned).started.some((r) => r.agent === name));
		return result;
	});
	// A subagent bound by this pass's reconcile was told no name, so no brief placed it: its brief's worktree is its name's now.
	if (hero.dir) for (const r of bound) if (r.worktree && r.agentId) placeFromBrief(hero as Hero, r.agentId, r.agent, r.worktree);
	if (off.length && hero.dir) {
		const list = assignments(hero as Pick<Hero, "dir" | "local">);
		for (const [name, at] of off) {
			const w = list.find((a) => a.agent === name);
			// A worktree the name was given after its subagent finished (katy:agent for the next one) stays its.
			if (!w || !prunedOff(w.since, at)) continue;
			try {
				unplace(hero, w);
			} catch { /* an agents file katy can't read: left as it is */ }
		}
	}
	return out;
}

/**
 * Started.json with every subagent on its own Agent call's hold, as far as Claude Code's meta files (`toolUseId`) say
 * now (#179). First, a bound hold whose subagent's meta file names another hold's call (bound by an older katy's
 * oldest-first guess) trades that call with it: its tool, description and worktree. The subagent keeps the name it was
 * told and any worktree that name was given, so its stop releases only its own; a release then remembers its own call
 * for a resume. Then a waiting subagent (SubagentStart couldn't tell which of several holds was its) whose meta file
 * names an unbound hold is bound to it (`late`: it was told no name, so no brief placed it); one whose call's hold
 * another subagent holds keeps waiting, marked `conflict`; one whose meta file names no hold of katy's (a subagent's own
 * subagent, or its hold was dropped) is forgotten. A subagent with no meta file yet stays as it is.
 */
export function reconciled(value: StartedFile): { value: StartedFile; changed: boolean; late: StartedRecord[] } {
	let started = value.started;
	let changed = false;
	// Each trade puts one more subagent on its own call, so this ends within as many passes as there are holds.
	for (let pass = 0; pass < started.length; pass++) {
		const trade = started.flatMap((r) => {
			if (!r.agentId || !r.tool || !r.transcript) return [];
			const tool = subagentMeta(r.transcript)?.toolUseId;
			const other = tool && tool !== r.tool ? started.find((o) => o !== r && o.tool === tool) : undefined;
			return other ? [[r, other] as const] : [];
		})[0];
		if (!trade) break;
		const [r, other] = trade;
		const call = (from: StartedRecord) => ({ tool: from.tool, description: from.description, worktree: from.worktree ?? null });
		started = started.map((o) => (o === r ? { ...r, ...call(other) } : o === other ? { ...other, ...call(r) } : o));
		changed = true;
	}
	const waiting: WaitingAgent[] = [];
	const late: StartedRecord[] = [];
	for (const w of value.waiting) {
		if (started.some((r) => r.agentId === w.agentId)) {
			changed = true;
			continue;
		}
		const tool = subagentMeta(w.transcript)?.toolUseId;
		if (!tool) {
			waiting.push(w);
			continue;
		}
		const hold = started.find((r) => r.tool === tool);
		if (hold?.agentId) {
			if (w.conflict !== tool) changed = true;
			waiting.push({ ...w, conflict: tool });
			continue;
		}
		changed = true;
		if (!hold) continue;
		const taken = { ...hold, agentId: w.agentId, transcript: w.transcript };
		started = started.map((r) => (r === hold ? taken : r));
		late.push(taken);
	}
	return { value: changed ? { ...value, started, waiting } : value, changed, late };
}

/**
 * Gives `name`, bound to the subagent `agentId`, the worktree its brief gave it (`Your worktree: <path>`), as
 * `katy:agent <name> --worktree` would; null when it isn't placed there. `place` (assign) runs many git calls, so not
 * under started.json's lock, which goes stale by age after a few seconds; assign reads again who works where. Under the
 * lock after, only the cheap check that the name is still this subagent's: if not (it finished, or its hold was dropped
 * meanwhile), the placement just made is undone. A name that works somewhere already is left where it is.
 */
export function placeFromBrief(hero: Hero, agentId: string, name: string, worktree: string, place: (hero: Hero, name: string, worktree: string) => Assignment = assign): Assignment | null {
	if (assignments(hero).some((a) => a.agent === name)) return null;
	let made: Assignment;
	try {
		made = place(hero, name, worktree);
	} catch {
		// Not a work tree (yet), another agent's, or its name works elsewhere: the subagent registers it itself.
		return null;
	}
	const still = withStarted(hero, (value) => ({ result: value.started.some((r) => r.agentId === agentId && r.agent === name) }));
	if (still) return made;
	const now = assignments(hero).find((a) => a.agent === name && a.path === made.path);
	try {
		if (now) unplace(hero, now);
	} catch { /* an agents file katy can't read: left as it is */ }
	return null;
}

/**
 * Whether a prune that freed a name (its subagent marked finished at `at`, ms) takes it off a worktree it was given at
 * `since`: only one given at or before the finish mark; one given after is the name's next work.
 */
export const prunedOff = (since: string | null, at: number) => (Date.parse(since ?? "") || 0) <= at;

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
		const past = found.agentId ? [...value.past.filter((p) => p.agentId !== found.agentId), { agentId: found.agentId, agent: found.agent, description: found.description, type: found.type, at: new Date(now).toISOString(), tool: found.tool }] : value.past;
		return { value: { ...value, started: value.started.filter((r) => r !== found), past }, result: found };
	});
}

/** The names katy's hooks hold for over UNPLACED_AFTER with no worktree yet (read only: no roster is made). */
export function unplaced(hero: Pick<Hero, "dir" | "local">, now = Date.now()): { name: string; description: string; since: string }[] {
	const placed = new Set(assignments(hero).flatMap((a) => (a.agent ? [a.agent] : [])));
	return started(hero, now).filter((r) => !placed.has(r.agent) && now - (Date.parse(r.since) || now) > UNPLACED_AFTER).map((r) => ({ name: r.agent, description: r.description, since: r.since }));
}
