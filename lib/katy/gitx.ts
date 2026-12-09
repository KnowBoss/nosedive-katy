import { spawn } from "node:child_process";

// Async git for the team commands (efforts, PRs, push): katy keeps answering while they fetch. Never prompts.

export type Run = { code: number; stdout: string; stderr: string };

/** Runs git in `dir`, with `input` on stdin and `env` added to the environment. */
export function git(dir: string, args: string[], input?: string, env?: Record<string, string>): Promise<Run> {
	return new Promise((done) => {
		const child = spawn("git", ["-C", dir, ...args], { windowsHide: true, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } });
		let stdout = "";
		let stderr = "";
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
