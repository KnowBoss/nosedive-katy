import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, spawn } from "node:child_process";

// Async git for the team commands (efforts, PRs, push): katy keeps answering while they fetch. Never prompts.

export type Run = { code: number; stdout: string; stderr: string };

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

/** The spawn options the current scope asks for (a process group of its own inside a switch). */
export function gitSpawnScope(): { detached?: boolean } {
	return limits.getStore()?.detached && process.platform !== "win32" ? { detached: true } : {};
}

/**
 * Arms the current git deadline, if any, on `child`: past it, the child is killed and `finish` called at once (a stalled
 * transport's helpers may hold the pipes open long after). Returns the disarm.
 */
export function gitDeadline(child: ChildProcess, finish: (why: string) => void): () => void {
	const ms = limits.getStore()?.timeoutMs;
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
		const child = spawn("git", ["-C", dir, ...args], { windowsHide: true, ...gitSpawnScope(), stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } });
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
		child.on("error", (error) => done({ code: -1, stdout, stderr: stderr + error.message }));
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

// nosedive's marker on a commit it made, as core recognises one (its pre-push lets only such commits onto a hero's
// trunk): the co-author trailer core's `hasCoAuthor` matches, or core's committer. Katy's bookkeeping carries both, as
// core's own commits do; the author stays git's.
const CO_AUTHOR = /^Co-Authored-By: nosedive .*<noreply@nosedive\.dev>\s*$/i;

/** The trailer katy's bookkeeping commits end with. */
export const NOSEDIVE_CO_AUTHOR = "Co-Authored-By: nosedive katy <noreply@nosedive.dev>";

/** The committer of katy's bookkeeping commits, as git environment. */
export const NOSEDIVE_COMMITTER = { GIT_COMMITTER_NAME: "nosedive", GIT_COMMITTER_EMAIL: "noreply@nosedive.dev" } as const;

/** Whether a commit message carries a nosedive co-author, of any version (core's `hasCoAuthor`). */
export const hasCoAuthor = (message: string) => message.split(/\r?\n/).some((line) => CO_AUTHOR.test(line));

/** The message with nosedive's co-author trailer joined to its trailers, once; a message that has one is returned as it is. */
export async function markNosedive(dir: string, message: string): Promise<string> {
	if (hasCoAuthor(message)) return message;
	// Git before 2.44 puts the trailer straight under a last line with no newline, joining it to the subject.
	return `${await must(dir, ["interpret-trailers", "--if-exists", "add", "--trailer", NOSEDIVE_CO_AUTHOR], message.endsWith("\n") ? message : `${message}\n`)}\n`;
}

/** The trunk: origin/HEAD's branch, else main. */
export async function trunkOf(main: string): Promise<string> {
	return (await out1(main, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]))?.replace(/^origin\//, "") || "main";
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

/** A dive branch's name: `nosedive-<token>-<dive id>`. */
export const DIVE_BRANCH = /^nosedive-([0-9a-f]{12})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
