import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "node:test";
import type { Args, Ctx } from "nosedive-core";
import { hashToken, mintToken } from "./guard.ts";
import { findHero } from "./hero.ts";

/**
 * Every test process gets its own nosedive user dir (session keys, docks), never the real ~/.nosedive, and katy's session
 * secret as a harness would keep it in the session's environment: an in-process `connect` adopts it, and the CLI
 * processes a test spawns inherit it.
 */
if (!process.env.NOSEDIVE_USER_DIR) {
	const home = mkdtempSync(join(tmpdir(), "katy-user-"));
	process.env.NOSEDIVE_USER_DIR = home;
	process.on("exit", () => rmSync(home, { recursive: true, force: true }));
}
export const TEST_SECRET = "katy-test-secret-0123456789abcdefghijklmnopqrstuv";
process.env.KATY_SECRET ??= TEST_SECRET;

/** The temp dirs the running test made: removed after it, and whatever is left when the process exits. */
const made: string[] = [];
const removeMade = () => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
};
afterEach(removeMade);
process.on("exit", removeMade);

/** A temp dir (`<prefix>XXXXXX` in the OS temp dir) removed after the test that made it. */
export function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	made.push(dir);
	return dir;
}

/** A throwaway hero for tests, removed after the test: a git repo seeded just enough for katy (a config naming its id and root doc). */
export function makeHero(): string {
	const dir = tempDir("katy-hero-");
	const git = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	git("init", "-q", "-b", "main");
	mkdirSync(join(dir, ".nosedive"), { recursive: true });
	mkdirSync(join(dir, "kb"), { recursive: true });
	writeFileSync(join(dir, ".nosedive", "config.yaml"), "id: 01a25325-0000-7000-8000-000000000001\nroots:\n  - kb/01a25325-0000-7000-8000-000000000001.md\n");
	writeFileSync(join(dir, "kb", "01a25325-0000-7000-8000-000000000001.md"), "---\nkind: hero\nid: 01a25325-0000-7000-8000-000000000001\nname: testhero\ngist: \"A hero for katy's tests\"\n---\n\n# testhero\n");
	writeFileSync(join(dir, ".gitignore"), ".nosedive/local/\n");
	// A roster the hook-channel rows name (katy:agents makes one when missing).
	mkdirSync(join(dir, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(dir, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-stone]\n");
	git("add", "-A");
	git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "seed");
	return dir;
}

/**
 * A token as a running named katy:rpc issues one, recorded in `hero` with this process's pid: what an app's other
 * processes pass as KATY_TOKEN, so the CLI takes their conversation writes while a session holds katy's claim.
 */
export function appToken(hero: string, app = "test-app"): string {
	// The app runs (its serve.json, this process): a token counts only while its app does.
	startApp(hero, app);
	const dir = join(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }).local, "katy", "rpc");
	mkdirSync(dir, { recursive: true });
	const token = mintToken();
	writeFileSync(join(dir, `${app}.json`), JSON.stringify({ pid: process.pid, app, since: new Date().toISOString(), tokenHash: hashToken(token) }));
	return token;
}

/**
 * Runs a usage impl in `cwd` and parses the one JSON line it prints. It runs as katy's session (KATY_SESSION, the
 * claim's) unless `env` says who runs it (KATY_SESSION, KATY_TOKEN; undefined unsets one).
 */
export async function runImpl(impl: (args: Args, ctx: Ctx) => Promise<void>, cwd: string, args: Args = {}, env?: Record<string, string | undefined>) {
	const out: string[] = [];
	const ctx = { cwd, out: (text: string) => void out.push(text), err: () => undefined, stdin: async () => "", capes: [] } as Ctx;
	let failed = false;
	let as = env;
	if (!as) {
		// Katy's own session, when one holds the claim (no app registered, so "no app runs" stays true); else nobody.
		let session: string | undefined;
		try {
			session = (JSON.parse(readFileSync(join(findHero(cwd, { ...process.env, NOSEDIVE_HERO: "" }).local, "katy", "claim.json"), "utf8")) as { session?: string }).session;
		} catch { /* no claim, or no hero */ }
		as = { KATY_SESSION: session, KATY_TOKEN: undefined };
	}
	const was = Object.fromEntries(Object.keys(as).map((name) => [name, process.env[name]]));
	const set = (values: Record<string, string | undefined>) => {
		for (const [name, value] of Object.entries(values)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	};
	set(as);
	try {
		await impl(args, ctx);
	} catch {
		failed = true;
	} finally {
		set(was);
	}
	if (out.length !== 1) throw new Error(`expected one line, got ${JSON.stringify(out)}`);
	return { json: JSON.parse(out[0]!) as Record<string, any>, failed };
}

/** Runs a hook's usage impl in `cwd` with `stdin`, and returns what it printed, line by line (none at all is fine). */
export async function runHook(impl: (args: Args, ctx: Ctx) => Promise<void>, cwd: string, stdin = "") {
	const out: string[] = [];
	const ctx = { cwd, out: (text: string) => void out.push(text), err: () => undefined, stdin: async () => stdin, capes: [] } as unknown as Ctx;
	await impl({}, ctx);
	return out;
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

/**
 * A hero with two worktrees, `a` and `b` (on branches a and b), for the roster's tests, as the bridge's were: per-worktree
 * config on unless `worktreeConfig` is false. `git` runs git in a directory with a test identity.
 */
export function rosterHero(worktreeConfig = true) {
	const dir = makeHero();
	const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	if (worktreeConfig) git(dir, "config", "extensions.worktreeConfig", "true");
	const a = join(dir, ".nosedive", "local", "feats", "a");
	const b = join(dir, ".nosedive", "local", "feats", "b");
	git(dir, "worktree", "add", "-q", "-b", "a", a);
	git(dir, "worktree", "add", "-q", "-b", "b", b);
	return { dir, a, b, git, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Connects `session` in `hero` as Claude Code would: its SessionStart hook (session-key) keeps the session's key for this
 * transcript, and katy:connect adopts it as the session's secret, so the chat hooks prove the session. Returns the key.
 */
export async function connectWithKey(hero: string, session: string, transcript: string | null, env: NodeJS.ProcessEnv = process.env, harness = "claude-code"): Promise<string> {
	const { sessionKey, readSessionKey } = await import("./hooks.ts");
	const { runCommand } = await import("./commands.ts");
	sessionKey({ ...env, CLAUDE_ENV_FILE: "" }, { session, transcript });
	const key = readSessionKey(env, session, transcript)!;
	await runCommand("connect", { session, harness }, { cwd: hero, env: { ...env, KATY_SECRET: key } });
	return key;
}
