import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

// Async git for the team commands (efforts, PRs, push): katy keeps answering while they fetch. Never prompts.

export type Run = { code: number; stdout: string; stderr: string };

let found: { path: string | undefined; bin: string } | null = null;

/**
 * The git binary: the first executable `git` on PATH, looked up once per PATH value. Spawning plain `git` makes every
 * call try each PATH entry in turn (a long PATH with git far down costs a dozen failed execs per call). On Windows, or
 * with no git found on an absolute PATH entry, plain `git` (the system's own lookup).
 */
export function gitBin(env: NodeJS.ProcessEnv = process.env): string {
	const path = env.PATH;
	if (found && found.path === path) return found.bin;
	let bin = "git";
	if (process.platform !== "win32") {
		for (const dir of new Set((path ?? "").split(delimiter))) {
			if (!dir || !isAbsolute(dir)) continue;
			const file = join(dir, "git");
			try {
				accessSync(file, constants.X_OK);
				if (!statSync(file).isFile()) continue;
				bin = file;
				break;
			} catch { /* not here */ }
		}
	}
	found = { path, bin };
	return bin;
}

/** Forgets the git binary found when a spawn of it failed with ENOENT (git moved or reinstalled): the next call looks again. */
export function gitMissing(error: unknown): void {
	if ((error as { code?: unknown } | null | undefined)?.code === "ENOENT") found = null;
}

// A deadline for every git call made inside `withGitTimeout` (the effort switchover's fetches and its state save's
// push): a stalled connection fails the call instead of holding the switch, and its lock, for as long as the rpc lives.
const limits = new AsyncLocalStorage<{ timeoutMs?: number; detached?: boolean }>();

/** Runs `fn` with every git call inside it (gitx's and the state's) killed after `timeoutMs`. */
export function withGitTimeout<T>(timeoutMs: number, fn: () => Promise<T>): Promise<T> {
	return limits.run({ ...limits.getStore(), timeoutMs }, fn);
}

/**
 * Runs `fn` with every git call inside it in a process group of its own: a Ctrl-C or SIGHUP sent to katy's whole group
 * (brij in a terminal) never reaches a `git switch` half-way through. The effort switchover runs under it.
 */
export function withGitDetached<T>(fn: () => Promise<T>): Promise<T> {
	return limits.run({ ...limits.getStore(), detached: true }, fn);
}

/** The current scope's git deadline in ms, if `withGitTimeout` set one. */
export const gitScopeTimeout = (): number | undefined => limits.getStore()?.timeoutMs;

/** The spawn options the current scope asks for (a process group of its own inside a switch). */
export function gitSpawnScope(): { detached?: boolean } {
	return limits.getStore()?.detached && process.platform !== "win32" ? { detached: true } : {};
}

/** A local read's deadline outside a `withGitTimeout` scope (gitAsync's, cat-file's): a hung git is killed then. */
export const GIT_READ_TIMEOUT_MS = 60_000;

/**
 * Arms the current git deadline on `child`, the scope's else `fallbackMs` (none with neither): past it, the child is
 * killed and `finish` called at once (a stalled transport's helpers may hold the pipes open long after). Returns the disarm.
 */
export function gitDeadline(child: ChildProcess, finish: (why: string) => void, fallbackMs?: number): () => void {
	const ms = gitScopeTimeout() ?? fallbackMs;
	if (!ms) return () => undefined;
	const timer = setTimeout(() => {
		child.kill("SIGKILL");
		child.stdout?.destroy();
		child.stderr?.destroy();
		finish(`git timed out after ${ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`}`);
	}, ms);
	timer.unref();
	return () => clearTimeout(timer);
}

/** Runs git in `dir`, with `input` on stdin and `env` added to the environment. */
export function git(dir: string, args: string[], input?: string, env?: Record<string, string>): Promise<Run> {
	return new Promise((resolve) => {
		const child = spawn(gitBin(), ["-C", dir, ...args], { windowsHide: true, ...gitSpawnScope(), stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } });
		let stdout = "";
		let stderr = "";
		let settled = false;
		const done = (run: Run) => {
			if (settled) return;
			settled = true;
			disarm();
			resolve(run);
		};
		const disarm = gitDeadline(child, (why) => done({ code: -1, stdout, stderr: `${stderr}${stderr && !stderr.endsWith("\n") ? "\n" : ""}${why}` }));
		child.stdout!.on("data", (chunk) => (stdout += chunk));
		child.stderr!.on("data", (chunk) => (stderr += chunk));
		child.on("error", (error) => {
			gitMissing(error);
			done({ code: -1, stdout, stderr: stderr + error.message });
		});
		child.on("close", (code) => done({ code: code ?? -1, stdout, stderr }));
		if (child.stdin) {
			child.stdin.on("error", () => undefined); // a git that exits early closes its stdin; its exit code tells
			child.stdin.end(input);
		}
	});
}

/** The last line git said on stderr, or its exit code. */
export const why = (r: { code: number | string; stderr: string }) => r.stderr.trim().split("\n").filter(Boolean).pop() ?? `exit ${r.code}`;

/** Trimmed stdout, or null when git failed. */
export async function out1(dir: string, args: string[]): Promise<string | null> {
	const r = await git(dir, args);
	return r.code === 0 ? r.stdout.trim() : null;
}

/** Trimmed stdout; throws naming the git call when it fails. */
export async function must(dir: string, args: string[], input?: string, env?: Record<string, string>): Promise<string> {
	const r = await git(dir, args, input, env);
	if (r.code !== 0) throw new Error(`git ${args.slice(0, 3).join(" ")}: ${why(r)}`);
	return r.stdout.trim();
}

/** The trunk: origin/HEAD's branch; with none set, main, or master when only master exists (on origin or locally). */
export async function trunkOf(main: string): Promise<string> {
	const head = (await out1(main, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]))?.replace(/^origin\//, "");
	if (head) return head;
	const has = async (b: string) => !!(await out1(main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${b}^{commit}`])) || !!(await out1(main, ["rev-parse", "-q", "--verify", `refs/heads/${b}^{commit}`]));
	return !(await has("main")) && (await has("master")) ? "master" : "main";
}

/** The branch a checkout has checked out, null when detached. */
export async function headBranch(dir: string): Promise<string | null> {
	const r = await git(dir, ["symbolic-ref", "-q", "--short", "HEAD"]);
	return r.code === 0 ? r.stdout.trim() || null : null;
}

/**
 * Every local branch's record target: its push target when a push refspec of its push remote maps it, else its
 * upstream's ref on its remote; null with neither. Keyed by branch name, valued by the remote ref (`refs/heads/...`).
 */
export async function recordTargets(main: string): Promise<Map<string, string | null>> {
	const cfg = (await git(main, ["config", "--get-regexp", "^remote\\..*\\.push$"])).stdout;
	const explicit = new Set(cfg.split("\n").filter(Boolean).map((l) => l.split(" ")[0]!.replace(/^remote\./, "").replace(/\.push$/, "")));
	const out = new Map<string, string | null>();
	const r = await git(main, ["for-each-ref", "--format=%(refname)%00%(push:remotename)%00%(push:remoteref)%00%(upstream:remoteref)", "refs/heads/"]);
	for (const line of r.stdout.split("\n").filter(Boolean)) {
		const [ref, pushRemote, pushRef, upRef] = line.split("\0") as [string, string, string, string];
		out.set(ref.replace(/^refs\/heads\//, ""), explicit.has(pushRemote) && pushRef ? pushRef : upRef || null);
	}
	return out;
}

/** A remote ref's branch: `refs/heads/<b>` to `<b>`. */
export const branchOfRef = (ref: string | null | undefined) => (ref ?? "").replace(/^refs\/heads\//, "");

/** `git worktree list --porcelain` as entries. */
export function parseWorktreeList(porcelain: string): { path: string; branch: string | null; prunable: boolean }[] {
	return porcelain
		.split(/\n\s*\n/)
		.map((block) => ({ path: block.match(/^worktree (.+)$/m)?.[1] ?? "", branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null, prunable: /^prunable/m.test(block) }))
		.filter((w) => w.path);
}

/** Where effort branches live on origin: katy's default, and the folder heroes that keep all of katy's branches together use. */
export const EFFORT_BRANCHES: readonly string[] = ["nosedive/effort/", "nosedive/katy/effort/"];

/** A dive branch's name: `nosedive-<token>-<dive id>`. */
export const DIVE_BRANCH = /^nosedive-([0-9a-f]{12})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
