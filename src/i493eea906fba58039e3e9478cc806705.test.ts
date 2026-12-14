import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createEffort, listEfforts, modeOf, readEfforts, switchEffort } from "../lib/katy/efforts.ts";
import { endIteration } from "../lib/katy/iterate.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { commit, sh, team } from "../lib/katy/test-team.ts";
import { ib6914b0506295f1d87b18059fc93716f as push } from "./ib6914b0506295f1d87b18059fc93716f.ts";
import { i493eea906fba58039e3e9478cc806705 as impl } from "./i493eea906fba58039e3e9478cc806705.ts";

const B = "nosedive/effort/alpha";
const ancestor = (dir: string, a: string, b: string) => {
	try {
		sh(dir, "merge-base", "--is-ancestor", a, b);
		return true;
	} catch {
		return false;
	}
};

test("iterate [--dry-run]", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	try {
		const o = t.machines[0]!;
		const remoteTip = (branch: string) => sh(o.main, "ls-remote", t.remote, `refs/heads/${branch}`).split(/\s/)[0] ?? "";
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "HEAD"), "alpha");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), `origin/${B}.1`, "on <name>, tracking <branch>.1");
		// Work lands on the iteration branch.
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		commit(o.main, "feat(chat.x): Esc undoes", { "chat.txt": "threads\nesc\n" });
		commit(o.main, "feat(state.x): the ref", { "state.txt": "ref\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		const reviewBefore = remoteTip(B);
		const iterationTip = remoteTip(`${B}.1`);
		assert.notEqual(reviewBefore, iterationTip);
		const mode = await modeOf(o);
		assert.equal(mode.mode === "effort" && mode.effort.name, "alpha", "a checkout tracking an iteration branch reads as its effort");

		// katy:push never force pushes an iterating effort's review branch: it points at katy:iterate.
		const refused = await runImpl(push, o.main, {});
		assert.deepEqual([refused.failed, refused.json.code], [true, "iterating"]);
		assert.match(refused.json.error, /katy:iterate ends iteration 1/);

		// --dry-run plans and moves nothing.
		const dry = await runImpl(impl, o.main, { dryRun: true });
		assert.equal(dry.failed, false, JSON.stringify(dry.json));
		assert.deepEqual([dry.json.dryRun, dry.json.pushed, dry.json.iteration, dry.json.iterationBranch, dry.json.ended.branch], [true, false, 2, `${B}.2`, `${B}.1`]);
		assert.deepEqual(dry.json.feats.map((f: { feat: string }) => f.feat), ["chat.x", "state.x"]);
		assert.equal(remoteTip(B), reviewBefore);
		assert.equal(remoteTip(`${B}.2`), "", "no next iteration branch yet");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), `origin/${B}.1`);

		// The real run: the effort's branch fast-forwards to the compacted commits, <branch>.2 starts there, the checkout moves.
		const r = await runImpl(impl, o.main, {});
		assert.equal(r.failed, false, JSON.stringify(r.json));
		assert.deepEqual([r.json.pushed, r.json.iteration, r.json.iterationBranch, r.json.ended], [true, 2, `${B}.2`, { iteration: 1, branch: `${B}.1`, tip: iterationTip, kept: true }]);
		const review = remoteTip(B);
		assert.equal(r.json.tip, review);
		assert.ok(ancestor(o.main, reviewBefore, review), "a fast-forward: the old review tip is in the new one");
		assert.deepEqual(sh(o.main, "log", "--format=%s", `${reviewBefore}..${review}`).split("\n"), ["feat(alpha): iteration 2: work lands on nosedive/effort/alpha.2", "feat(state.x): the ref", "feat(chat.x): threads (and 1 more)"]);
		assert.equal(sh(o.main, "diff", "--stat", iterationTip, review, "--", ".", ":!efforts"), "", "the compacted tree is the iteration's, the meta bump aside");
		assert.equal(remoteTip(`${B}.2`), review, "<branch>.2 starts at the new review tip");
		assert.equal(remoteTip(`${B}.1`), iterationTip, "the old iteration branch is kept");
		assert.equal(sh(o.main, "rev-parse", "HEAD"), review, "the checkout moved onto the new tip");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), `origin/${B}.2`, "and tracks <branch>.2");
		assert.equal(sh(o.main, "status", "--porcelain", "--untracked-files=no"), "");
		assert.deepEqual(r.json.moved.map((m: { branch: string; result: string; upstream: string }) => [m.branch, m.result, m.upstream]), [["alpha", "reset", `${B}.2`]]);
		assert.equal((await readEfforts(o)).find((x) => x.name === "alpha")!.iteration, 2);
		const row = (await listEfforts(o)).efforts.find((x) => x.name === "alpha")!;
		assert.deepEqual([row.current, row.iteration, row.iterationBranch, row.local], [true, 2, `${B}.2`, "alpha"]);

		// A worktree recording to the new iteration counts toward the effort.
		sh(o.main, "worktree", "add", "-q", "-b", "side", join(t.root, "side"), "HEAD");
		sh(o.main, "branch", "--set-upstream-to", `origin/${B}.2`, "side");
		assert.equal((await listEfforts(o)).efforts.find((x) => x.name === "alpha")!.worktrees, 1);

		// Nothing new on the iteration: nothing to end.
		const again = await runImpl(impl, o.main, {});
		assert.equal(again.failed, true);
		assert.match(again.json.error, /holds nothing nosedive\/effort\/alpha lacks/);

		// A second iteration ends the same way: the review branch keeps moving forward, and the worktree moves too.
		commit(o.main, "feat(chat.x): undo", { "chat.txt": "threads\nesc\nundo\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.2`);
		const third = await runImpl(impl, o.main, {});
		assert.equal(third.failed, false, JSON.stringify(third.json));
		assert.equal(third.json.iterationBranch, `${B}.3`);
		assert.ok(ancestor(o.main, review, remoteTip(B)));
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), `origin/${B}.3`);
		assert.deepEqual(third.json.moved.map((m: { branch: string; result: string }) => [m.branch, m.result]), [["alpha", "reset"], ["side", "reset"]]);
	} finally {
		t.done();
	}
});

test("iterate refuses the hero mode, an effort with no meta.iteration, and an iteration with unpushed work", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const hero = await runImpl(impl, o.main, {});
		assert.deepEqual([hero.failed, hero.json.code], [true, "hero-mode"]);
		await createEffort(o, "beta", { iterations: false });
		await switchEffort(o, "beta");
		const old = await runImpl(impl, o.main, {});
		assert.deepEqual([old.failed, old.json.code], [true, "not-iterating"]);
		assert.match(old.json.error, /katy:iterate --start moves it to iteration 1/);
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		commit(o.main, "feat(x.y): unpushed", { "x.txt": "x\n" });
		const ahead = await runImpl(impl, o.main, {});
		assert.equal(ahead.failed, true);
		assert.match(ahead.json.error, /holds commits origin\/nosedive\/effort\/alpha\.1 lacks/);
		assert.equal(sh(o.main, "ls-remote", t.remote, `refs/heads/${B}.2`), "");
	} finally {
		t.done();
	}
});

test("iterate takes in the trunk an iteration merged: one merge on the review branch, the trunk's commits out of the feats and the PR's diff; a rebased iteration is refused", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const remoteTip = (branch: string) => sh(o.main, "ls-remote", t.remote, `refs/heads/${branch}`).split(/\s/)[0] ?? "";
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		// The trunk moves on (another pilot's merge), and the iteration merges it in.
		const m = join(t.root, "m-trunk");
		sh(t.root, "clone", "-q", t.remote, m);
		sh(m, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "trunk: someone else's work");
		writeFileSync(join(m, "trunk.txt"), "trunk\n");
		sh(m, "-c", "user.email=t@example.com", "-c", "user.name=T", "add", ".");
		sh(m, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", "trunk: a file");
		sh(m, "push", "-q", "origin", "main");
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "merge", "-q", "--no-edit", "origin/main");
		commit(o.main, "feat(chat.x): Esc undoes", { "chat.txt": "threads\nesc\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		const before = remoteTip(B);
		const trunkTip = sh(o.main, "rev-parse", "origin/main");

		const r = await runImpl(impl, o.main, {});
		assert.equal(r.failed, false, JSON.stringify(r.json));
		assert.deepEqual([r.json.trunkMerge?.how, r.json.trunkMerge?.from], ["merge", trunkTip]);
		assert.deepEqual(r.json.feats.map((f: { feat: string; subjects: string[] }) => [f.feat, f.subjects]), [["chat.x", ["feat(chat.x): threads", "feat(chat.x): Esc undoes"]]], "the trunk's commits are no feat's");
		const review = remoteTip(B);
		assert.ok(ancestor(o.main, before, review), "a fast-forward");
		assert.ok(ancestor(o.main, trunkTip, review), "the review branch holds the trunk");
		assert.deepEqual(sh(o.main, "log", "--first-parent", "--format=%s", `${before}..${review}`).split("\n"), ["feat(alpha): iteration 2: work lands on nosedive/effort/alpha.2", "feat(chat.x): threads (and 1 more)", "Merge main into nosedive/effort/alpha"]);
		assert.deepEqual(sh(o.main, "diff", "--name-only", `origin/main...${review}`).split("\n").sort(), ["chat.txt", ".nosedive/config.yaml", sh(o.main, "ls-tree", "-r", "--name-only", review, "efforts")].sort(), "the PR's diff is the effort's own");
		assert.equal(sh(o.main, "show", `${review}:trunk.txt`), "trunk");

		// A rebased iteration branch (it no longer holds the review branch's tip) is refused, saying how to bring it back.
		commit(o.main, "feat(chat.x): undo", { "chat.txt": "threads\nesc\nundo\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.2`);
		// Its work replayed onto the trunk instead (a rebase): the same tree, without the review branch's history.
		const orphan = sh(o.main, "commit-tree", "HEAD^{tree}", "-p", "origin/main", "-m", "feat(chat.x): rebased");
		sh(o.main, "push", "-q", "-f", "origin", `${orphan}:refs/heads/${B}.2`);
		sh(o.main, "reset", "-q", "--hard", orphan);
		const rebased = await runImpl(impl, o.main, {});
		assert.equal(rebased.failed, true);
		assert.match(rebased.json.error, /doesn't hold origin\/nosedive\/effort\/alpha's tip .*merge origin\/nosedive\/effort\/alpha into nosedive\/effort\/alpha\.2/);
	} finally {
		t.done();
	}
});

test("iterate pushes the ended tip back to its iteration branch in the same atomic push: a branch that moved meanwhile fails it whole", async () => {
	const t = team(2);
	try {
		const [o, other] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
		const remoteTip = (branch: string) => sh(o.main, "ls-remote", t.remote, `refs/heads/${branch}`).split(/\s/)[0] ?? "";
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		// Someone pushes to the iteration branch after this machine last fetched: the plan (on what it fetched, no fetch
		// here) never saw that work, and the push carries the ended tip back to the branch, a rewind git refuses.
		sh(other.main, "fetch", "-q", "origin");
		sh(other.main, "switch", "-q", "-c", "late", `origin/${B}.1`);
		commit(other.main, "feat(chat.x): late work", { "late.txt": "late\n" });
		sh(other.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		const before = remoteTip(B);
		const e = (await readEfforts(o)).find((x) => x.name === "alpha")!;
		await assert.rejects(endIteration(o, e, false, true), (err: Error & { code?: string }) => err.code === "push-failed" && /nosedive\/effort\/alpha\.1 must still be at/.test(err.message));
		assert.equal(remoteTip(B), before, "the review branch didn't move");
		assert.equal(remoteTip(`${B}.2`), "", "no next iteration branch");
		assert.equal(remoteTip(`${B}.1`), sh(other.main, "rev-parse", "HEAD"), "the late work is still there");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), `origin/${B}.1`, "the checkout stays on iteration 1");
	} finally {
		t.done();
	}
});

test("iterate: a trunk merge that conflicts with the review branch is refused with the way on; one the review branch is in comes as a fast-forward", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const m = join(t.root, "m-trunk");
		sh(t.root, "clone", "-q", t.remote, m);
		const trunkCommit = (files: Record<string, string>, subject: string) => {
			sh(m, "pull", "-q", "--ff-only", "origin", "main");
			for (const [f, text] of Object.entries(files)) writeFileSync(join(m, f), text);
			sh(m, "-c", "user.email=t@example.com", "-c", "user.name=T", "add", ".");
			sh(m, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", subject);
			sh(m, "push", "-q", "origin", "HEAD:main");
		};
		// Fast-forward: the review branch's tip reached the trunk (its PR merged part-way), and the trunk moved on.
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		sh(m, "fetch", "-q", "origin");
		sh(m, "push", "-q", "origin", `origin/${B}:refs/heads/main`);
		trunkCommit({ "trunk.txt": "trunk\n" }, "trunk: after alpha's PR");
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "merge", "-q", "--no-edit", "origin/main");
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.1`);
		const ff = await runImpl(impl, o.main, {});
		assert.equal(ff.failed, false, JSON.stringify(ff.json));
		assert.deepEqual([ff.json.trunkMerge?.how, ff.json.trunkMerge?.commit], ["fast-forward", sh(o.main, "rev-parse", "origin/main")]);
		assert.equal(sh(o.main, "log", "--first-parent", "--format=%s", "-3", `origin/${B}`).split("\n")[2], "trunk: after alpha's PR", "the review branch fast-forwarded to the trunk, then the feats");

		// Conflict: the review branch and the trunk both add f.txt; the iteration's merge resolved it, the review branch can't.
		commit(o.main, "feat(f.x): f", { "f.txt": "effort\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.2`);
		assert.equal((await runImpl(impl, o.main, {})).failed, false);
		trunkCommit({ "f.txt": "trunk\n" }, "trunk: f");
		commit(o.main, "feat(chat.x): more", { "chat.txt": "threads\nmore\n" });
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "merge", "-q", "--no-edit", "-X", "ours", "origin/main");
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}.3`);
		const before = sh(o.main, "ls-remote", t.remote, `refs/heads/${B}`).split(/\s/)[0];
		const refused = await runImpl(impl, o.main, {});
		assert.equal(refused.failed, true);
		assert.match(refused.json.error, /merged main at [0-9a-f]{10}, which conflicts with origin\/nosedive\/effort\/alpha: merge origin\/main into nosedive\/effort\/alpha by hand/);
		assert.equal(sh(o.main, "ls-remote", t.remote, `refs/heads/${B}`).split(/\s/)[0], before, "nothing pushed");
	} finally {
		t.done();
	}
});
