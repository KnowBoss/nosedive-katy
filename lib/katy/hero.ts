import { execFile, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createKatyChannel } from "./channel.ts";
import { GIT_READ_TIMEOUT_MS, gitBin, gitMissing, gitScopeTimeout } from "./gitx.ts";

export { gitBin };

/** The hero katy works for: its main checkout (worktrees share it), its id and the title of its root doc. */
export type Hero = { dir: string; id: string; name: string; title: string | null; local: string };

export function git(cwd: string, ...args: string[]): { ok: boolean; out: string } {
	const res = spawnSync(gitBin(), ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true });
	gitMissing(res.error);
	return { ok: res.status === 0, out: (res.stdout ?? "").trim() };
}

/** At most this many of gitAsync's processes run at once, in this process; the rest wait their turn. */
export const GIT_CONCURRENCY = 8;
let running = 0;
const waiting: (() => void)[] = [];

/** Runs `job` in one of GIT_CONCURRENCY slots: a finished job hands its slot straight to the next one waiting. */
async function inSlot<T>(job: () => Promise<T>): Promise<T> {
	if (running < GIT_CONCURRENCY) running++;
	else await new Promise<void>((resolve) => waiting.push(resolve));
	try {
		return await job();
	} finally {
		const next = waiting.shift();
		if (next) next();
		else running--;
	}
}

/** gitAsync's deadline outside a `withGitTimeout` scope: a hung git is killed then, so it can't hold a slot forever. */
export const GIT_ASYNC_TIMEOUT_MS = GIT_READ_TIMEOUT_MS;

/**
 * gitAsync's answer. `timedOut`: git was killed at its deadline, so a reader must take what it asked as unknown, not as
 * none. `exit`, on a failure: git's exit code, or the spawn's error code (`ENOENT`) when git never ran.
 */
export type GitAsync = { ok: boolean; out: string; raw: string; timedOut?: true; exit?: number | string };

/**
 * Whether a `git config --get` or `--get-regexp` read failed, so what it asked is unknown: it timed out, or git failed
 * with anything but exit 1, which only says no key matched.
 */
export const configUnread = (r: GitAsync): boolean => !r.ok && (Boolean(r.timedOut) || r.exit !== 1);

/**
 * `git` without blocking: the rpc keeps answering while it runs. `out` is trimmed as git()'s is; `raw` is stdout as git
 * wrote it (a porcelain line may start with a space). At most GIT_CONCURRENCY run at once. Past the scope's git
 * deadline, else GIT_ASYNC_TIMEOUT_MS, git is killed and the call is not ok, with `timedOut`. Never prompts.
 */
export function gitAsync(cwd: string, ...args: string[]): Promise<GitAsync> {
	const timeout = gitScopeTimeout() ?? GIT_ASYNC_TIMEOUT_MS;
	return inSlot(() => new Promise((done) => {
		execFile(gitBin(), ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout, killSignal: "SIGKILL", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, stdout) => {
			gitMissing(error);
			const raw = typeof stdout === "string" ? stdout : "";
			// node sets `killed` only when it killed git itself: at the deadline, or past maxBuffer (which says so in its code).
			const e = error as { killed?: boolean; code?: unknown } | null;
			const timedOut = Boolean(e?.killed) && e?.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
			const exit = typeof e?.code === "number" || typeof e?.code === "string" ? e.code : undefined;
			done({ ok: !error, out: raw.trim(), raw, ...(timedOut ? { timedOut: true as const } : {}), ...(error && exit !== undefined && !timedOut ? { exit } : {}) });
		});
	}));
}

const sharing = new Map<string, Promise<unknown>>();

/**
 * Overlapping reads share one run: a call of `read` under `key` while one runs (an rpc answers requests at once, so two
 * apps' status calls overlap) gets that run's answer, a copy of its own, in place of starting another. The scope's git
 * deadline is part of the key, so a call never shares a read held to a deadline other than its own.
 */
export function sharedRead<T>(key: string, read: () => Promise<T>): Promise<T> {
	const k = `${key}\0${gitScopeTimeout() ?? ""}`;
	let run = sharing.get(k) as Promise<T> | undefined;
	if (!run) {
		const started: Promise<T> = Promise.resolve().then(read).finally(() => {
			if (sharing.get(k) === started) sharing.delete(k);
		});
		sharing.set(k, started);
		run = started;
	}
	// Each caller its own copy: one changing its answer never changes another's.
	return run.then((value) => structuredClone(value));
}

/** How many shared reads run now (for tests). */
export const sharedReads = () => sharing.size;

/** How many of gitAsync's processes run now, and how many calls wait for a slot (for tests). */
export const gitSlots = () => ({ running, waiting: waiting.length });

/**
 * A `git config -z --get-regexp` listing as a map: each key (its section and name lowercased, as git compares them; a
 * subsection kept as written) to its last value, as `git config --get` gives it ("" for a key with no value).
 */
export function configMap(z: string): Map<string, string> {
	const map = new Map<string, string>();
	for (const entry of z.split("\0")) {
		if (!entry) continue;
		const at = entry.indexOf("\n");
		const key = at < 0 ? entry : entry.slice(0, at);
		map.set(configKey(key), at < 0 ? "" : entry.slice(at + 1));
	}
	return map;
}

/** A config key as git matches it: section and name lowercased, a subsection between them kept as it is. */
export function configKey(key: string): string {
	const first = key.indexOf(".");
	const last = key.lastIndexOf(".");
	if (first < 0) return key.toLowerCase();
	return `${key.slice(0, first).toLowerCase()}${key.slice(first, last)}${key.slice(last).toLowerCase()}`;
}

/** A key's value in a configMap, as `git config --get <key>` trimmed, or null when unset or empty. */
export const configGet = (map: Map<string, string>, key: string): string | null => map.get(configKey(key))?.trim() || null;

/**
 * A `git config -z --show-scope --show-origin --get-regexp` listing (`<scope>\0<origin>\0<key>\n<value>\0` per entry) as
 * two configMaps: every scope's (`config`, as configMap gives a plain listing, includes followed) and the checkout's own
 * worktree file's alone (`worktree`, as `git config --worktree` lists it while `extensions.worktreeConfig` is on). An
 * entry counts as the worktree's only when `ownFile(origin)` says it came from that file itself: git reports a file the
 * worktree config includes under the worktree scope too, and `--worktree` never followed includes.
 */
export function scopedConfigMaps(z: string, ownFile: (origin: string) => boolean): { config: Map<string, string>; worktree: Map<string, string> } {
	const config = new Map<string, string>();
	const worktree = new Map<string, string>();
	const parts = z.split("\0");
	for (let i = 0; i + 2 < parts.length; i += 3) {
		const scope = parts[i]!;
		const origin = parts[i + 1]!;
		const entry = parts[i + 2]!;
		if (!entry) continue;
		const at = entry.indexOf("\n");
		const key = configKey(at < 0 ? entry : entry.slice(0, at));
		const value = at < 0 ? "" : entry.slice(at + 1);
		config.set(key, value);
		if (scope === "worktree" && ownFile(origin)) worktree.set(key, value);
	}
	return { config, worktree };
}

/** A path with its symlinks resolved, else as given, resolved. */
const real = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
};

/**
 * The checkout's own `config.worktree`: in the git dir its `.git` file points at (a linked worktree), else in its `.git`
 * directory. Null when neither reads.
 */
function worktreeConfigFile(dir: string): string | null {
	const dotGit = join(dir, ".git");
	try {
		if (statSync(dotGit).isDirectory()) return real(join(dotGit, "config.worktree"));
		const gitdir = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
		return gitdir ? real(join(resolve(dir, gitdir), "config.worktree")) : null;
	} catch {
		return null;
	}
}

/**
 * A checkout's `nosedive.*` config, every scope and its own worktree file's, in one git call that overlapping reads share
 * (katy:status's worktree list and the agents' assignments both read each worktree's): empty when none is set (git
 * exits 1), `unread` when git failed otherwise or timed out (configUnread).
 */
export function nosediveConfigAsync(dir: string): Promise<{ config: Map<string, string>; worktree: Map<string, string>; unread: boolean }> {
	return sharedRead(`nosedive-config\0${dir}`, async () => {
		const r = await gitAsync(dir, "config", "-z", "--show-scope", "--show-origin", "--get-regexp", "^nosedive\\.");
		const own = worktreeConfigFile(dir);
		const ownFile = (origin: string) => own !== null && origin.startsWith("file:") && real(origin.slice("file:".length)) === own;
		return { ...(r.ok ? scopedConfigMaps(r.raw, ownFile) : { config: new Map<string, string>(), worktree: new Map<string, string>() }), unread: configUnread(r) };
	});
}

/** `git worktree list --porcelain` in `dir`, without blocking; overlapping reads share one git call. */
export function worktreeListAsync(dir: string): Promise<GitAsync> {
	return sharedRead(`worktree-list\0${dir}`, () => gitAsync(dir, "worktree", "list", "--porcelain"));
}

/** The main checkout of the repo `cwd` is in, so a session in any worktree talks on the one channel. */
export function mainCheckout(cwd: string): string {
	const common = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
	if (!common.ok) throw new KatyHeroError(`${cwd} is not in a git checkout. Run katy from the hero's checkout (or set NOSEDIVE_HERO).`);
	const dir = isAbsolute(common.out) ? common.out : resolve(cwd, common.out);
	if (basename(dir) === ".git") return dirname(dir);
	const top = git(cwd, "rev-parse", "--show-toplevel");
	return top.ok ? top.out : cwd;
}

export class KatyHeroError extends Error {
	readonly code = "no-hero";
	readonly status = 400;
}

/** The front matter value `key` of a markdown doc, unquoted. */
export function frontMatter(text: string, key: string): string | null {
	const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
	const line = new RegExp(`^${key}:\\s*(.*)$`, "m").exec(head)?.[1]?.trim();
	if (!line) return null;
	return line.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}

/** A doc's id and name (`name:`, else its id) from its text, when it is one: front matter naming that id. */
export function docOfText(text: string | null, id: string): { id: string; name: string } | null {
	if (text === null || frontMatter(text, "id")?.toLowerCase() !== id) return null;
	return { id, name: frontMatter(text, "name") || id };
}

/** Where katy starts looking for the hero: NOSEDIVE_HERO when it names a directory that exists, else `cwd`. */
export function heroStart(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
	return env.NOSEDIVE_HERO && existsSync(env.NOSEDIVE_HERO) ? env.NOSEDIVE_HERO : cwd;
}

export function findHero(cwd: string, env: NodeJS.ProcessEnv = process.env): Hero {
	const dir = mainCheckout(heroStart(cwd, env));
	const config = join(dir, ".nosedive", "config.yaml");
	if (!existsSync(config)) throw new KatyHeroError(`${dir} is not seeded with nosedive (no .nosedive/config.yaml).`);
	const text = readFileSync(config, "utf8");
	const id = /^id:\s*(\S+)/m.exec(text)?.[1];
	if (!id) throw new KatyHeroError(`${config} names no id.`);
	const root = /^roots:\s*\r?\n\s*-\s*(\S+)/m.exec(text)?.[1];
	let title: string | null = null;
	let name = basename(dir);
	if (root && existsSync(join(dir, root))) {
		const doc = readFileSync(join(dir, root), "utf8");
		title = frontMatter(doc, "gist") ?? /^#\s+(.+)$/m.exec(doc)?.[1] ?? null;
		name = frontMatter(doc, "name") ?? name;
	}
	return { dir, id, name, title, local: join(dir, ".nosedive", "local") };
}

export function heroChannel(hero: Hero, now?: () => number, key?: unknown, gate?: () => Promise<void>) {
	return createKatyChannel(hero.local, { host: hostname(), ...(now ? { now } : {}), ...(key !== undefined ? { key } : {}), ...(gate ? { gate } : {}) });
}

/** Where nosedive keeps the pilot's things outside any repo. */
export function nosediveHome(env: NodeJS.ProcessEnv = process.env): string {
	return env.NOSEDIVE_USER_DIR || join(homedir(), ".nosedive");
}

/** The repos this hero has docked, by folder name. */
export function docks(hero: Hero, env: NodeJS.ProcessEnv = process.env): string[] {
	const dir = join(nosediveHome(env), "docks", hero.id);
	try {
		return readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
	} catch {
		return [];
	}
}
