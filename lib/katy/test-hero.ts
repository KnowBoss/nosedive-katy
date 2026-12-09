import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Args, Ctx } from "nosedive-core";

/** The env a test's own git commits run with, so they never depend on this machine's git identity (CI has none). */
export const TEST_GIT_ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

/** A throwaway hero for tests: a git repo seeded just enough for katy (a config naming its id and root doc). */
export function makeHero(): string {
	const dir = mkdtempSync(join(tmpdir(), "katy-hero-"));
	const git = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	git("init", "-q", "-b", "main");
	mkdirSync(join(dir, ".nosedive"), { recursive: true });
	mkdirSync(join(dir, "kb"), { recursive: true });
	writeFileSync(join(dir, ".nosedive", "config.yaml"), "id: 01a25325-0000-7000-8000-000000000001\nroots:\n  - kb/root.md\n");
	writeFileSync(join(dir, "kb", "root.md"), "---\nkind: hero\nid: 01a25325-0000-7000-8000-000000000001\nname: testhero\ngist: \"A hero for katy's tests\"\n---\n\n# testhero\n");
	writeFileSync(join(dir, ".gitignore"), ".nosedive/local/\n");
	git("add", "-A");
	git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "seed");
	return dir;
}

/** Runs a usage impl in `cwd` and parses the one JSON line it prints. */
export async function runImpl(impl: (args: Args, ctx: Ctx) => Promise<void>, cwd: string, args: Args = {}) {
	const out: string[] = [];
	const ctx = { cwd, out: (text: string) => void out.push(text), err: () => undefined, stdin: async () => "", capes: [] } as Ctx;
	let failed = false;
	try {
		await impl(args, ctx);
	} catch {
		failed = true;
	}
	if (out.length !== 1) throw new Error(`expected one line, got ${JSON.stringify(out)}`);
	return { json: JSON.parse(out[0]!) as Record<string, any>, failed };
}

/** Says an app (brij unless named) is up in `hero`, as brij's serve.json does: this process's pid, so it stays alive. */
export function startApp(hero: string, name = "brij", port = 47123): string {
	const dir = join(hero, ".nosedive", "local", name);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "serve.json");
	writeFileSync(file, JSON.stringify({ pid: process.pid, port, since: new Date().toISOString() }));
	return file;
}

/** A hero with brij up and katy (s1) connected in hook mode, and shortcuts the action tests share. */
export async function hookedHero() {
	const { runCommand } = await import("./commands.ts");
	const hero = makeHero();
	startApp(hero);
	const cwd = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, cwd);
	const thread = async (id: string) => ((await runCommand("thread", {}, cwd)).threads as { id: string; state: string; new: boolean; checking: boolean }[]).find((one) => one.id === id)!;
	return {
		hero,
		/** The pilot says `text` in a new thread: its id. */
		tell: async (text: string) => (await runCommand("tell", { text, pilot: "dan", via: "brij" }, cwd)).thread as string,
		wait: async () => (await runCommand("wait", { session: "s1", timeout: 0 }, cwd)).inbound as Record<string, any>[],
		thread,
		state: async (id: string) => (await thread(id)).state,
	};
}
