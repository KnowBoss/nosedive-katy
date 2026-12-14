import { bookkeepingCommit, type Effort, type EffortOpts, effortsAt, isSplit, ITERATION_ENDED, setMeta, setRecordTarget, workBranchOf } from "./efforts.ts";
import { branchOfRef, DIVE_BRANCH, git, must, out1, parseWorktreeList, recordTargets } from "./gitx.ts";
import { checkWorktrees, type Plan, planPush } from "./push.ts";

// Efforts work in iterations (katy-rpc 1.26.25): an effort with `meta.iteration` lands its work on its iteration branch,
// `<branch>.<n>`, and its own branch, the head of its hero PR, is the review branch: it only moves forward. Ending an
// iteration (`katy:iterate`) compacts the iteration branch's commits since the effort's branch onto it, one commit per
// feat as `katy:push` builds them, and publishes them with one plain atomic push: the effort's branch fast-forwards and
// `<branch>.<n+1>` is created at the same tip, with `meta.iteration` bumped, never a force push. The checkout and the
// worktrees recording to the old iteration move onto the new one; the old iteration branch is kept on origin.
// `katy:iterate --start` moves an effort with no `meta.iteration` to iteration 1.

/** A local branch moved from one iteration (or the effort's one branch) to the next: its tip, and its upstream. */
export type Moved = { branch: string; path: string | null; result: "reset" | "current" | "skipped"; from?: string; why?: string; upstream: string };

/**
 * Moves every local branch recording to `from` (dive branches aside) onto `to`: its tip from at or behind `old` to `tip`
 * (`git reset --keep` where it is checked out and clean, its ref otherwise), and its record target to `to` (a split home
 * keeps its push refspec form). A branch holding commits `old` lacks, or checked out with uncommitted changes, keeps its
 * tip and says why; its upstream moves all the same, since work lands on `to` from now on.
 */
export async function moveHomes(main: string, from: string, to: string, old: string, tip: string): Promise<Moved[]> {
	const targets = await recordTargets(main);
	const at = new Map(parseWorktreeList((await git(main, ["worktree", "list", "--porcelain"])).stdout).filter((w) => w.branch && !w.prunable).map((w) => [w.branch!, w.path]));
	const out: Moved[] = [];
	for (const b of [...targets].filter(([b, t]) => branchOfRef(t) === from && !DIVE_BRANCH.test(b)).map(([b]) => b).sort()) {
		const path = at.get(b) ?? null;
		const head = await must(main, ["rev-parse", `refs/heads/${b}`]);
		let row: Omit<Moved, "upstream">;
		if (head === tip) row = { branch: b, path, result: "current" };
		else if ((await git(main, ["merge-base", "--is-ancestor", head, old])).code !== 0) row = { branch: b, path, result: "skipped", from: head, why: `holds commits ${from} lacks: rebase them onto ${to} (git rebase --onto ${tip.slice(0, 12)} ${old.slice(0, 12)} ${b})` };
		else if (path) {
			const dirty = await out1(path, ["status", "--porcelain", "--untracked-files=no"]);
			const r = dirty ? null : await git(path, ["reset", "-q", "--keep", tip]);
			row = r?.code === 0 ? { branch: b, path, result: "reset", from: head } : { branch: b, path, result: "skipped", from: head, why: dirty ? "uncommitted changes: commit or stash them, then git reset --keep onto it" : (r?.stderr.trim().split("\n").pop() ?? "reset failed") };
		} else {
			await must(main, ["update-ref", "-m", `katy: onto ${to}`, `refs/heads/${b}`, tip, head]);
			row = { branch: b, path, result: "reset", from: head };
		}
		await setRecordTarget(main, b, to, await isSplit(main, b));
		out.push({ ...row, upstream: to });
	}
	return out;
}

/** The effort's root as `rev` holds it (path and text), or null. */
async function rootAt(main: string, rev: string, name: string): Promise<{ path: string; text: string } | null> {
	const e = (await effortsAt(main, rev)).find((x) => x.name === name);
	const text = e ? await out1(main, ["show", `${rev}:${e.path}`]) : null;
	return e && text !== null ? { path: e.path, text: `${text.replace(/\n*$/, "")}\n` } : null;
}

const exists = async (main: string, remote: string, branch: string) => (await git(main, ["ls-remote", "--exit-code", remote, `refs/heads/${branch}`])).code === 0;

/** Why an iteration can't start or end, step by step, as katy:push says it. */
export class IterateRefused extends Error {
	readonly code: string;
	readonly details: Record<string, unknown>;
	constructor(message: string, details: Record<string, unknown>, code = "refused") {
		super(message);
		this.code = code;
		this.details = details;
	}
}

export type Started = { effort: string; branch: string; iteration: 1; iterationBranch: string; from: string; tip: string | null; dryRun: boolean; pushed: boolean; moved: Moved[]; command: string };

/**
 * `katy:iterate --start`: moves an effort with no `meta.iteration` to iteration 1. One bookkeeping commit on its branch's
 * tip on origin setting `meta.iteration: 1`, pushed plainly and atomically to its branch (a fast-forward) and to
 * `<branch>.1` (a create); then the local branches recording to its branch move to `<branch>.1`. Refused while the main
 * checkout's branch holds commits origin's branch lacks (push them first, with katy:push), or when its root isn't on
 * origin's branch yet.
 */
export async function startIteration(o: EffortOpts, e: Effort, local: string | null, opts: { dryRun?: boolean; teamReady?: boolean } = {}): Promise<Started> {
	const remote = o.remote ?? "origin";
	const dryRun = !!opts.dryRun;
	if (e.iteration) throw new IterateRefused(`${e.name} is on iteration ${e.iteration} already (${workBranchOf(e)}): katy:iterate ends it`, {}, "iterating");
	// Teammates' checkouts already record to this effort's branch: a katy older than 1.26.25 there would keep working on it
	// as one branch (and katy:push would still offer its force push), and its effort kind refuses meta.iteration. So the
	// real run needs the pilot's word that every teammate on it runs katy 1.26.25 or later.
	if (!dryRun && !opts.teamReady) throw new IterateRefused(`starting iterations changes how everyone on ${e.name} works: a katy older than 1.26.25 doesn't know meta.iteration (its effort kind refuses it) and would keep pushing ${e.branch} as one branch, force pushes included. Make sure every teammate on ${e.name} runs katy 1.26.25 or later, then run katy:iterate --start --team-ready`, {}, "team-not-ready");
	const next = workBranchOf({ branch: e.branch, iteration: 1 });
	const f = await git(o.main, ["fetch", "-q", remote, `+refs/heads/${e.branch}:refs/remotes/origin/${e.branch}`]);
	const base = f.code === 0 ? await out1(o.main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${e.branch}^{commit}`]) : null;
	if (!base) throw new IterateRefused(`couldn't read ${e.branch} from ${remote}${f.code ? `: ${f.stderr.trim().split("\n").pop()}` : ""}`, {}, "unreachable");
	if (await exists(o.main, remote, next)) throw new IterateRefused(`${next} exists on ${remote} already: delete or rename it first`, {}, "exists");
	if (local) {
		const ahead = Number((await out1(o.main, ["rev-list", "--count", `refs/heads/${local}`, `^${base}`])) ?? "0");
		if (ahead > 0) throw new IterateRefused(`${local} holds ${ahead} commit${ahead === 1 ? "" : "s"} origin/${e.branch} lacks: push them first (katy:push), then start iterating`, { local, ahead }, "unpushed");
	}
	// The same guards as an iteration's end: no dive on deck, no worktree recording to the branch dirty or ahead.
	const checks = await checkWorktrees(o.main, e.branch, base);
	if (checks.length) throw new IterateRefused(`can't start iterating: ${checks.map((r) => r.why).join("; ")}`, { steps: [{ step: "check", ok: false, refusals: checks }] }, "refused");
	const root = await rootAt(o.main, base, e.name);
	if (!root) throw new IterateRefused(`origin/${e.branch} doesn't hold ${e.name}'s root yet: push it first`, {}, "no-root");
	const command = `git push --atomic ${remote} <tip>:refs/heads/${e.branch} <tip>:refs/heads/${next}`;
	if (dryRun) return { effort: e.name, branch: e.branch, iteration: 1, iterationBranch: next, from: base, tip: null, dryRun, pushed: false, moved: [], command };
	const tip = await bookkeepingCommit(o.main, base, { files: new Map([[root.path, setMeta(root.text, "iteration", "1")]]), message: `feat(${e.name}): start iterating: work lands on ${next}\n` });
	const push = await git(o.main, ["push", "-q", "--atomic", remote, `${tip}:refs/heads/${e.branch}`, `${tip}:refs/heads/${next}`]);
	if (push.code !== 0) throw new IterateRefused(`couldn't push ${e.branch} and ${next}: ${push.stderr.trim().split("\n").pop()}`, {}, "push-failed");
	await must(o.main, ["fetch", "-q", remote, `+refs/heads/${e.branch}:refs/remotes/origin/${e.branch}`, `+refs/heads/${next}:refs/remotes/origin/${next}`]);
	const moved = await moveHomes(o.main, e.branch, next, base, tip);
	return { effort: e.name, branch: e.branch, iteration: 1, iterationBranch: next, from: base, tip, dryRun, pushed: true, moved, command: command.replace(/<tip>/g, tip) };
}

export type Ended = { effort: string; branch: string; ended: { iteration: number; branch: string; tip: string; kept: true }; iteration: number; iterationBranch: string; from: string; tip: string | null; feats: Plan["feats"]; how: Plan["how"]; trunkMerge: Plan["trunkMerge"]; dryRun: boolean; pushed: boolean; moved: Moved[]; command: string };

/** The steps a plan answers, as katy:push lists them. */
export const planSteps = (plan: Plan) => [
	{ step: "check", ok: !plan.refusals.some((r) => r.step === "check"), refusals: plan.refusals.filter((r) => r.step === "check") },
	{ step: "condense", ok: !plan.refusals.some((r) => r.step === "condense"), landed: plan.refusals.find((r) => r.step === "condense" && /^landed dives/.test(r.why))?.items ?? [], packed: plan.packed },
	{ step: "compact", ok: !plan.refusals.some((r) => r.step === "compact"), effort: plan.effort, branch: plan.branch, onto: plan.onto ?? plan.trunk, commits: plan.commits, records: plan.records, into: plan.feats.filter((f) => f.sha).length, feats: plan.feats.map((f) => ({ feat: f.feat, commits: f.commits, records: f.records, files: f.files, subject: f.message.split("\n")[0], subjects: f.subjects })), how: plan.how, notes: plan.notes, tree: plan.tree, refusals: plan.refusals.filter((r) => r.step === "compact") },
];

/**
 * `katy:iterate`: ends an iterating effort's iteration n. The check, the condense check and the compaction are katy:push's,
 * run on `<branch>.<n>` onto origin's `<branch>` (one commit per feat, the tree checked); then one bookkeeping commit on
 * the compacted tip bumping `meta.iteration` to n+1, and one plain atomic push: `<branch>` fast-forwards to it and
 * `<branch>.<n+1>` is created there. Never a force push: git refuses it whole if `<branch>` moved meanwhile. Then the
 * local branches recording to `<branch>.<n>` (the main checkout's among them) move onto `<branch>.<n+1>`. The old
 * iteration branch is kept on origin. `dryRun` plans only (it writes commit objects, no ref).
 */
export async function endIteration(o: EffortOpts, e: Effort, dryRun = false, noFetch = false): Promise<Ended> {
	const remote = o.remote ?? "origin";
	if (!e.iteration) throw new IterateRefused(`${e.name} has no meta.iteration: it works on its one branch, ${e.branch} (katy:push compacts it); katy:iterate --start moves it to iteration 1`, {}, "not-iterating");
	const n = e.iteration;
	const current = workBranchOf(e);
	const next = workBranchOf({ branch: e.branch, iteration: n + 1 });
	const plan = await planPush({ main: o.main, pilot: o.pilot, effort: { name: e.name, branch: current }, onto: e.branch, remote, noFetch });
	const steps = planSteps(plan);
	if (plan.refusals.length || !plan.tip || !plan.old || !plan.base) throw new IterateRefused(`iteration ${n} can't end: ${plan.refusals.map((r) => r.why).join("; ") || "nothing to compact"}`, { steps });
	if (await exists(o.main, remote, next)) throw new IterateRefused(`${next} exists on ${remote} already: delete or rename it first`, { steps }, "exists");
	const root = await rootAt(o.main, plan.tip, e.name);
	if (!root) throw new IterateRefused(`the compacted ${current} doesn't hold ${e.name}'s root`, { steps }, "no-root");
	// The ended iteration's tip is pushed back to it in the same atomic push: a lease, so an iteration branch that moved
	// since the plan (work the compaction never saw) fails the whole push.
	const command = `git push --atomic ${remote} <tip>:refs/heads/${e.branch} <tip>:refs/heads/${next} ${plan.old}:refs/heads/${current}`;
	const shape = { effort: e.name, branch: e.branch, ended: { iteration: n, branch: current, tip: plan.old, kept: true as const }, iteration: n + 1, iterationBranch: next, from: plan.base, feats: plan.feats, how: plan.how, trunkMerge: plan.trunkMerge };
	if (dryRun) return { ...shape, tip: null, dryRun, pushed: false, moved: [], command };
	const tip = await bookkeepingCommit(o.main, plan.tip, { files: new Map([[root.path, setMeta(root.text, "iteration", String(n + 1))]]), message: `feat(${e.name}): iteration ${n + 1}: work lands on ${next}\n\nIteration ${n} (${current} at ${plan.old.slice(0, 12)}) is compacted onto ${e.branch} above.\n\n${ITERATION_ENDED}: ${current} ${plan.old}\n` });
	const push = await git(o.main, ["push", "-q", "--atomic", remote, `${tip}:refs/heads/${e.branch}`, `${tip}:refs/heads/${next}`, `${plan.old}:refs/heads/${current}`]);
	if (push.code !== 0) throw new IterateRefused(`couldn't push ${e.branch} and ${next} (one plain atomic push: ${e.branch} must fast-forward, and ${current} must still be at ${plan.old.slice(0, 12)}; nothing was pushed): ${push.stderr.trim().split("\n").pop()}`, { steps }, "push-failed");
	await must(o.main, ["fetch", "-q", remote, `+refs/heads/${e.branch}:refs/remotes/origin/${e.branch}`, `+refs/heads/${next}:refs/remotes/origin/${next}`]);
	const moved = await moveHomes(o.main, current, next, plan.old, tip);
	return { ...shape, tip, dryRun, pushed: true, moved, command: command.replace(/<tip>/g, tip) };
}
