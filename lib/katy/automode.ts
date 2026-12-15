import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { KatyError } from "./channel.ts";

/**
 * A hero's autoMode, installed into the user's Claude Code settings. Claude Code reads `autoMode` only from a user's
 * settings file (or managed settings), never from a project's, so a hero commits one source, `.claude/automode.json`, and
 * katy puts it where Claude Code looks. Only the `autoMode` key is ever read or written: the file's other keys may hold
 * secrets (an `apiKeyHelper`, say), so none is parsed into an answer, a message or a log line.
 */
export const AUTOMODE_KEYS = ["environment", "allow", "soft_deny", "hard_deny"] as const;
export type AutoMode = Partial<Record<(typeof AUTOMODE_KEYS)[number], string[]>>;

export const AUTOMODE_SOURCE = join(".claude", "automode.json");

/** The hero's source file for a checkout. */
export const automodeSourceFile = (heroDir: string): string => join(heroDir, AUTOMODE_SOURCE);

/** Claude Code's user settings file: `$CLAUDE_CONFIG_DIR/settings.json` when set, else `~/.claude/settings.json`. */
export function claudeSettingsFile(env: NodeJS.ProcessEnv = process.env, home?: string): string {
	const configDir = env.CLAUDE_CONFIG_DIR?.trim();
	return configDir ? join(configDir, "settings.json") : join(home ?? env.HOME ?? homedir(), ".claude", "settings.json");
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isAutoModeKey = (key: string): boolean => (AUTOMODE_KEYS as readonly string[]).includes(key);

/** The source's keys in AUTOMODE_KEYS' order. */
const keysOf = (source: AutoMode): string[] => AUTOMODE_KEYS.filter((key) => Object.hasOwn(source, key));

/** Why a value is no autoMode source, or null: an object whose only keys are the four, each an array of strings. */
export function autoModeProblem(value: unknown): string | null {
	if (!isObject(value)) return "it isn't a JSON object";
	const extra = Object.keys(value).filter((key) => !isAutoModeKey(key));
	if (extra.length) return `it has keys other than ${AUTOMODE_KEYS.join(", ")}: ${extra.join(", ")}`;
	for (const [key, entries] of Object.entries(value)) {
		if (!Array.isArray(entries) || entries.some((entry) => typeof entry !== "string")) return `${key} isn't an array of strings`;
	}
	return null;
}

/**
 * A JSON.parse error, told without the file's text. V8 quotes the text around some errors (`Unexpected token 'x', "{"apiKeyHelper": …" is
 * not valid JSON`), and a settings file may hold secrets, so only a message that quotes none of it is kept as it is.
 */
export function parseErrorOf(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	if (/^[^"]* in JSON at position \d+( \(line \d+ column \d+\))?$/.test(message) || message === "Unexpected end of JSON input") return message;
	return "an unexpected token (its text isn't shown: the file may hold secrets)";
}

/** The hero's autoMode source, validated; `missing` when the hero commits none, `invalid` when it isn't an autoMode. */
export function readAutoModeSource(heroDir: string): AutoMode {
	const file = automodeSourceFile(heroDir);
	if (!existsSync(file)) throw new KatyError(`The hero has no ${AUTOMODE_SOURCE} (looked in ${file}).`, 404, "missing");
	let value: unknown;
	try {
		value = JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		throw new KatyError(`${file} isn't valid JSON: ${(error as Error).message}. Nothing changed.`, 400, "invalid");
	}
	const problem = autoModeProblem(value);
	if (problem) throw new KatyError(`${file} isn't an autoMode: ${problem}. Nothing changed.`, 400, "invalid");
	return value as AutoMode;
}

const sameList = (a: unknown, b: unknown): boolean => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((entry, i) => entry === b[i]);

/** Whether the settings' autoMode is the source's: the same keys, the same lists in the same order (`$defaults` where it sits). */
export function sameAutoMode(have: unknown, source: AutoMode): boolean {
	if (!isObject(have)) return false;
	const keys = keysOf(source);
	return Object.keys(have).length === keys.length && keys.every((key) => Object.hasOwn(have, key) && sameList(have[key], source[key as keyof AutoMode]));
}

/** A settings file katy can't use: `error` is a whole clause after the file's name, never quoting its text. */
type Settings = { state: "absent" } | { state: "invalid"; error: string } | { state: "ok"; value: Record<string, unknown>; text: string };

/** A symlink whose target doesn't exist: renaming over it would replace a dotfiles manager's link with a plain file. */
function danglingLink(file: string): string | null {
	try {
		return lstatSync(file).isSymbolicLink() && !existsSync(file) ? readlinkSync(file) : null;
	} catch {
		return null;
	}
}

function readSettings(file: string): Settings {
	const dangling = danglingLink(file);
	if (dangling !== null) return { state: "invalid", error: `is a symlink to ${dangling}, which doesn't exist` };
	if (!existsSync(file)) return { state: "absent" };
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		return { state: "invalid", error: `can't be read (${(error as NodeJS.ErrnoException).code ?? "an error"})` };
	}
	try {
		const value: unknown = JSON.parse(text);
		return isObject(value) ? { state: "ok", value, text } : { state: "invalid", error: "isn't a JSON object" };
	} catch (error) {
		return { state: "invalid", error: `isn't valid JSON: ${parseErrorOf(error)}` };
	}
}

const WS = new Set([" ", "\t", "\n", "\r"]);
const skipWs = (text: string, i: number): number => {
	while (WS.has(text[i])) i++;
	return i;
};
const skipString = (text: string, i: number): number => {
	for (i++; text[i] !== '"'; i++) if (text[i] === "\\") i++;
	return i + 1;
};
/** The end of the JSON value at `i` in text that parses. */
function skipValue(text: string, i: number): number {
	if (text[i] === '"') return skipString(text, i);
	if (text[i] === "{" || text[i] === "[") {
		for (let depth = 0; ; ) {
			const c = text[i];
			if (c === '"') {
				i = skipString(text, i);
				continue;
			}
			if (c === "{" || c === "[") depth++;
			else if ((c === "}" || c === "]") && --depth === 0) return i + 1;
			i++;
		}
	}
	while (i < text.length && !WS.has(text[i]) && !",]}".includes(text[i])) i++;
	return i;
}

/**
 * The settings text with its top-level `autoMode` set to the source, every other byte as it was: other keys keep their
 * order, spacing and number digits (JSON.parse would round a big integer; this never re-serializes one). An existing
 * autoMode (the last, as JSON.parse reads it) is replaced in place; else it is added after the last key, laid out as
 * that key is. `text` must parse to a JSON object.
 */
export function spliceAutoMode(text: string, source: AutoMode): string {
	const open = skipWs(text, 0);
	const members: { keyStart: number; keyEnd: number; valueStart: number; valueEnd: number; key: string }[] = [];
	let close = skipWs(text, open + 1);
	while (text[close] !== "}") {
		const keyEnd = skipString(text, close);
		const valueStart = skipWs(text, skipWs(text, keyEnd) + 1);
		const valueEnd = skipValue(text, valueStart);
		members.push({ keyStart: close, keyEnd, valueStart, valueEnd, key: JSON.parse(text.slice(close, keyEnd)) as string });
		close = skipWs(text, valueEnd);
		if (text[close] === ",") close = skipWs(text, close + 1);
	}
	const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? "  ";
	// The file's own line ending (its first): a CRLF file stays CRLF.
	const eol = /\r?\n/.exec(text)?.[0] ?? "\n";
	const pretty = (value: unknown): string => JSON.stringify(value, null, unit).replace(/\n/g, eol);
	// An empty object takes the autoMode as a new file would.
	if (!members.length) return `${text.slice(0, open)}${pretty({ autoMode: source })}${text.slice(close + 1)}`;
	const multiline = text.slice(open, close).includes("\n");
	const indentAt = (at: number): string => {
		const prefix = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
		return /^[ \t]*$/.test(prefix) ? prefix : unit;
	};
	const render = (indent: string): string => (multiline ? JSON.stringify(source, null, unit).replace(/\n/g, `${eol}${indent}`) : JSON.stringify(source));
	const found = members.findLast((member) => member.key === "autoMode");
	if (found) return `${text.slice(0, found.valueStart)}${render(indentAt(found.keyStart))}${text.slice(found.valueEnd)}`;
	const last = members[members.length - 1];
	const before = members[members.length - 2];
	const indent = indentAt(last.keyStart);
	// Laid out as the last key is: the separator before it (`,\n\t`, `, `, `,`) and its own `": "`.
	const separator = before ? text.slice(before.valueEnd, last.keyStart) : multiline ? `,${eol}${indent}` : ",";
	return `${text.slice(0, last.valueEnd)}${separator}"autoMode"${text.slice(last.keyEnd, last.valueStart)}${render(indent)}${text.slice(last.valueEnd)}`;
}

export type AutoModeDrift = { status: "ok" | "missing" | "outdated" | "unknown"; file: string; detail: string };

/**
 * Read only: whether the user's settings hold the hero's autoMode (`ok`), lack one (`missing`) or hold another
 * (`outdated`); `unknown` when katy can't tell, because the hero's source or the settings file can't be used (it doesn't
 * parse, can't be read, or is a dangling symlink): the detail names which, and the install would refuse it too.
 */
export function autoModeDrift(heroDir: string, env: NodeJS.ProcessEnv = process.env, home?: string): AutoModeDrift {
	const file = claudeSettingsFile(env, home);
	if (!existsSync(automodeSourceFile(heroDir))) return { status: "ok", file, detail: `the hero commits no ${AUTOMODE_SOURCE}` };
	let source: AutoMode;
	try {
		source = readAutoModeSource(heroDir);
	} catch (error) {
		return { status: "unknown", file, detail: (error as Error).message };
	}
	const settings = readSettings(file);
	if (settings.state === "absent") return { status: "missing", file, detail: `${file} doesn't exist` };
	if (settings.state === "invalid") return { status: "unknown", file, detail: `${file} ${settings.error}` };
	if (!("autoMode" in settings.value)) return { status: "missing", file, detail: `${file} has no autoMode` };
	return sameAutoMode(settings.value.autoMode, source)
		? { status: "ok", file, detail: `${file} holds the hero's ${AUTOMODE_SOURCE}` }
		: { status: "outdated", file, detail: `the autoMode in ${file} differs from the hero's ${AUTOMODE_SOURCE}` };
}

export type AutoModeKeys = { added: string[]; changed: string[]; removed: string[]; unchanged: string[] };

function diffKeys(have: unknown, source: AutoMode): AutoModeKeys {
	const was = isObject(have) ? have : {};
	const wanted = keysOf(source);
	const keys: AutoModeKeys = { added: [], changed: [], removed: Object.keys(was).filter((key) => !wanted.includes(key)), unchanged: [] };
	for (const key of wanted) (!Object.hasOwn(was, key) ? keys.added : sameList(was[key], source[key as keyof AutoMode]) ? keys.unchanged : keys.changed).push(key);
	return keys;
}

export type AutoModeInstall = {
	file: string;
	/** Whether the settings file changed (or, with `dryRun`, would). */
	changed: boolean;
	dryRun: boolean;
	/** What of the autoMode's keys is added, changed, removed (in the settings, not the source) or unchanged. */
	keys: AutoModeKeys;
	/** The backup made before the write, beside the settings path as named (a symlink's, not its target's); null when none was needed (nothing changed, a dry run, a file that didn't exist). */
	backup: string | null;
	/** Claude Code reads its settings at start: a running session needs a restart to see a change. */
	restart: boolean;
	note: string;
};

/** The file calls the install makes, replaceable so a test can fail the write or know the temp file's random part. */
export type AutoModeIo = { rename?: (from: string, to: string) => void; now?: () => Date; random?: () => string };

const stamp = (date: Date): string => date.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");

/** Copies `file` to `<at>.bak-<stamp>`, never over an existing backup (`COPYFILE_EXCL`): a second one that second takes `-1`, `-2`... */
export function backupOf(file: string, now: Date, at = file): string {
	for (let n = 0; ; n++) {
		const path = `${at}.bak-${stamp(now)}${n ? `-${n}` : ""}`;
		try {
			copyFileSync(file, path, constants.COPYFILE_EXCL);
			return path;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
	}
}

/** Runs `step`, turning a raw fs error into a KatyError that names paths and the error's code only, never a file's text. */
function attempt<T>(step: () => T, message: (code: string) => string): T {
	try {
		return step();
	} catch (error) {
		throw new KatyError(message((error as NodeJS.ErrnoException).code ?? "an error"), 500, "write-failed");
	}
}

/**
 * Sets the user's `autoMode` to the hero's source, touching no other key. Refuses (`invalid`) a source that isn't an
 * autoMode and (`invalid-settings`) a settings file that doesn't parse, naming the parse error, leaving it as it is. Backs
 * the file up beside it first, writes a temp file in the same directory and renames it over, then reads it back: a file
 * that fails the check is replaced by the backup. A file another writer changed since it was read is left alone (`changed`).
 * Idempotent: nothing to change means no write and no backup.
 */
export function installAutoMode(heroDir: string, options: { env?: NodeJS.ProcessEnv; home?: string; dryRun?: boolean; io?: AutoModeIo } = {}): AutoModeInstall {
	const dryRun = options.dryRun === true;
	const source = readAutoModeSource(heroDir);
	const named = claudeSettingsFile(options.env ?? process.env, options.home);
	// A settings file that is a symlink (a dotfiles manager's) is written where it points: the rename must not replace the
	// link. Its backup stays beside the link, out of the dotfiles tree the link points into; a dangling link is refused.
	const settings = readSettings(named);
	if (settings.state === "invalid") throw new KatyError(`${named} ${settings.error}. Fix it by hand; katy changed nothing.`, 400, "invalid-settings");
	const file = settings.state === "ok" ? attempt(() => realpathSync(named), (code) => `Resolving ${named} failed (${code}); katy changed nothing.`) : named;
	const existing = settings.state === "ok" ? settings.value : {};
	const keys = diffKeys(existing.autoMode, source);
	const changed = !sameAutoMode(existing.autoMode, source);
	const done = (backup: string | null): AutoModeInstall => ({
		file, changed, dryRun, keys, backup, restart: changed && !dryRun,
		note: !changed ? "autoMode was already the hero's: nothing written, no backup" : dryRun ? "dry run: nothing written" : "restart Claude Code (a running session keeps the settings it started with) to use the new autoMode",
	});
	if (!changed || dryRun) return done(null);

	const now = (options.io?.now ?? (() => new Date()))();
	const original = settings.state === "ok" ? settings.text : null;
	const backup = original === null ? null : attempt(() => backupOf(file, now, named), (code) => `Backing up ${file} beside ${named} failed (${code}); katy changed nothing.`);
	const restore = () => {
		if (backup) {
			if (!existsSync(file) || readFileSync(file, "utf8") !== original) copyFileSync(backup, file);
		} else rmSync(file, { force: true });
	};
	// Only the autoMode's own text changes: every other byte (layout, key order, a big integer's digits) stays as it was.
	const nextText = original === null ? `${JSON.stringify({ autoMode: source }, null, "  ")}\n` : spliceAutoMode(original, source);
	mkdirSync(dirname(file), { recursive: true });
	// A random part keeps two writes in one process and millisecond apart; `wx` still refuses a name that's taken.
	const tmp = join(dirname(file), `.${basename(file)}.tmp-${process.pid}-${now.getTime()}-${(options.io?.random ?? (() => randomBytes(6).toString("hex")))()}`);
	try {
		// The new file keeps the old one's mode (settings may hold secrets), else owner only; `wx` never follows a planted file.
		const mode = original === null ? 0o600 : statSync(file).mode & 0o777;
		writeFileSync(tmp, nextText, { mode, flag: "wx" });
		chmodSync(tmp, mode);
		const fd = openSync(tmp, "r");
		try {
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
	} catch (error) {
		rmSync(tmp, { force: true });
		if (backup) rmSync(backup, { force: true });
		throw new KatyError(`Writing ${file} failed (${(error as Error).message}); it is as it was.`, 500, "write-failed");
	}
	// Another writer (Claude Code itself, say) changed the file since it was read: renaming over it would lose that change.
	const current = existsSync(file) ? readFileSync(file, "utf8") : null;
	if (current !== original) {
		rmSync(tmp, { force: true });
		if (backup) rmSync(backup, { force: true });
		throw new KatyError(`${file} changed while katy was installing the autoMode; katy left it as it is. Run it again.`, 409, "changed");
	}
	try {
		(options.io?.rename ?? renameSync)(tmp, file);
	} catch (error) {
		rmSync(tmp, { force: true });
		restore();
		throw new KatyError(`Writing ${file} failed (${(error as Error).message}); ${backup ? `restored from ${backup}` : "nothing was there before, so nothing is left"}.`, 500, "write-failed");
	}
	// Read back: the exact text meant (so no other byte, and no number's digits, changed), which parses to the source's autoMode.
	const after = readSettings(file);
	const others = (value: Record<string, unknown>) => JSON.stringify(Object.entries(value).filter(([key]) => key !== "autoMode"));
	if (after.state !== "ok" || after.text !== nextText || !sameAutoMode(after.value.autoMode, source) || others(after.value) !== others(existing)) {
		restore();
		throw new KatyError(`${file} didn't read back as expected after the write; ${backup ? `restored from ${backup}` : "removed it"}.`, 500, "verify-failed");
	}
	return done(backup);
}
