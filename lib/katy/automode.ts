import { chmodSync, closeSync, constants, copyFileSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

type Settings = { state: "absent" } | { state: "invalid"; error: string } | { state: "ok"; value: Record<string, unknown>; text: string };

function readSettings(file: string): Settings {
	if (!existsSync(file)) return { state: "absent" };
	const text = readFileSync(file, "utf8");
	try {
		const value: unknown = JSON.parse(text);
		return isObject(value) ? { state: "ok", value, text } : { state: "invalid", error: "it isn't a JSON object" };
	} catch (error) {
		return { state: "invalid", error: parseErrorOf(error) };
	}
}

export type AutoModeDrift = { status: "ok" | "missing" | "outdated" | "unknown"; file: string; detail: string };

/** Read only: whether the user's settings hold the hero's autoMode (`ok`), lack one (`missing`) or hold another (`outdated`). */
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
	if (settings.state === "invalid") return { status: "unknown", file, detail: `${file} isn't valid JSON: ${settings.error}` };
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
	/** The backup made before the write; null when none was needed (nothing changed, a dry run, a file that didn't exist). */
	backup: string | null;
	/** Claude Code reads its settings at start: a running session needs a restart to see a change. */
	restart: boolean;
	note: string;
};

/** The file calls the install makes, replaceable so a test can fail the write. */
export type AutoModeIo = { rename?: (from: string, to: string) => void; now?: () => Date };

const stamp = (date: Date): string => date.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");

function backupOf(file: string, now: Date): string {
	for (let n = 0; ; n++) {
		const path = `${file}.bak-${stamp(now)}${n ? `-${n}` : ""}`;
		try {
			copyFileSync(file, path, constants.COPYFILE_EXCL);
			return path;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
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
	let file = claudeSettingsFile(options.env ?? process.env, options.home);
	// A settings file that is a symlink (a dotfiles manager's) is written where it points: the rename must not replace the link.
	if (existsSync(file)) file = realpathSync(file);
	const settings = readSettings(file);
	if (settings.state === "invalid") throw new KatyError(`${file} isn't valid JSON: ${settings.error}. Fix it by hand; katy changed nothing.`, 400, "invalid-settings");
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
	const backup = original === null ? null : backupOf(file, now);
	const restore = () => {
		if (backup) {
			if (!existsSync(file) || readFileSync(file, "utf8") !== original) copyFileSync(backup, file);
		} else rmSync(file, { force: true });
	};
	const indent = original === null ? "  " : /\n([ \t]+)\S/.exec(original)?.[1] ?? "  ";
	const next = { ...existing, autoMode: source };
	mkdirSync(dirname(file), { recursive: true });
	const tmp = join(dirname(file), `.${basename(file)}.tmp-${process.pid}-${now.getTime()}`);
	try {
		// The new file keeps the old one's mode (settings may hold secrets), else owner only; `wx` never follows a planted file.
		const mode = original === null ? 0o600 : statSync(file).mode & 0o777;
		writeFileSync(tmp, `${JSON.stringify(next, null, indent)}\n`, { mode, flag: "wx" });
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
	const after = readSettings(file);
	const others = (value: Record<string, unknown>) => JSON.stringify(Object.entries(value).filter(([key]) => key !== "autoMode"));
	if (after.state !== "ok" || !sameAutoMode(after.value.autoMode, source) || others(after.value) !== others(existing)) {
		restore();
		throw new KatyError(`${file} didn't read back as expected after the write; ${backup ? `restored from ${backup}` : "removed it"}.`, 500, "verify-failed");
	}
	return done(backup);
}
