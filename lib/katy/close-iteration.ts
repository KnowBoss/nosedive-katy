import { bookkeepingCommit, canMove, type Iteration, isSplit, setMeta, setRecordTarget } from "./efforts.ts";
import { git, must, out1, trunkOf, why } from "./gitx.ts";

// katy:push --close-iteration (katy#238): an effort's iteration (`<effort branch>.<n>`) closes in one flow, run from it.
// 1. The trunk (and the effort's branch, when the iteration lacks it) merged into the iteration, in memory, then the
//    checkout fast-forwarded and the iteration pushed plainly. 2. The effort's branch fast-forwarded to the iteration, a
//    plain push. 3. The effort's branch compacted onto the trunk as katy:push does (planPush), the lease push printed for
//    the pilot's word. 4. Once pushed, the PR described, titled `<effort title>: iteration <n>`. 5. Once merged, the next
//    iteration cut from the trunk with the root's `meta.iteration` set to it, pushed with `-u`, the local branch on it.
// An iteration is never force-pushed: every push here is plain, and only the effort's branch takes the lease push.

export type CloseRefusal = { step: "check" | "merge" | "fast-forward" | "next"; why: string; items?: string[] };
export type CloseEffort = { name: string; branch: string };

/** What step 1 makes: the iteration's new tip (`tip`), with the merges it took, before anything is pushed. */
export type MergedIn = {
	trunk: string;
	/** The checkout's HEAD, and origin's iteration and effort branch, before. */
	head: string;
	iteration: string | null;
	effort: string;
	/** The commit the merges start from: HEAD, or origin's iteration when HEAD is behind it. */
	start: string;
	/** The iteration's tip once the trunk and the effort's branch are in: the effort's branch is fast-forwarded to it. */
	tip: string;
	merges: { from: string; commit: string }[];
};

const ancestor = async (main: string, a: string, b: string) => (await git(main, ["merge-base", "--is-ancestor", a, b])).code === 0;
const rev = (main: string, ref: string) => out1(main, ["rev-parse", "-q", "--verify", `${ref}^{commit}`]);

/** Whether origin has `branch`: true, false, or null when it can't say. */
async function onOrigin(main: string, remote: string, branch: string): Promise<boolean | null> {
	const r = await git(main, ["ls-remote", "--exit-code", remote, `refs/heads/${branch}`]);
	return r.code === 0 ? true : r.code === 2 ? false : null;
}

/**
 * Step 1, in memory: fetches the trunk, the effort's branch and the iteration; checks the checkout is clean and hasn't
 * diverged from origin's iteration; then merges origin's trunk, and the effort's branch when the iteration lacks it (after
 * an earlier iteration's PR merged by rebase, its compacted tip is on no iteration), into the iteration with
 * `git merge-tree` and `commit-tree`. Writes commit objects only: no ref, no working tree. A conflict is refused, naming
 * its files: merge by hand first.
 */
export async function mergeIn(o: { main: string; effort: CloseEffort; iteration: Iteration; remote?: string }): Promise<MergedIn | CloseRefusal> {
	const { main, effort, iteration } = o;
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(main);
	const f = await git(main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`, `+refs/heads/${effort.branch}:refs/remotes/origin/${effort.branch}`]);
	if (f.code !== 0) return { step: "check", why: `couldn't fetch ${trunk} and ${effort.branch} from ${remote}: ${why(f)}` };
	const has = await onOrigin(main, remote, iteration.branch);
	if (has === null) return { step: "check", why: `couldn't ask ${remote} for ${iteration.branch}` };
	if (has) {
		const g = await git(main, ["fetch", "-q", remote, `+refs/heads/${iteration.branch}:refs/remotes/origin/${iteration.branch}`]);
		if (g.code !== 0) return { step: "check", why: `couldn't fetch ${iteration.branch} from ${remote}: ${why(g)}` };
	}
	const stuck = await canMove(main);
	if (stuck) return { step: "check", why: stuck };
	const head = (await rev(main, "HEAD"))!;
	const onIter = has ? await rev(main, `refs/remotes/origin/${iteration.branch}`) : null;
	const onEffort = await rev(main, `refs/remotes/origin/${effort.branch}`);
	const onTrunk = await rev(main, `refs/remotes/origin/${trunk}`);
	if (!onEffort || !onTrunk) return { step: "check", why: `origin has no ${onEffort ? trunk : effort.branch}` };
	let start = head;
	if (onIter && !(await ancestor(main, onIter, head))) {
		if (await ancestor(main, head, onIter)) start = onIter;
		else return { step: "check", why: `the checkout and origin's ${iteration.branch} have diverged: bring origin's in (git merge origin/${iteration.branch}) and run it again` };
	}
	let tip = start;
	const merges: MergedIn["merges"] = [];
	for (const [from, sha] of [[trunk, onTrunk], [effort.branch, onEffort]] as const) {
		if (await ancestor(main, sha, tip)) continue;
		const m = await git(main, ["merge-tree", "--write-tree", "--no-messages", "--name-only", tip, sha]);
		const [tree, ...files] = m.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
		if (m.code !== 0 || !tree || !/^[0-9a-f]{40,64}$/.test(tree)) {
			return { step: "merge", why: m.code === 1 ? `${from} doesn't merge cleanly into ${iteration.branch}: merge it by hand (git merge origin/${from}), push the iteration, and run it again` : `git merge-tree: ${why(m)}`, ...(m.code === 1 ? { items: [...new Set(files)].slice(0, 10) } : {}) };
		}
		const r = await git(main, ["commit-tree", tree, "-p", tip, "-p", sha, "-m", `Merge ${from} into ${iteration.branch}`]);
		if (r.code !== 0) return { step: "merge", why: `git commit-tree: ${why(r)}` };
		tip = r.stdout.trim();
		merges.push({ from, commit: tip });
	}
	return { trunk, head, iteration: onIter, effort: onEffort, start, tip, merges };
}

/**
 * Steps 1 and 2 for real, once `mergeIn` made the tip: the checkout fast-forwarded to it (`git merge --ff-only`), the
 * iteration pushed plainly, then the effort's branch fast-forwarded to it, a plain push. What it pushed, or the refusal
 * (the pushes before it stand: each is plain, and a rerun picks up where it stopped).
 */
export async function pushIn(o: { main: string; effort: CloseEffort; iteration: Iteration; merged: MergedIn; remote?: string }): Promise<{ pushed: string[] } | CloseRefusal> {
	const { main, effort, iteration, merged } = o;
	const remote = o.remote ?? "origin";
	const pushed: string[] = [];
	if (merged.tip !== merged.head) {
		const ff = await git(main, ["merge", "-q", "--ff-only", merged.tip]);
		if (ff.code !== 0) return { step: "merge", why: `couldn't fast-forward the checkout to the merged iteration: ${why(ff)}` };
	}
	if (merged.iteration !== merged.tip) {
		const p = await git(main, ["push", "-q", remote, `${merged.tip}:refs/heads/${iteration.branch}`]);
		if (p.code !== 0) return { step: "merge", why: `couldn't push ${iteration.branch} (a plain push): ${why(p)}` };
		pushed.push(iteration.branch);
	}
	if (merged.effort !== merged.tip) {
		const p = await git(main, ["push", "-q", remote, `${merged.tip}:refs/heads/${effort.branch}`]);
		if (p.code !== 0) return { step: "fast-forward", why: `couldn't fast-forward ${effort.branch} to ${iteration.branch} (a plain push): ${why(p)}` };
		pushed.push(effort.branch);
	}
	const f = await git(main, ["fetch", "-q", remote, `+refs/heads/${effort.branch}:refs/remotes/origin/${effort.branch}`, `+refs/heads/${iteration.branch}:refs/remotes/origin/${iteration.branch}`]);
	if (f.code !== 0) return { step: "fast-forward", why: `couldn't fetch ${effort.branch} back: ${why(f)}` };
	return { pushed };
}

/** The next iteration of `it`: `<effort branch>.<n+1>`. */
export const nextIteration = (effortBranch: string, it: Iteration): Iteration => ({ n: it.n + 1, branch: `${effortBranch}.${it.n + 1}` });

export type Cut = { branch: string; n: number; local: string; base: string; commit: string; recorded: boolean; notes: string[] };

/**
 * Step 5, once the iteration's PR merged: the next iteration cut from origin's trunk, with a `root(<effort>): start
 * iteration <n+1>` commit that sets the effort root's `meta.iteration` (when the trunk has the root), the local branch
 * `git reset --keep` onto it, and pushed plainly with `-u` so the local branch records to it (a split checkout keeps its
 * push config, repointed). Refused when the checkout holds commits the closed iteration didn't (they would be left
 * behind), or origin already has the next iteration.
 */
export async function cutNext(o: { main: string; effort: CloseEffort & { path: string }; iteration: Iteration; local: string; source: string; remote?: string }): Promise<Cut | CloseRefusal> {
	const { main, effort, iteration, local } = o;
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(main);
	const next = nextIteration(effort.branch, iteration);
	const stuck = await canMove(main);
	if (stuck) return { step: "next", why: stuck };
	// Commits since the close are left behind by the cut: only katy's record of the closed iteration's PR may be (the next
	// PR records its own), never work.
	const extra = ((await out1(main, ["log", "--format=%h %s", `${o.source}..HEAD`])) ?? "").split("\n").filter(Boolean).filter((l) => !/^\S+ feat\([^)]*\): record its hero PR \d+$/.test(l));
	if (extra.length) return { step: "next", why: `${local} holds commits made after ${iteration.branch} was closed: they would be left behind; move them to a branch of their own (or drop them) and run it again`, items: extra };
	const has = await onOrigin(main, remote, next.branch);
	if (has === null) return { step: "next", why: `couldn't ask ${remote} for ${next.branch}` };
	if (has) return { step: "next", why: `${remote} already has ${next.branch}: switch to it (git branch --set-upstream-to origin/${next.branch} ${local}) rather than cut it again` };
	const f = await git(main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`, `+refs/heads/${effort.branch}:refs/remotes/origin/${effort.branch}`]);
	if (f.code !== 0) return { step: "next", why: `couldn't fetch ${trunk} and ${effort.branch}: ${why(f)}` };
	const trunkTip = (await rev(main, `refs/remotes/origin/${trunk}`))!;
	const onEffort = await rev(main, `refs/remotes/origin/${effort.branch}`);
	const notes: string[] = [];
	// A PR merged by rebase leaves the effort's branch off the trunk (its commits there under other hashes): the next
	// iteration takes it by merge, so its close fast-forwards the effort's branch with a plain push again.
	let base = trunkTip;
	if (onEffort && !(await ancestor(main, onEffort, trunkTip))) {
		const m = await git(main, ["merge-tree", "--write-tree", "--no-messages", trunkTip, onEffort]);
		const tree = m.stdout.split("\n")[0]?.trim() ?? "";
		if (m.code === 0 && /^[0-9a-f]{40,64}$/.test(tree)) base = await must(main, ["commit-tree", tree, "-p", trunkTip, "-p", onEffort, "-m", `Merge ${effort.branch} into ${next.branch}`]);
		else notes.push(`${effort.branch} doesn't merge cleanly into ${trunk}: ${next.branch} is cut from ${trunk} alone, so closing it will ask to merge ${effort.branch} in by hand`);
	}
	const doc = await out1(main, ["show", `${base}:${effort.path}`]);
	let commit = base;
	if (doc !== null) {
		const text = `${setMeta(doc, "iteration", String(next.n)).replace(/\n*$/, "")}\n`;
		commit = await bookkeepingCommit(main, base, { files: new Map([[effort.path, text]]), message: `root(${effort.name}): start iteration ${next.n}\n` });
	} else notes.push(`${trunk} has no ${effort.path}: the new iteration isn't recorded in the effort root`);
	const reset = await git(main, ["reset", "-q", "--keep", commit]);
	if (reset.code !== 0) return { step: "next", why: `couldn't move ${local} onto ${next.branch}: ${why(reset)}` };
	const split = await isSplit(main, local);
	const push = await git(main, ["push", "-q", ...(split ? [] : ["-u"]), remote, `HEAD:refs/heads/${next.branch}`]);
	if (push.code !== 0) return { step: "next", why: `couldn't push ${next.branch} (a plain push): ${why(push)}` };
	if (split) await setRecordTarget(main, local, next.branch, split);
	return { branch: next.branch, n: next.n, local, base, commit, recorded: doc !== null, notes };
}
