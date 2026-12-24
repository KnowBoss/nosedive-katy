import { resolve } from "node:path";
import { worktreesOn } from "./push.ts";
import { bookkeepingCommit, canMove, frontOf, type Iteration, isSplit, iterationsOf, metaLines, setRecordTarget, withClosedIteration } from "./efforts.ts";
import { git, must, out1, trunkOf, why } from "./gitx.ts";

// katy:push --close-iteration (katy#238): an effort's iteration (`<effort branch>.<n>`) closes in one flow, run from it.
// 1. The trunk (and the effort's branch, when the iteration lacks it) merged into the iteration, in memory, then the
//    checkout fast-forwarded and the iteration pushed plainly. 2. The effort's branch fast-forwarded to the iteration, a
//    plain push. 3. The effort's branch compacted onto the trunk as katy:push does (planPush), the lease push printed for
//    the pilot's word. 4. Once pushed, the PR described, titled `<effort title>: iteration <n>`. 5. Once merged, the next
//    iteration cut from the trunk, recorded in the root's `meta.iterations` and `meta.current-iteration`, pushed with `-u`, the local branch on it.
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
	/**
	 * Origin's effort branch is this close's own earlier compaction (the close started over after review): it isn't merged
	 * in or fast-forwarded, and the lease push replaces it.
	 */
	replacing: boolean;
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
export async function mergeIn(o: { main: string; effort: CloseEffort; iteration: Iteration; remote?: string; replaces?: string | null }): Promise<MergedIn | CloseRefusal> {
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
	// The other worktrees recording to the iteration: a dive on deck, uncommitted changes or unpushed commits there would
	// be left out of the close.
	const others: string[] = [];
	for (const w of await worktreesOn(main, iteration.branch)) {
		if (resolve(w.path) === resolve(main)) continue;
		if (w.dive) others.push(`${w.path}: dive ${w.dive} on deck`);
		else if ((await out1(w.path, ["status", "--porcelain", "--untracked-files=no"])) !== "") others.push(`${w.path}: uncommitted changes`);
		else if (onIter ? !(await ancestor(main, (await rev(w.path, "HEAD")) ?? "HEAD", onIter)) : true) others.push(`${w.path}: commits origin's ${iteration.branch} lacks`);
	}
	if (others.length) return { step: "check", why: `a worktree recording to ${iteration.branch} holds work the close would leave out: pack or land its dive, commit and push it first`, items: others };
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
	const replacing = !!o.replaces && onEffort === o.replaces;
	for (const [from, sha] of [[trunk, onTrunk], ...(replacing ? [] : [[effort.branch, onEffort]])] as const) {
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
	return { trunk, head, iteration: onIter, effort: onEffort, start, tip, merges, replacing };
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
	if (!merged.replacing && merged.effort !== merged.tip) {
		const p = await git(main, ["push", "-q", remote, `${merged.tip}:refs/heads/${effort.branch}`]);
		if (p.code !== 0) return { step: "fast-forward", why: `couldn't fast-forward ${effort.branch} to ${iteration.branch} (a plain push): ${why(p)}` };
		pushed.push(effort.branch);
	}
	const f = await git(main, ["fetch", "-q", remote, `+refs/heads/${effort.branch}:refs/remotes/origin/${effort.branch}`, `+refs/heads/${iteration.branch}:refs/remotes/origin/${iteration.branch}`]);
	if (f.code !== 0) return { step: "fast-forward", why: `couldn't fetch ${effort.branch} back: ${why(f)}` };
	return { pushed };
}

/** What iteration `n` brings, as an effort root (`doc`, null for none) lists it: its entry's `work-prs` (katy#340). */
export const broughtBy = (doc: string | null, n: number): string[] => (doc === null ? [] : (iterationsOf(metaLines(frontOf(doc)), n).entries.find((e) => e.n === n)?.workPrs ?? []));

/** The next iteration of `it`: `<effort branch>.<n+1>`. */
export const nextIteration = (effortBranch: string, it: Iteration): Iteration => ({ n: it.n + 1, branch: `${effortBranch}.${it.n + 1}` });

export type Cut = { branch: string; n: number; local: string; base: string; commit: string; recorded: boolean; brings: string[]; notes: string[] };

/**
 * Step 5, once the iteration's PR merged: the next iteration cut from origin's trunk, with a `root(<effort>): start
 * iteration <n+1>` commit that records it in the effort root (when the trunk has the root): the closed iteration's
 * `meta.iterations` entry merged and closed `closedOn` (today, UTC, by default), n+1's added and
 * `meta.current-iteration` set to it (withClosedIteration; a root still on the old keys alone is refused). Pushed plainly,
 * then the local branch `git reset --keep` onto it and set to record to it, as `push -u` does (a split checkout keeps its
 * push config, repointed). Refused when the checkout holds commits the closed iteration didn't (they would be left
 * behind), or origin already has the next iteration (the refusal says how to take it up). `brings`: what the closed
 * iteration brings, its entry's `work-prs` as the merged root lists them (katy#340), kept on it; n+1 starts with none.
 *
 * `merged`: the caller saw the PR merged. A host that deletes the source branch on completion (katy#299) leaves origin
 * without the effort's branch then: it is recreated at the trunk's merged tip, a plain push creating it (never a force
 * push), and a note says so. Without `merged`, a missing effort branch is refused as before.
 */
export async function cutNext(o: { main: string; effort: CloseEffort & { path: string }; iteration: Iteration; local: string; source: string; remote?: string; merged?: boolean; mergedPr?: { id?: string | null; url?: string | null }; closedOn?: string }): Promise<Cut | CloseRefusal> {
	const { main, effort, iteration, local } = o;
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(main);
	const next = nextIteration(effort.branch, iteration);
	const stuck = await canMove(main);
	if (stuck) return { step: "next", why: stuck };
	// Commits since the close are left behind by the cut: only katy's record of the closed iteration's PR may be (the next
	// PR records its own), never work.
	const log = await out1(main, ["log", "--format=%h %s", `${o.source}..HEAD`]);
	if (log === null) return { step: "next", why: `couldn't list ${local}'s commits since ${iteration.branch} was closed (${o.source.slice(0, 12)}): nothing cut` };
	const extra = log.split("\n").filter(Boolean).filter((l) => !/^\S+ (?:feat|root)\([^)]*\): record its hero PR \d+$/.test(l));
	if (extra.length) return { step: "next", why: `${local} holds commits made after ${iteration.branch} was closed: they would be left behind; move them to a branch of their own (or drop them) and run it again`, items: extra };
	const adopt = `take it up by hand: git -C ${main} fetch origin ${next.branch}, git -C ${main} reset --keep origin/${next.branch}, git -C ${main} branch --set-upstream-to origin/${next.branch} ${local}`;
	const has = await onOrigin(main, remote, next.branch);
	if (has === null) return { step: "next", why: `couldn't ask ${remote} for ${next.branch}` };
	if (has) return { step: "next", why: `${remote} already has ${next.branch}: ${adopt}` };
	const notes: string[] = [];
	// A refusal after the effort's branch was recreated says so: origin has already changed.
	let recreated = "";
	const stop = (why: string): CloseRefusal => ({ step: "next", why: recreated ? `${why} (${recreated})` : why });
	if (o.merged) {
		const kept = await onOrigin(main, remote, effort.branch);
		if (kept === null) return { step: "next", why: `couldn't ask ${remote} for ${effort.branch}` };
		if (!kept) {
			const t = await git(main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`]);
			if (t.code !== 0) return { step: "next", why: `couldn't fetch ${trunk}: ${why(t)}` };
			const merged = (await rev(main, `refs/remotes/origin/${trunk}`))!;
			const p = await git(main, ["push", "-q", remote, `${merged}:refs/heads/${effort.branch}`]);
			if (p.code !== 0) return { step: "next", why: `${remote} lost ${effort.branch} when its PR merged, and it couldn't be recreated at ${trunk}'s tip (a plain push): ${why(p)}` };
			recreated = `${remote} had no ${effort.branch} (deleted when its PR merged): recreated at ${trunk}'s merged tip ${merged.slice(0, 12)}, a plain push`;
			notes.push(recreated);
		}
	}
	const f = await git(main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`, `+refs/heads/${effort.branch}:refs/remotes/origin/${effort.branch}`]);
	if (f.code !== 0) return stop(`couldn't fetch ${trunk} and ${effort.branch}: ${why(f)}`);
	const trunkTip = (await rev(main, `refs/remotes/origin/${trunk}`))!;
	const onEffort = await rev(main, `refs/remotes/origin/${effort.branch}`);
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
	const brings = broughtBy(doc, iteration.n);
	let commit = base;
	if (doc !== null) {
		// The closed iteration's entry is marked merged and n+1's added with no PR, until katy:pr --ensure opens one
		// (katy#301, katy#324); a root still on the old keys alone, or holding what the entries can't, is refused.
		// A root holding what the entries can't (rewritable) is refused before anything is pushed: nothing is dropped.
		let edited: string;
		try {
			edited = withClosedIteration(doc, iteration.n, next.n, o.mergedPr ?? {}, o.closedOn);
		} catch (e) {
			return stop(`${next.branch} not cut: ${(e as Error).message.replace("the effort root", `${trunk}'s ${effort.path}`)}`);
		}
		const text = `${edited.replace(/\n*$/, "")}\n`;
		commit = await bookkeepingCommit(main, base, { files: new Map([[effort.path, text]]), message: `root(${effort.name}): start iteration ${next.n}\n` });
	} else notes.push(`${trunk} has no ${effort.path}: the new iteration isn't recorded in the effort root`);
	// Pushed first, so a failed push leaves the checkout as it was and a rerun cuts again; then the local branch moves onto
	// it and records to it, as `push -u` sets (a split checkout's push config repointed).
	const push = await git(main, ["push", "-q", remote, `${commit}:refs/heads/${next.branch}`]);
	if (push.code !== 0) return stop(`couldn't push ${next.branch} (a plain push): ${why(push)}`);
	const g = await git(main, ["fetch", "-q", remote, `+refs/heads/${next.branch}:refs/remotes/origin/${next.branch}`]);
	if (g.code !== 0) return stop(`${next.branch} is pushed, but couldn't be fetched back: ${why(g)}; ${adopt}`);
	const reset = await git(main, ["reset", "-q", "--keep", commit]);
	if (reset.code !== 0) return stop(`${next.branch} is pushed, but ${local} couldn't move onto it: ${why(reset)}; ${adopt}`);
	await setRecordTarget(main, local, next.branch, await isSplit(main, local));
	return { branch: next.branch, n: next.n, local, base, commit, recorded: doc !== null, brings, notes };
}
