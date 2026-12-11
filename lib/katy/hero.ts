import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { createKatyChannel } from "./channel.ts";

/** The hero katy works for: its main checkout (worktrees share it), its id and the title of its root doc. */
export type Hero = { dir: string; id: string; name: string; title: string | null; local: string };

export function git(cwd: string, ...args: string[]): { ok: boolean; out: string } {
	const res = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true });
	return { ok: res.status === 0, out: (res.stdout ?? "").trim() };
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

/** Where a hero keeps its docs by id: its kb, and the kinds and repos under .nosedive. */
export const DOC_DIRS = ["kb", ".nosedive/kinds", ".nosedive/repos"] as const;

/** A doc's id and name (`name:`, else its id) from its text, when it is one: front matter naming that id. */
export function docOfText(text: string | null, id: string): { id: string; name: string } | null {
	if (text === null || frontMatter(text, "id")?.toLowerCase() !== id) return null;
	return { id, name: frontMatter(text, "name") || id };
}

/** A doc the hero's checkout holds by its id (a quid), in any of DOC_DIRS, with its current name; null when none does. */
export function heroDoc(dir: string, id: string): { id: string; name: string } | null {
	const quid = id.trim().toLowerCase();
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(quid)) return null;
	for (const sub of DOC_DIRS) {
		let text: string | null = null;
		try {
			text = readFileSync(join(dir, sub, `${quid}.md`), "utf8");
		} catch {
			continue;
		}
		const doc = docOfText(text, quid);
		if (doc) return doc;
	}
	return null;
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
