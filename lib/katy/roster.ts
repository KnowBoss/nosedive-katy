import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type ApproveConfig, approveConfig, blockedAgents, clampWait, DEFAULT_WAIT_MS, katyMdApproveWait, MAX_WAIT_MS, MIN_WAIT_MS, pendingApprovals } from "./approvals.ts";
import { renameBusySync } from "./busy-rename.ts";
import { KATY_DIR, KatyError } from "./channel.ts";
import { gitMissing } from "./gitx.ts";
import { configGet, configMap, configUnread, git, gitAsync, gitBin, type Hero, nosediveConfigAsync, sharedRead, worktreeListAsync } from "./hero.ts";
import { parseWorktrees } from "./status.ts";
import { parseDuration, setting } from "./takeover.ts";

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
	const back = entriesOf(parsed(after, ROSTER_KEY, where).mapping).find((e) => e.key === "subagents");
	if (!back || !same(namesOf(back, ROSTER_KEY, where), names)) throw new KatyError(`Katy couldn't write the roster (${names.join(", ")}) into ${where} so it reads back the same; fix its katy: entry by hand. Katy changed nothing.`, 409, "bad-config");
	return keptElse(before, after, edited, "its roster", where);
}

/**
 * `after`, when it keeps `before`'s line ending and byte order mark, every line outside `katy:` and every entry under it
 * but the `edited` ones as they were; else refused (bad-config, katy changed nothing). `what` names the edit.
 */
function keptElse(before: string | null, after: string, edited: string[], what: string, where: string): string {
	const was = parsed(before, ROSTER_KEY, where);
	const now = parsed(after, ROSTER_KEY, where);
	const refuse = (why: string) => badConfig(where, `katy's edit of ${what} would also change ${why}`);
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
		renameBusySync(temp, target);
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

// ---- katy:delegate's settings (goal katy-delegate), beside the roster: `katy: { delegate.harness: opencode, ... }`

/**
 * A plain `katy:` entry of the hero's local config, unquoted, else null (also when katy can't read the config). A flow
 * list (`[a, b]`) or a block list under the key comes back as its items, joined by newlines.
 */
export function katySetting(hero: Pick<Hero, "local">, key: string): string | null {
	const file = configFile(hero);
	try {
		const e = entryIn(readConfig(configTarget(file), file), ROSTER_KEY, key, file);
		if (!e) return null;
		const value = unquote(uncomment(e.value)).trim();
		if (value.startsWith("[") && value.endsWith("]")) return (flowItems(value.slice(1, -1)) ?? []).map(unquote).filter(Boolean).join("\n") || null;
		if (!value && e.more.length) return e.more.map((l) => /^\s*-\s+(.*)$/.exec(uncomment(l))?.[1]).filter((v): v is string => Boolean(v)).map(unquote).join("\n") || null;
		return value || null;
	} catch {
		return null;
	}
}

// ---- the pilot's approval review (katy-rpc 1.28.12), beside the roster: `katy: { approval-review: on|off }`

/** The local config's entry for approval review: on (the default) has katy's wait bring each approval card back until katy recommends on it. */
export const APPROVAL_REVIEW_KEY = "approval-review";

/** Approval review as a config text sets it: on unless `katy: { approval-review: off }` (or `false`, `no`). */
export function parseApprovalReview(text: string | null, where = "the local config"): boolean {
	const e = entryIn(text, ROSTER_KEY, APPROVAL_REVIEW_KEY, where);
	return !(e && /^(off|false|no)$/i.test(unquote(uncomment(e.value))));
}

/**
 * Whether approval review is on, from the hero's local config, with no lock: on when the entry is missing, and on when
 * katy can't read the config (fail toward reviewing: a card is never silently dropped), `error` saying why.
 */
export function approvalReview(hero: Pick<Hero, "local">): { on: boolean; error?: string } {
	const file = configFile(hero);
	try {
		return { on: parseApprovalReview(readConfig(configTarget(file), file), file) };
	} catch (error) {
		return { on: true, error: error instanceof Error ? error.message : String(error) };
	}
}

/**
 * Sets approval review on or off in the hero's local config, the rest of the file kept (checked as a roster write is),
 * under the config's lock. Answers the setting and whether it changed; one already so writes nothing.
 */
export function setApprovalReview(hero: Pick<Hero, "local">, on: boolean): { on: boolean; changed: boolean } {
	return withConfig<{ on: boolean; changed: boolean }>(hero, (text, file) => {
		if (parseApprovalReview(text, file) === on && (on || entryIn(text, ROSTER_KEY, APPROVAL_REVIEW_KEY, file))) return { result: { on, changed: false } };
		const after = withEntry(text, ROSTER_KEY, APPROVAL_REVIEW_KEY, on ? "on" : "off", file);
		if (parseApprovalReview(after, file) !== on) throw new KatyError(`Katy couldn't write ${APPROVAL_REVIEW_KEY}: ${on ? "on" : "off"} into ${file} so it reads back the same; fix its katy: entry by hand. Katy changed nothing.`, 409, "bad-config");
		return { result: { on, changed: true }, write: keptElse(text, after, [APPROVAL_REVIEW_KEY], "approval review", file) };
	});
}

// ---- the pilot's approve wait (katy-rpc 1.28.19), beside the roster: `katy: { approve-wait: <seconds> }`

/** The local config's entry for how long an approval card waits, in seconds; it wins over KATY.md's `Approve wait` line. */
export const APPROVE_WAIT_KEY = "approve-wait";

/** The approve wait a config text sets, in ms (null: none, or not a whole number of seconds), unclamped. */
export function parseApproveWait(text: string | null, where = "the local config"): number | null {
	const e = entryIn(text, ROSTER_KEY, APPROVE_WAIT_KEY, where);
	const value = e ? unquote(uncomment(e.value)).trim() : "";
	return /^\d{1,6}$/.test(value) ? Number(value) * 1000 : null;
}

/** The approve wait the hero's local config sets, in ms, else null (none, or a config katy can't read: `error` says why). */
export function approveWaitSetting(hero: Pick<Hero, "local">): { ms: number | null; error?: string } {
	const file = configFile(hero);
	try {
		return { ms: parseApproveWait(readConfig(configTarget(file), file), file) };
	} catch (error) {
		return { ms: null, error: error instanceof Error ? error.message : String(error) };
	}
}

/**
 * Sets the approve wait in the hero's local config to `seconds` (a whole number, clamped by the caller), the rest of
 * the file kept (checked as a roster write is), under the config's lock. Answers it and whether it changed.
 */
export function setApproveWait(hero: Pick<Hero, "local">, seconds: number): { seconds: number; changed: boolean } {
	return withConfig<{ seconds: number; changed: boolean }>(hero, (text, file) => {
		if (parseApproveWait(text, file) === seconds * 1000) return { result: { seconds, changed: false } };
		const after = withEntry(text, ROSTER_KEY, APPROVE_WAIT_KEY, String(seconds), file);
		if (parseApproveWait(after, file) !== seconds * 1000) throw new KatyError(`Katy couldn't write ${APPROVE_WAIT_KEY}: ${seconds} into ${file} so it reads back the same; fix its katy: entry by hand. Katy changed nothing.`, 409, "bad-config");
		return { result: { seconds, changed: true }, write: keptElse(text, after, [APPROVE_WAIT_KEY], "approve wait", file) };
	});
}

/**
 * How long an approval card waits, and where that comes from: the local config's `approve-wait` (`setting`, what an
 * app such as brij sets over katy-rpc), else KATY.md's `Approve wait` line (`katy-md`), else the default; always within
 * MIN_WAIT_MS and MAX_WAIT_MS. `error` when katy couldn't read the local config (then the rest decide).
 */
export function approveWaitView(hero: Pick<Hero, "local">): { waitMs: number; seconds: number; source: "setting" | "katy-md" | "default"; minSeconds: number; maxSeconds: number; error?: string } {
	const { ms, error } = approveWaitSetting(hero);
	const md = ms === null ? katyMdApproveWait(hero.local) : null;
	const waitMs = ms !== null ? clampWait(ms) : md ?? DEFAULT_WAIT_MS;
	return { waitMs, seconds: Math.round(waitMs / 1000), source: ms !== null ? "setting" : md !== null ? "katy-md" : "default", minSeconds: MIN_WAIT_MS / 1000, maxSeconds: MAX_WAIT_MS / 1000, ...(error ? { error } : {}) };
}

/** The pilot's approval settings as the permission hook uses them: KATY.md's, with the wait from approveWaitView. */
export function effectiveApproveConfig(hero: Pick<Hero, "local">): ApproveConfig {
	return { ...approveConfig(hero.local), waitMs: approveWaitView(hero).waitMs };
}

const WORKTREE_CONFIG_ON = ["config", "--bool", "--get", "extensions.worktreeConfig"];

/** Whether the repo reads per-worktree config (`extensions.worktreeConfig`); katy never sets it. */
export function worktreeConfigOn(dir: string): boolean {
	return git(dir, ...WORKTREE_CONFIG_ON).out === "true";
}

/** worktreeConfigOn, without blocking. */
export async function worktreeConfigOnAsync(dir: string): Promise<boolean> {
	return (await readConfigOn(dir)).on;
}

/** worktreeConfigOn, without blocking, `unread` when git failed (configUnread) (so whether it is on is unknown); overlapping calls share one read. */
const readConfigOn = (dir: string) => sharedRead(`config-on\0${dir}`, async () => {
	const r = await gitAsync(dir, ...WORKTREE_CONFIG_ON);
	return { on: r.out === "true", unread: configUnread(r) };
});

export type WorktreeAgent = { agent: string | null; feat: string | null; dive: string | null; since: string | null };

/** A worktree's own `nosedive.*` config (`--worktree`), in one git call: what worktreeAgent and the `nosedive.pr` read. */
const OWN_CONFIG = ["config", "--worktree", "-z", "--get-regexp", "^nosedive\\."];

/** A worktree's agent from its own config (as OWN_CONFIG lists it). */
const agentOf = (config: Map<string, string>): WorktreeAgent => {
	const agent = configGet(config, "nosedive.agent");
	return { agent, feat: configGet(config, "nosedive.feat"), dive: configGet(config, "nosedive.dive"), since: agent ? configGet(config, "nosedive.agentSince") : null };
};

/** A worktree's own `nosedive.agent`, `nosedive.feat`, `nosedive.dive` and `nosedive.agentSince` (ISO); null when unset. */
export function worktreeAgent(dir: string): WorktreeAgent {
	return agentOf(ownConfig(dir));
}

/** A worktree's own `nosedive.*` config, read once (empty when git can't read it). */
function ownConfig(dir: string): Map<string, string> {
	const r = spawnSync(gitBin(), ["-C", dir, ...OWN_CONFIG], { encoding: "utf8", windowsHide: true });
	gitMissing(r.error);
	return r.status === 0 ? configMap(r.stdout ?? "") : new Map();
}

/**
 * ownConfig, without blocking, while `extensions.worktreeConfig` is on (the only time it is asked); `unread` when git
 * failed (configUnread) (who works there is unknown, not no one). Its worktree scope, from the one config read katy:status's
 * worktree list shares (nosediveConfigAsync), so a status reads each worktree's config once, not twice.
 */
async function ownConfigAsync(dir: string): Promise<{ config: Map<string, string>; unread: boolean }> {
	const { worktree, unread } = await nosediveConfigAsync(dir);
	return { config: worktree, unread };
}

/**
 * Where a subagent works: a hero worktree, or (`external`) a git work tree outside the hero, with its repo (origin URL,
 * null for a hero worktree or a repo with no origin). `pr` is the pull request its work goes to, when katy named one.
 * `unread`: its own config read failed or timed out, so its null agent, feat, dive and pr are unknown, not unset.
 */
export type Assignment = { path: string; branch: string | null; repo: string | null; pr: string | null; external: boolean; unread?: true } & WorktreeAgent;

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
	try {
		renameBusySync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

const BRANCH_OF = ["symbolic-ref", "-q", "--short", "HEAD"];
const ORIGIN_OF = ["remote", "get-url", "origin"];
const NONE = { ok: false, out: "" };
const gitValue = (r: { ok: boolean; out: string }) => (r.ok && r.out ? r.out : null);

/** A work tree's branch now (null when detached or gone). */
const branchOf = (dir: string) => gitValue(existsSync(dir) ? git(dir, ...BRANCH_OF) : NONE);

/** A work tree's origin URL now (null with no origin or gone). */
const originOf = (dir: string) => gitValue(existsSync(dir) ? git(dir, ...ORIGIN_OF) : NONE);

/** An outside record as an assignment: its branch and repo as read now, the recorded ones when they can't be read. */
const externalAs = (r: ExternalRecord, branch: { ok: boolean; out: string }, origin: { ok: boolean; out: string }): Assignment => ({ path: r.path, branch: gitValue(branch) ?? r.branch, repo: gitValue(origin) ?? r.repo, pr: r.pr, external: true, agent: r.agent, feat: r.feat, dive: r.dive, since: r.since });

/** An outside record as an assignment: its branch and origin URL read now. */
const fromExternal = (r: ExternalRecord): Assignment => {
	const here = existsSync(r.path);
	return externalAs(r, here ? git(r.path, ...BRANCH_OF) : NONE, here ? git(r.path, ...ORIGIN_OF) : NONE);
};

/** fromExternal, without blocking. */
const fromExternalAsync = async (r: ExternalRecord): Promise<Assignment> => {
	if (!existsSync(r.path)) return externalAs(r, NONE, NONE);
	const [branch, origin] = await Promise.all([gitAsync(r.path, ...BRANCH_OF), gitAsync(r.path, ...ORIGIN_OF)]);
	return externalAs(r, branch, origin);
};

/** A path with its symlinks resolved (git reports real paths; a hero may be reached through a link), else resolved as is. */
const realPath = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
};

/** Every worktree of the hero but its main checkout, with its assignment, then the work trees outside the hero an agent works in. */
export function assignments(hero: Pick<Hero, "dir" | "local">, on = worktreeConfigOn(hero.dir)): Assignment[] {
	const own = heroWorktrees(hero, git(hero.dir, ...WORKTREE_LIST)).map((w) => ownAs(w, on && existsSync(w.path) ? ownConfig(w.path) : null));
	return [...own, ...readExternal(hero).map(fromExternal)];
}

/**
 * assignments, without blocking: each worktree's own config read in one git call, the worktrees in parallel (at most
 * GIT_CONCURRENCY git processes at once). The same list, in the same order. Overlapping calls share one read (sharedRead).
 */
export async function assignmentsAsync(hero: Pick<Hero, "dir" | "local">, on?: boolean): Promise<Assignment[]> {
	return (await readAssignments(hero, on)).list;
}

/**
 * assignmentsAsync's read, with whether per-worktree config is on (`on`, read when not given) and `unread`: whether the
 * worktree list or `extensions.worktreeConfig` failed or timed out (the hero's worktrees, and who works in them, unknown).
 * Overlapping calls with no `on` given (status's and agents') share one read.
 */
function readAssignments(hero: Pick<Hero, "dir" | "local">, on?: boolean): Promise<{ list: Assignment[]; on: boolean; unread: boolean }> {
	const read = async () => {
		const configOnRead = on === undefined ? readConfigOn(hero.dir) : { on, unread: false };
		const list = await worktreeListAsync(hero.dir);
		// Each worktree's config is asked for as soon as the list is in, as katy:status's worktree read asks for it, so the
		// two share one git call per worktree (nosediveConfigAsync) rather than racing; it is used only while per-worktree
		// config is on.
		const own = Promise.all(heroWorktrees(hero, list).map(async (w) => {
			const config = on !== false && existsSync(w.path) ? ownConfigAsync(w.path) : null;
			const mine = (await configOnRead).on ? await config : null;
			return ownAs(w, mine?.config ?? null, mine?.unread);
		}));
		const configOn = await configOnRead;
		const outside = Promise.all(readExternal(hero).map(fromExternalAsync));
		return { list: [...await own, ...await outside], on: configOn.on, unread: configOn.unread || !list.ok };
	};
	return on === undefined ? sharedRead(`assignments\0${hero.dir}\0${hero.local}`, read) : read();
}

const WORKTREE_LIST = ["worktree", "list", "--porcelain"];

/** The hero's worktrees, its main checkout left out, from `git worktree list --porcelain`. */
const heroWorktrees = (hero: Pick<Hero, "dir">, list: { ok: boolean; out: string }) => {
	const main = realPath(hero.dir);
	return (list.ok ? parseWorktrees(list.out) : []).filter((w) => realPath(w.path) !== main);
};

/** A hero worktree as an assignment, from its own config (null: not read, with no per-worktree config or no checkout). */
const ownAs = (w: { path: string; branch: string | null }, config: Map<string, string> | null, unread = false): Assignment => ({
	path: w.path, branch: w.branch, repo: null, pr: config ? configGet(config, "nosedive.pr") : null, external: false,
	...(config ? agentOf(config) : { agent: null, feat: null, dive: null, since: null }),
	...(unread ? { unread: true as const } : {}),
});

/** At most this many changed files' mtimes are read for a worktree's last activity. */
export const ACTIVITY_FILES = 200;

/**
 * A worktree's last activity, ISO: the latest of its HEAD commit's time, the newest mtime among the files `git status`
 * lists as changed or untracked (at most ACTIVITY_FILES of them), and `since` (when its agent was assigned). Null when
 * none is known.
 */
export function lastActivity(dir: string, since: string | null = null): string | null {
	const head = git(dir, ...HEAD_TIME);
	// Raw, not trimmed: a porcelain line starts with its status columns, a space among them.
	const st = spawnSync(gitBin(), ["-C", dir, ...CHANGED], { encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
	gitMissing(st.error);
	return activityOf(dir, since, head, st.status === 0 ? st.stdout : null);
}

/** lastActivity, without blocking: its two git calls run together. */
export async function lastActivityAsync(dir: string, since: string | null = null): Promise<string | null> {
	return (await readActivity(dir, since)).at;
}

/** lastActivity, without blocking, `unread` when a git call timed out (the time may be older than the truth); overlapping calls share one read. */
const readActivity = (dir: string, since: string | null) => sharedRead(`activity\0${dir}\0${since ?? ""}`, async () => {
	const [head, st] = await Promise.all([gitAsync(dir, ...HEAD_TIME), gitAsync(dir, ...CHANGED)]);
	return { at: activityOf(dir, since, head, st.ok ? st.raw : null), unread: Boolean(head.timedOut || st.timedOut) };
});

const HEAD_TIME = ["log", "-1", "--format=%ct"];
const CHANGED = ["status", "--porcelain=v1", "-z", "--untracked-files=all"];

/** The last activity from HEAD's commit time (`head`), `git status -z` (`changed`, null when it failed) and `since`. */
function activityOf(dir: string, since: string | null, head: { ok: boolean; out: string }, changed: string | null): string | null {
	const times: number[] = [];
	if (head.ok && head.out) times.push(Number(head.out) * 1000);
	if (changed !== null) {
		const parts = changed.split("\0");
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
/**
 * `blocked` (katy-rpc 1.26.57): its approval card has waited over 2 minutes (approvals.ts, BLOCKED_AFTER_MS); null otherwise.
 * `waiting` (katy-rpc 1.27.5): a busy agent waiting on background work of its own (see WaitRecord), what and since when;
 * null otherwise. `staleWait`: an idle agent whose wait went stale within the last day (the timeout turned it idle).
 */
/**
 * `harness` (goal katy-delegate): what runs in the seat, `native` (katy's own subagent, through the agent hooks) unless
 * katy:delegate bound it to an external harness (`opencode`, `codex`), with that run's background process (`pid`) and
 * run id. `dead`: an external seat whose process is gone: katy:agent <name> --done frees it.
 */
export type RosterEntry = { name: string; busy: boolean; worktree: Assignment | null; activeAt: string | null; started: { description: string; type: string; agentId: string | null; since: string } | null; unplaced: boolean; blocked: { card: string; since: string } | null; waiting: { what: string; since: string } | null; staleWait: StaleWait | null; harness: string; pid: number | null; run: string | null; dead: boolean };

/**
 * The roster with who is busy where, busy names first, the most recently active at the top, then idle ones by name.
 * `full`: every name is busy, so the next subagent katy starts gets none (an app says so rather than show nothing).
 */
export function rosterView(hero: Hero, now = Date.now()): RosterView {
	const names = ensureRoster(hero);
	sweepWaits(hero, now);
	const on = worktreeConfigOn(hero.dir);
	const list = assignments(hero, on);
	return rosterOf(hero, now, names, on, list, (w) => lastActivity(w.path, w.since));
}

/**
 * rosterView, without blocking: the rpc's `agents` (and brij's roster) keep every other call answered while it reads
 * the worktrees, in parallel (at most GIT_CONCURRENCY git processes at once). The same view, with `unread` when a git
 * read failed or timed out. Overlapping calls (and a status's) share their git reads.
 */
export async function rosterViewAsync(hero: Hero, now = Date.now()): Promise<RosterView> {
	const names = ensureRoster(hero);
	sweepWaits(hero, now);
	const { list, on, unread } = await readAssignments(hero);
	// Only the busy names' worktrees are read for their last activity.
	const busy = names.names.map((name) => list.find((a) => a.agent === name) ?? null).filter((w): w is Assignment => Boolean(w && existsSync(w.path)));
	const times = new Map(await Promise.all(busy.map(async (w) => [w, await readActivity(w.path, w.since)] as const)));
	// A timed-out read that could hold an assignment: no name is flagged unplaced, since it may be placed there.
	const uncertain = unread || list.some((a) => a.unread);
	const view = rosterOf(hero, now, names, on, list, (w) => times.get(w)?.at ?? null, uncertain);
	const unknown = new Set([...(unread ? [hero.dir] : []), ...list.filter((a) => a.unread).map((a) => a.path), ...busy.filter((w) => times.get(w)?.unread).map((w) => w.path)]);
	return unknown.size ? { ...view, unread: [...unknown] } : view;
}

/**
 * `unread` (async only): the work trees whose git reads failed or timed out, the hero's main checkout when its worktree list or
 * `extensions.worktreeConfig` did: who works there, or when it was last active, is unknown, not idle.
 */
export type RosterView = { roster: RosterEntry[]; fillers?: { filling: string; label: string; card: string; cardEnded: boolean; since: string; description: string; agentId: string | null }[]; full: boolean; generated: string[]; migrated: string[]; config: string; worktreeConfig: boolean; limit: "hard" | "soft"; unread?: string[] };

/** The roster view from what was read: the roster, whether per-worktree config is on, the assignments and each one's last activity. */
function rosterOf(hero: Hero, now: number, { names, generated, migrated }: { names: string[]; generated: string[]; migrated: string[] }, on: boolean, list: Assignment[], activity: (w: Assignment) => string | null, uncertain = false): RosterView {
	const file = readStartedFile(hero);
	const timeout = waitTimeout(hero.local);
	const held = live(reconciled(file.started), now, holdWait(file.waits, now, timeout));
	const katyDir = join(hero.local, KATY_DIR);
	const blocked = blockedAgents(katyDir, now);
	// Tidy's fillers: each shown as filling for the blocked agent. One whose subagent runs stays until it stops, its card
	// ended or not ("card ended"); one whose subagent never started goes with its card.
	const pending = new Set(pendingApprovals(katyDir, now).map((c) => c.id));
	const fillers = live(readStartedFile(hero).tidyFills, now).filter((f) => f.agentId || pending.has(f.card)).map((f) => ({ filling: f.blocked, label: `filling for ${f.blocked}${pending.has(f.card) ? "" : " (card ended)"}`, card: f.card, cardEnded: !pending.has(f.card), since: f.since, description: f.description, agentId: f.agentId }));
	const seats = readSeats(hero);
	const roster = names.map((name) => {
		const seat = seats.find((s) => s.agent === name) ?? null;
		const running = seat?.pid ? pidAlive(seat.pid) : null;
		const seatView = { harness: seat?.harness ?? "native", pid: seat?.pid ?? null, run: seat?.run ?? null, dead: running === false };
		const w = list.find((a) => a.agent === name) ?? null;
		const r = held.find((each) => each.agent === name) ?? null;
		const start = r ? { description: r.description, type: r.type, agentId: r.agentId, since: r.since } : null;
		const activeAt = w && existsSync(w.path) ? activity(w) : r?.since ?? null;
		const busy = Boolean(w || r);
		// A held subagent's wait is read by its transcript's writes; a placed agent's with no hold by its worktree's activity.
		const wait = r ? waitOn(file.waits, r) : w ? file.waits.find((x) => x.agent === name && x.agentId === null) ?? null : null;
		const act = r?.transcript ? mtime(r.transcript) : activeAt ? Date.parse(activeAt) || null : null;
		// An external seat sleeping on a usage limit waits while its process lives, however long the limit lasts.
		const waiting = busy && wait && (running === true || waitState(wait, now, timeout, act) === "waiting") ? { what: wait.what, since: wait.since } : null;
		const stale = busy ? undefined : file.staleWaits.findLast((s) => s.agent === name && now - (Date.parse(s.at) || 0) < STALE_SHOWN);
		return { name, busy, worktree: w, activeAt, started: start, unplaced: Boolean(!uncertain && r && !w && now - (Date.parse(r.since) || now) > UNPLACED_AFTER), blocked: w || r ? blocked.get(name) ?? null : null, waiting, staleWait: stale ?? null, ...seatView };
	});
	const at = (r: RosterEntry) => (r.activeAt ? Date.parse(r.activeAt) || 0 : 0);
	roster.sort((a, b) => (a.busy !== b.busy ? (a.busy ? -1 : 1) : a.busy && at(a) !== at(b) ? at(b) - at(a) : a.name.localeCompare(b.name)));
	return { roster, ...(fillers.length ? { fillers } : {}), full: roster.every((r) => r.busy), generated, migrated, config: configFile(hero), worktreeConfig: on, limit: rosterLimit(read(configFile(hero))) };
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
	dropWaits(hero, (each) => each.agent === name);
	if (w) unplace(hero, w);
	dropSeat(hero, name);
	return w;
}

// ---- seats any harness takes (goal katy-delegate)
//
// A roster name is a seat: native (katy's own subagent, held by the agent hooks) or bound by katy:delegate to an
// external harness's background run. The external binding is kept in the main checkout's
// `.nosedive/local/katy/seats.json`: the harness, the run's process id and run id; the worktree and feat are the
// seat's ordinary assignment (assign). There is no switching step: any idle seat takes any harness on each run.

/** A seat bound to an external harness's run. `pid`: its background process, null until it started. */
export type SeatRecord = { agent: string; harness: string; pid: number | null; run: string | null; tree: string; feat: string | null; since: string };

export const seatsFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "seats.json");

/** The external seats (none when the file is missing or unreadable). */
export function readSeats(hero: Pick<Hero, "local">): SeatRecord[] {
	const text = read(seatsFile(hero));
	if (!text) return [];
	try {
		const list = (JSON.parse(text) as { seats?: unknown }).seats;
		return Array.isArray(list) ? list.filter((s): s is SeatRecord => Boolean(s) && typeof s.agent === "string" && typeof s.harness === "string") : [];
	} catch {
		return [];
	}
}

/** Changes seats.json under its own lock, written whole through a temp file. */
function withSeats<T>(hero: Pick<Hero, "local">, work: (list: SeatRecord[]) => { list?: SeatRecord[]; result: T }): T {
	const file = seatsFile(hero);
	return withLock(`${file}.lock`, "seats", () => {
		const { list, result } = work(readSeats(hero));
		if (list) {
			mkdirSync(dirname(file), { recursive: true });
			const temp = `${file}.${process.pid}.tmp`;
			writeFileSync(temp, `${JSON.stringify({ seats: list }, null, "\t")}\n`);
			renameBusySync(temp, file);
		}
		return result;
	});
}

/**
 * Whether a process runs. `process.kill(pid, 0)` throws ESRCH for none; EPERM (on Windows, and for another user's
 * process) means it exists. `kill` is injected in tests.
 */
export function pidAlive(pid: number, kill: (pid: number, signal: 0) => unknown = (p, s) => process.kill(p, s)): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** An idle seat for a run: `wanted` when given (it must be on the roster and idle), else the first idle name. */
export function freeSeat(hero: Hero, wanted?: string | null): string {
	const { names } = ensureRoster(hero);
	const busy = busyNames(hero);
	for (const s of readSeats(hero)) busy.add(s.agent);
	if (wanted) {
		if (!names.includes(wanted)) throw new KatyError(`${wanted} isn't on the roster (${names.join(", ")}).`, 404, "missing");
		if (busy.has(wanted)) throw new KatyError(`${wanted} is busy: pick an idle seat (katy:agents), or leave --seat out.`, 409, "busy");
		return wanted;
	}
	const idle = names.find((n) => !busy.has(n));
	if (!idle) throw new KatyError(`Every seat on the roster is busy (${names.join(", ")}): wait for one to free, or have the pilot hire one.`, 409, "roster-full");
	return idle;
}

/** Binds a seat to an external harness's run: its worktree and feat (assign), then its harness and run. */
export function bindSeat(hero: Hero, name: string, tree: string, opts: { harness: string; run: string; feat?: string | null; pid?: number | null }): Assignment {
	const w = assign(hero, name, tree, { feat: opts.feat ?? null });
	const record: SeatRecord = { agent: name, harness: opts.harness, pid: opts.pid ?? null, run: opts.run, tree: w.path, feat: opts.feat ?? null, since: new Date().toISOString() };
	withSeats(hero, (list) => ({ list: [...list.filter((s) => s.agent !== name), record], result: undefined }));
	return w;
}

/** Records the run's background process on its seat (only while the seat still holds that run). */
export function seatPid(hero: Pick<Hero, "local">, name: string, run: string, pid: number): void {
	withSeats(hero, (list) => (list.some((s) => s.agent === name && s.run === run) ? { list: list.map((s) => (s.agent === name && s.run === run ? { ...s, pid } : s)), result: undefined } : { result: undefined }));
}

/** Drops a seat's external binding (release does, so katy:agent <name> --done frees a dead seat too). */
function dropSeat(hero: Pick<Hero, "local">, name: string): void {
	if (!readSeats(hero).some((s) => s.agent === name)) return;
	withSeats(hero, (list) => ({ list: list.filter((s) => s.agent !== name), result: undefined }));
}

/** Frees the seat a run held when its process exits: only while the seat still holds that run. Answers whether it did. */
export function releaseSeat(hero: Hero, name: string, run: string): boolean {
	if (!readSeats(hero).some((s) => s.agent === name && s.run === run)) return false;
	release(hero, name);
	return true;
}

/** The names whose external run's process still lives: their waits never go stale (a usage limit may last hours). */
function liveSeats(hero: Pick<Hero, "local">): Set<string> {
	return new Set(readSeats(hero).filter((s) => s.pid && pidAlive(s.pid)).map((s) => s.agent));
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
export type StartedRecord = { agent: string; session: string; tool: string | null; agentId: string | null; description: string; type: string; since: string; transcript?: string | null; worktree?: string | null; guess?: true };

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
/** A subagent a name was released from (`at`), so a resumed subagent gets the same name back, with its Agent call (`tool`). */
type PastRecord = { agentId: string; agent: string; description: string; type: string; at: string; tool?: string | null };

/** The past record of a hold released at `now`. */
const pastOf = (r: StartedRecord & { agentId: string }, now: number): PastRecord => ({ agentId: r.agentId, agent: r.agent, description: r.description, type: r.type, at: new Date(now).toISOString(), ...(r.tool ? { tool: r.tool } : {}) });

/**
 * How long a released name rests before a new subagent gets it (#179): the old one's report and its task notification
 * still arrive under that name for a while, and a resumed one gets it back meanwhile. Only an order: with no other name
 * idle, the one released longest ago goes, and a name a brief asks for is never held back.
 */
export const REUSE_COOLDOWN = 3 * 60_000;

/**
 * `names` in the order a new subagent takes them: those not released within REUSE_COOLDOWN of `now` first, in roster
 * order, then those still resting, the one released longest ago first.
 */
export function restedFirst(names: readonly string[], past: readonly Pick<PastRecord, "agent" | "at">[], now: number): string[] {
	const released = new Map<string, number>();
	for (const p of past) released.set(p.agent, Math.max(released.get(p.agent) ?? 0, Date.parse(p.at) || 0));
	const resting = (n: string) => now - (released.get(n) ?? -Infinity) < REUSE_COOLDOWN;
	return [...names.filter((n) => !resting(n)), ...names.filter(resting).sort((a, b) => released.get(a)! - released.get(b)!)];
}

/**
 * The holds set right by Claude Code's meta files (#179). A hold bound by a guess (`guess`: agent-brief had neither the
 * subagent's meta file nor its launch result, so parallel starts were bound in call order) whose subagent's meta file,
 * once written, names another Agent call (`toolUseId`) moves that subagent to its own call's hold, with that hold's name
 * and task, unless a subagent known to be that call's holds it already. A guessed subagent it pushes off takes the hold
 * left behind, still a guess; else that hold waits again for its own subagent. A guess its meta file confirms is a
 * guess no more (its flag dropped), so it is never moved or read again. The list unchanged (the same array) when
 * nothing changes.
 *
 * This leans on Claude Code's meta file (`agent-<id>.meta.json`, undocumented): its `toolUseId`, written just after
 * SubagentStart's hooks. Should it change or go, guesses simply stay as bound (call order, as before #179); should
 * SubagentStart ever carry the Agent call's `tool_use_id`, agent-brief would match on it and nothing would be a guess.
 */
export function reconciled(list: StartedRecord[], metaOf: (r: StartedRecord) => SubagentMeta | null = (r) => subagentMeta(r.transcript)): StartedRecord[] {
	const at = new Map(list.flatMap((r, i) => (r.tool ? [[r.tool, i] as const] : [])));
	const moves = new Map<number, number>();
	const taken = new Set<number>();
	// Each guess's own Agent call, as its meta file says (null: not written yet).
	const owns = list.map((r) => (r.guess && r.agentId && r.transcript ? metaOf(r)?.toolUseId ?? null : null));
	const confirmed = new Set(list.flatMap((r, i) => (owns[i] && owns[i] === r.tool ? [i] : [])));
	list.forEach((r, i) => {
		const own = owns[i];
		const j = own && own !== r.tool ? at.get(own) : undefined;
		if (j === undefined || taken.has(j) || confirmed.has(j) || (list[j]!.agentId && !list[j]!.guess)) return;
		moves.set(i, j);
		taken.add(j);
	});
	if (!moves.size && !confirmed.size) return list;
	const out = list.map((r, i): StartedRecord => {
		if (!confirmed.has(i)) return { ...r };
		const { guess: _, ...rest } = r;
		return rest;
	});
	const bind = (to: number, from: StartedRecord | null, guess: boolean) => {
		const { guess: _, ...rest } = out[to]!;
		out[to] = from ? { ...rest, agentId: from.agentId, transcript: from.transcript ?? null, ...(guess ? { guess: true as const } : {}) } : { ...rest, agentId: null, transcript: null };
	};
	// Pushed off: a guessed subagent on a hold another's meta file claims, that moves nowhere itself.
	const pushed = [...taken].filter((j) => list[j]!.agentId && !moves.has(j)).map((j) => list[j]!);
	const left = [...moves.keys()].filter((i) => !taken.has(i));
	for (const [i, j] of moves) bind(j, list[i]!, false);
	left.forEach((i, k) => bind(i, pushed[k] ?? null, true));
	return out;
}
/**
 * An Agent call a subagent made in katy's session: its subagent starts with katy's session id too, so SubagentStart
 * takes this, in call order, rather than one of katy's holds.
 */
export type NestedCall = { tool: string | null; type: string; since: string };
/**
 * A subagent started in Tidy to fill the slot of a roster agent blocked on an approval card (katy-rpc 1.26.57): at most
 * one per blocked agent. `blocked` is the blocked agent, `tool` its Agent call, `agentId` and `transcript` once it
 * started. Once started, freed when the filler stops or goes quiet, its card decided or not; before, when its card ends
 * (decided or expired).
 */
export type TidyFill = { card: string; blocked: string; tool: string | null; agentId: string | null; since: string; description: string; transcript?: string | null };
/**
 * An agent waiting on background work of its own (katy-rpc 1.27.5): set by its SubagentStop (`by: "stop"`), which carried
 * running background work the subagent started itself (a VM booting, a CI run it watches), or by the agent,
 * `katy:agent <name> --waiting <what>` (`by: "agent"`). `agentId`: the subagent whose hold it is on, null for a name only
 * placed in a worktree (another harness). `stoppedAt`: when the subagent's stop came; before it, the subagent is still
 * finishing its turn, so its own writes don't end the wait. Its hold stays (the name busy, never offered for other work)
 * until its next activity after the stop, its next stop with nothing of its own running (released then), its
 * `--done`, or the waiting timeout (see waitTimeout), which turns it idle with a StaleWait note.
 */
export type WaitRecord = { agent: string; what: string; since: string; by: "stop" | "agent"; agentId: string | null; stoppedAt: string | null };
/** A wait that went stale: past the waiting timeout, its agent was turned idle (`at`). */
export type StaleWait = { agent: string; what: string; since: string; at: string };
export type StartedFile = { started: StartedRecord[]; past: PastRecord[]; nested: NestedCall[]; tidyFills: TidyFill[]; waits: WaitRecord[]; staleWaits: StaleWait[] };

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
/** How long a wait stands with no end before it goes stale and its agent turns idle, unless KATY.md sets it. */
export const DEFAULT_WAIT_TIMEOUT = 30 * 60_000;
/** Writes this soon after a wait began (or its subagent stopped) are its own turn's last ones, not new activity. */
export const WAIT_GRACE = 15_000;
/** The longest `what` a wait takes. */
export const WAIT_WHAT_MAX = 200;
/** How many stale-wait notes are kept, and how long one shows on its idle agent. */
const STALE_KEPT = 20;
export const STALE_SHOWN = 24 * 3_600_000;

/**
 * The waiting timeout the pilot's KATY.md sets, one list item (bold, a colon and case optional), a duration as the idle
 * takeover reads one:
 *
 *     - **Waiting timeout**: 45m
 *
 * No line, `off` or a value katy can't read: DEFAULT_WAIT_TIMEOUT (a wait always ends: a name never stays held for good).
 */
export function parseWaitTimeout(text: string): number {
	const value = setting(text, /waiting timeout/);
	const ms = value === undefined ? undefined : parseDuration(value);
	return ms && ms > 0 ? ms : DEFAULT_WAIT_TIMEOUT;
}

/** The waiting timeout in the pilot's own `.nosedive/local/KATY.md` (parseWaitTimeout). */
export function waitTimeout(local: string): number {
	return parseWaitTimeout(read(join(local, "KATY.md")) ?? "");
}

/**
 * What a wait is now: `over` once its agent was active after it (`activity`, ms: a held subagent's transcript write, else
 * its worktree's last activity; null when unknown) by more than WAIT_GRACE, counted from its stop for a held subagent
 * (before the stop it is finishing its turn); else `stale` once it has stood past `timeoutMs`; else `waiting`.
 */
export function waitState(w: WaitRecord, now: number, timeoutMs: number, activity: number | null): "waiting" | "stale" | "over" {
	const from = Date.parse(w.stoppedAt ?? w.since) || 0;
	const counts = w.agentId === null || w.stoppedAt !== null;
	if (counts && activity !== null && activity > from + WAIT_GRACE) return "over";
	if (now - (Date.parse(w.since) || 0) > timeoutMs) return "stale";
	return "waiting";
}

/** The wait on a hold: its name's, for its subagent or for none (set while the name had no subagent bound). */
const waitOn = (waits: readonly WaitRecord[], r: Pick<StartedRecord, "agent" | "agentId">) => waits.find((w) => w.agent === r.agent && (w.agentId === null || w.agentId === r.agentId)) ?? null;

/** Each hold's wait state (null with no wait), its activity read from its transcript. */
const holdWait = (waits: readonly WaitRecord[], now: number, timeoutMs: number) => (r: StartedRecord) => {
	const w = waitOn(waits, r);
	return w ? waitState(w, now, timeoutMs, r.transcript ? mtime(r.transcript) : null) : null;
};

export const startedFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "started.json");

function readStartedFile(hero: Pick<Hero, "local">): StartedFile {
	const text = read(startedFile(hero));
	try {
		const value = text ? JSON.parse(text) as Partial<StartedFile> : {};
		const started = Array.isArray(value.started) ? value.started.filter((r): r is StartedRecord => Boolean(r) && typeof r.agent === "string" && typeof r.since === "string") : [];
		const past = Array.isArray(value.past) ? value.past.filter((r): r is PastRecord => Boolean(r) && typeof r.agent === "string" && typeof r.agentId === "string") : [];
		const nested = Array.isArray(value.nested) ? value.nested.filter((r): r is NestedCall => Boolean(r) && typeof r.since === "string") : [];
		const tidyFills = Array.isArray(value.tidyFills) ? value.tidyFills.filter((r): r is TidyFill => Boolean(r) && typeof r.card === "string" && typeof r.blocked === "string" && typeof r.since === "string") : [];
		const waits = Array.isArray(value.waits) ? value.waits.filter((r): r is WaitRecord => Boolean(r) && typeof r.agent === "string" && typeof r.what === "string" && typeof r.since === "string").map((r) => ({ ...r, by: r.by === "agent" ? "agent" as const : "stop" as const, agentId: typeof r.agentId === "string" ? r.agentId : null, stoppedAt: typeof r.stoppedAt === "string" ? r.stoppedAt : null })) : [];
		const staleWaits = Array.isArray(value.staleWaits) ? value.staleWaits.filter((r): r is StaleWait => Boolean(r) && typeof r.agent === "string" && typeof r.what === "string" && typeof r.since === "string" && typeof r.at === "string") : [];
		return { started, past, nested, tidyFills, waits, staleWaits };
	} catch {
		return { started: [], past: [], nested: [], tidyFills: [], waits: [], staleWaits: [] };
	}
}

function writeStartedFile(hero: Pick<Hero, "local">, value: StartedFile): void {
	const file = startedFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ started: value.started, past: value.past.slice(-PAST_KEPT), nested: value.nested, ...(value.tidyFills.length ? { tidyFills: value.tidyFills } : {}), ...(value.waits.length ? { waits: value.waits } : {}), ...(value.staleWaits.length ? { staleWaits: value.staleWaits.slice(-STALE_KEPT) } : {}) }, null, "\t")}\n`);
	try {
		renameBusySync(temp, file, { windowMs: STARTED_RENAME_MS });
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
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
 * finished, or whose transcript hasn't been written for IDLE_TTL (its stop never came). A hold whose agent is waiting on
 * background work of its own (`wait`, see WaitRecord) stays, finished or quiet, until its wait goes stale.
 */
const live = <T extends Pick<StartedRecord, "agentId" | "since" | "transcript">>(list: T[], now: number, wait?: (r: T) => "waiting" | "stale" | "over" | null) => list.filter((r) => {
	if (!r.agentId) return now - (Date.parse(r.since) || 0) < UNBOUND_TTL;
	const waiting = wait?.(r) ?? null;
	if (waiting === "waiting") return true;
	if (waiting === "stale") return false;
	if (finishedAgent(r)) return false;
	const at = r.transcript ? mtime(r.transcript) : null;
	return Math.max(at ?? 0, Date.parse(r.since) || 0) > now - IDLE_TTL;
});

/** The names katy's hooks hold now. */
export function started(hero: Pick<Hero, "local">, now = Date.now()): StartedRecord[] {
	const file = readStartedFile(hero);
	return live(reconciled(file.started), now, holdWait(file.waits, now, waitTimeout(hero.local)));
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
export const LOCK_STALE_MS = 3_000;
/**
 * How long a write under the roster lock waits for a busy started.json: well under LOCK_STALE_MS, so the lock is never
 * taken over as stale while its holder still waits to write.
 */
export const STARTED_RENAME_MS = 1_500;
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
 * prunedOff), which is the name's next work. `opts.keep`: holds this call never prunes (a stop deciding its wait, waitAtStop).
 */
export function withStarted<T>(hero: Pick<Hero, "local"> & { dir?: string }, work: (value: StartedFile, now: number, freed: ReadonlyMap<string, number>) => { value?: StartedFile; result: T }, opts: { keep?: (r: StartedRecord) => boolean } = {}): T {
	let off: (readonly [string, number])[] = [];
	const out = withLock(`${startedFile(hero)}.lock`, "roster", () => {
		const now = Date.now();
		const onDisk = readStartedFile(hero);
		// Guessed bindings set right first, so a release, a prune and a resume all see each subagent on its own call's hold.
		const fixed = reconciled(onDisk.started);
		const current = fixed === onDisk.started ? onDisk : { ...onDisk, started: fixed };
		const timeout = waitTimeout(hero.local);
		const held = holdWait(current.waits, now, timeout);
		// A hold `keep` names (a stop deciding its wait) is never pruned by this call.
		const waitOf = (r: StartedRecord) => (opts.keep?.(r) ? "waiting" as const : held(r));
		const kept = live(current.started, now, waitOf);
		const gone = current.started.filter((r) => r.agentId && !kept.includes(r));
		const past = gone.length ? [...current.past.filter((p) => !gone.some((r) => r.agentId === p.agentId)), ...gone.map((r) => pastOf(r as StartedRecord & { agentId: string }, now))] : current.past;
		// A Tidy fill goes as a hold does: its call never started a subagent, or its subagent finished or went quiet.
		const fills = live(current.tidyFills, now);
		// A wait on a hold: gone with it, or once over (its subagent active again); stale, its hold is dropped above and its
		// name taken off its worktree below, with a note. A wait with no hold (a placed name) is sweepWaits's: its activity
		// is its worktree's, read outside this lock.
		const staleAt: (readonly [string, number])[] = [];
		const notes: StaleWait[] = [];
		const waits = current.waits.filter((w) => {
			const hold = current.started.find((r) => r.agentId && waitOn([w], r));
			if (!hold) return w.agentId === null;
			const state = waitOf(hold);
			if (state === "stale") {
				notes.push({ agent: w.agent, what: w.what, since: w.since, at: new Date(now).toISOString() });
				staleAt.push([w.agent, now]);
			}
			return state === "waiting" && kept.includes(hold);
		});
		const pruned = { started: kept, past, nested: current.nested.filter((n) => now - (Date.parse(n.since) || 0) < NESTED_TTL), tidyFills: fills, waits, staleWaits: [...current.staleWaits, ...notes] };
		// Each name freed, with when its subagent was marked finished (no earlier than its hold began).
		const finishedAt = new Map(gone.filter((r) => finishedAgent(r)).map((r) => [r.agent, Math.max(mtime(metaFile(r.transcript!)) ?? 0, Date.parse(r.since) || 0)] as const));
		const { value, result } = work(pruned, now, finishedAt);
		if (value) writeStartedFile(hero, value);
		else if (current !== onDisk || gone.length || fills.length !== current.tidyFills.length || waits.length !== current.waits.length) writeStartedFile(hero, pruned);
		// A stale wait's name is taken off its worktree, as a finished one's is.
		off = [...finishedAt, ...staleAt].filter(([name]) => !(value ?? pruned).started.some((r) => r.agent === name));
		return result;
	});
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
 * Whether a prune that freed a name (its subagent marked finished at `at`, ms) takes it off a worktree it was given at
 * `since`: only one given at or before the finish mark; one given after is the name's next work.
 */
export const prunedOff = (since: string | null, at: number) => (Date.parse(since ?? "") || 0) <= at;

/** Every name busy now: in a worktree (`katy:agent`) or held by katy's hooks. */
export function busyNames(hero: Hero): Set<string> {
	return new Set([...assignments(hero).flatMap((a) => (a.agent ? [a.agent] : [])), ...started(hero).map((r) => r.agent)]);
}

/**
 * The name katy's hooks bound to a subagent (`agent_id`), else the name its stop released while that name is still its
 * own (pastNameOf, judged against the worktree it is placed in now), else null.
 */
export function nameOfAgent(hero: Pick<Hero, "dir" | "local">, agentId: string): string | null {
	const bound = started(hero).find((r) => r.agentId === agentId)?.agent;
	if (bound) return bound;
	const value = readStartedFile(hero);
	const name = pastNameOf(value, agentId);
	if (!name) return null;
	const w = assignments(hero).find((a) => a.agent === name);
	return w ? pastNameOf(value, agentId, w.since) : name;
}

/**
 * The name a released subagent had (its `past` record), while no other has taken it since: no hold names it for another
 * subagent or a new call, no subagent released after it had it, and, when the name is placed (`placedSince`, the
 * placement's time), it was placed since this release (katy's `katy:agent` before the resume), not before it. A
 * subagent resumed after its stop (SendMessage) may run with no SubagentStart, or one that bound nothing: agent-brief
 * gives the name back and its approval cards name it by this one rule (#204).
 */
export function pastNameOf(value: Pick<StartedFile, "started" | "past">, agentId: string, placedSince?: string | null): string | null {
	const past = value.past.findLast((p) => p.agentId === agentId);
	if (!past || value.started.some((r) => r.agent === past.agent && r.agentId !== agentId)) return null;
	if (value.past.findLast((p) => p.agent === past.agent)?.agentId !== agentId) return null;
	if (placedSince !== undefined && (Date.parse(placedSince ?? "") || 0) < (Date.parse(past.at) || Infinity)) return null;
	return past.agent;
}

/** Drops the first hold `match` finds, remembering its subagent for a resume; returns it, or null when none matched. */
export function unhold(hero: Pick<Hero, "local">, match: (r: StartedRecord) => boolean): StartedRecord | null {
	return withStarted(hero, (value, now) => {
		const found = value.started.find(match);
		if (!found) return { result: null };
		const past = found.agentId ? [...value.past.filter((p) => p.agentId !== found.agentId), pastOf(found as StartedRecord & { agentId: string }, now)] : value.past;
		return { value: { ...value, started: value.started.filter((r) => r !== found), past }, result: found };
	});
}

/** Drops the waits `match` finds. */
export function dropWaits(hero: Pick<Hero, "local">, match: (w: WaitRecord) => boolean): void {
	withStarted(hero, (value) => {
		const waits = value.waits.filter((w) => !match(w));
		return waits.length === value.waits.length ? { result: undefined } : { value: { ...value, waits }, result: undefined };
	});
}

/**
 * `katy:agent <name> --waiting <what>`: the agent says it waits on background work of its own ("VM booting", "CI on
 * 1c4dcf6"), so the roster shows it waiting, never idle, and find work never offers it. The name must be on the roster
 * and busy (held by katy's hooks, or placed in a worktree): `idle` otherwise. `what` is one line, at most WAIT_WHAT_MAX
 * characters. A wait it had is replaced. Its next activity ends it (for a held subagent, activity after its stop).
 */
export function markWaiting(hero: Hero, name: string, what: string): WaitRecord {
	const { names } = ensureRoster(hero);
	if (!names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}).`, 404, "missing");
	const text = what.trim();
	if (!text || /[\u0000-\u001f\u007f]/.test(text)) throw new KatyError("--waiting takes what the agent waits on, on one line (\"CI on 1c4dcf6\").", 400, "invalid");
	if (text.length > WAIT_WHAT_MAX) throw new KatyError(`--waiting takes at most ${WAIT_WHAT_MAX} characters, not ${text.length}.`, 400, "invalid");
	const placed = assignments(hero).some((a) => a.agent === name);
	return withStarted(hero, (value, now) => {
		const hold = value.started.find((r) => r.agent === name);
		if (!hold && !placed) throw new KatyError(`${name} isn't busy, so it has nothing to wait on: it waits only while it holds a worktree (katy:agent ${name} --worktree) or runs as katy's subagent.`, 409, "idle");
		const wait: WaitRecord = { agent: name, what: text, since: new Date(now).toISOString(), by: "agent", agentId: hold?.agentId ?? null, stoppedAt: null };
		return { value: { ...value, waits: [...value.waits.filter((w) => w.agent !== name), wait] }, result: wait };
	});
}

/**
 * A subagent's stop with background work of its own still running (katy:hook agent-stop): its hold stays, waiting, rather
 * than released. The hold is the one bound to `agentId`, else the untaken hold of its Agent call (`tool`, bound now).
 * Decided under started.json's lock before its prune can drop the hold, so a meta file Claude Code marked finished
 * before this stop never releases the name or its worktree first. `what` names the work; a wait the agent set itself
 * keeps its own `what` and `since`. Null, with nothing kept, when no hold is this subagent's.
 */
export function waitAtStop(hero: Pick<Hero, "local"> & { dir?: string }, stopping: { agentId: string; tool: string | null; transcript: string | null }, what: string): WaitRecord | null {
	return withStarted<WaitRecord | null>(hero, (value, now) => {
		const at = new Date(now).toISOString();
		const bound = value.started.find((r) => r.agentId === stopping.agentId);
		const hold = bound ?? (stopping.tool ? value.started.find((r) => r.tool === stopping.tool && !r.agentId) : undefined);
		if (!hold) return { result: null };
		const taken: StartedRecord = { ...hold, agentId: stopping.agentId, transcript: hold.transcript ?? stopping.transcript };
		const started = value.started.map((r) => (r === hold ? taken : r));
		const own = value.waits.find((w) => w.agent === hold.agent && (w.agentId === null || w.agentId === stopping.agentId) && w.by === "agent");
		const wait: WaitRecord = { agent: hold.agent, what: own?.what ?? what, since: own?.since ?? at, by: own ? "agent" : "stop", agentId: stopping.agentId, stoppedAt: at };
		return { value: { ...value, started, waits: [...value.waits.filter((w) => w.agent !== hold.agent), wait] }, result: wait };
	}, { keep: (r) => r.agentId === stopping.agentId });
}

/**
 * The names waiting now (read only), each with its wait, judged as katy:agents judges it: a held subagent's by its
 * transcript, a placed name's by its worktree's last activity (read only for such a wait), so find work never says an
 * agent waits once katy:agents shows it active again.
 */
export function waitingNow(hero: Pick<Hero, "dir" | "local">, now = Date.now()): Map<string, WaitRecord> {
	const file = readStartedFile(hero);
	const timeout = waitTimeout(hero.local);
	const waitOf = holdWait(file.waits, now, timeout);
	const out = new Map<string, WaitRecord>();
	let list: Assignment[] | null = null;
	for (const w of file.waits) {
		const hold = file.started.find((r) => r.agentId && waitOn([w], r));
		let state: ReturnType<typeof waitState> | null = null;
		if (hold) state = waitOf(hold);
		else if (w.agentId === null) {
			list ??= assignments(hero);
			const a = list.find((x) => x.agent === w.agent);
			const at = a && existsSync(a.path) ? lastActivity(a.path, a.since) : null;
			state = waitState(w, now, timeout, at ? Date.parse(at) || null : null);
		}
		if (state === "waiting") out.set(w.agent, w);
	}
	return out;
}

/**
 * Turns idle each agent whose wait went stale, so no view shows it busy: a held one by withStarted's prune (its hold
 * dropped, its worktree released, a note kept), a placed one (no hold) by its worktree's activity, read here outside the
 * lock: active since its wait began, the wait just ends; else its name is taken off the worktree it had then, with a
 * note. Nothing is locked or written while no wait has stood past the timeout. Never fails: a busy lock leaves it for
 * the next read.
 */
export function sweepWaits(hero: Pick<Hero, "dir" | "local">, now = Date.now()): void {
	const file = readStartedFile(hero);
	const timeout = waitTimeout(hero.local);
	let due = file.waits.filter((w) => now - (Date.parse(w.since) || 0) > timeout);
	if (!due.length) return;
	// An external seat's wait lasts as long as its process does.
	const external = liveSeats(hero);
	due = due.filter((w) => !external.has(w.agent));
	if (!due.length) return;
	try {
		const list = assignments(hero);
		const placed = due.filter((w) => w.agentId === null && !file.started.some((r) => r.agentId && waitOn([w], r))).map((w) => {
			const a = list.find((x) => x.agent === w.agent) ?? null;
			const at = a && existsSync(a.path) ? lastActivity(a.path, a.since) : null;
			return { w, a, over: at !== null && Date.parse(at) > (Date.parse(w.since) || 0) + WAIT_GRACE };
		});
		const off: Assignment[] = [];
		withStarted(hero, (value, at) => {
			const notes: StaleWait[] = [];
			const waits = value.waits.filter((w) => {
				const hit = placed.find((p) => p.w.agent === w.agent && p.w.since === w.since && w.agentId === null);
				if (!hit) return true;
				if (!hit.over) {
					notes.push({ agent: w.agent, what: w.what, since: w.since, at: new Date(at).toISOString() });
					if (hit.a) off.push(hit.a);
				}
				return false;
			});
			return waits.length === value.waits.length ? { result: undefined } : { value: { ...value, waits, staleWaits: [...value.staleWaits, ...notes] }, result: undefined };
		});
		// Only the assignment the wait was read against: the same name, work tree and time, so a placement made meanwhile stays.
		if (off.length) {
			const current = assignments(hero);
			for (const a of off) {
				const still = current.find((x) => x.agent === a.agent && resolve(x.path) === resolve(a.path) && x.since === a.since);
				if (still) unplace(hero, still);
			}
		}
	} catch { /* a busy lock or an agents file katy can't read: the next read sweeps */ }
}

/**
 * The names katy's hooks hold for over UNPLACED_AFTER with no worktree yet (read only: no roster is made). `list`: the
 * assignments when the caller has read them already (assignmentsAsync, on the rpc's paths).
 */
export function unplaced(hero: Pick<Hero, "dir" | "local">, now = Date.now(), list: readonly Assignment[] = assignments(hero)): { name: string; description: string; since: string }[] {
	const placed = new Set(list.flatMap((a) => (a.agent ? [a.agent] : [])));
	return started(hero, now).filter((r) => !placed.has(r.agent) && now - (Date.parse(r.since) || now) > UNPLACED_AFTER).map((r) => ({ name: r.agent, description: r.description, since: r.since }));
}

/**
 * unplaced, without blocking, over the shared assignments read. `unknown` when a read that could hold an assignment timed
 * out (the worktree list, `extensions.worktreeConfig` or a worktree's own config): then none is listed, since a name
 * may already be placed there, and katy must not ask an agent to bind a worktree it may have. Ask again later.
 */
export async function unplacedAsync(hero: Pick<Hero, "dir" | "local">, now = Date.now()): Promise<{ list: { name: string; description: string; since: string }[]; unknown: boolean }> {
	// No name held long enough to be unplaced: nothing to list, and nothing a timed-out read could hide, so the
	// assignments (a git call per worktree) aren't read at all.
	if (!started(hero, now).some((r) => now - (Date.parse(r.since) || now) > UNPLACED_AFTER)) return { list: [], unknown: false };
	const read = await readAssignments(hero);
	if (read.unread || read.list.some((a) => a.unread)) return { list: [], unknown: true };
	return { list: unplaced(hero, now, read.list), unknown: false };
}
