import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createEffort, modeOf, readEfforts, switchEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { commit, sh, team } from "../lib/katy/test-team.ts";
import { ibcbe40ac12ec5a82bae67aecafe6738f as impl } from "./ibcbe40ac12ec5a82bae67aecafe6738f.ts";

const B = "nosedive/effort/beta";

test("iterate --start [--team-ready] [--dry-run]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const remoteTip = (branch: string) => sh(o.main, "ls-remote", t.remote, `refs/heads/${branch}`).split(/\s/)[0] ?? "";
		// An effort an older katy made: one branch, no meta.iteration, working as before.
		await createEffort(o, "beta", { iterations: false });
		await switchEffort(o, "beta");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "beta@{upstream}"), `origin/${B}`);
		commit(o.main, "feat(x.y): work", { "x.txt": "x\n" });
		const unready = await runImpl(impl, o.main, { start: true });
		assert.deepEqual([unready.failed, unready.json.code], [true, "team-not-ready"], "a real start needs --team-ready: teammates' older katy would keep working the branch as one");
		assert.match(unready.json.error, /katy 1\.26\.25 or later/);
		const unpushed = await runImpl(impl, o.main, { start: true, teamReady: true });
		assert.deepEqual([unpushed.failed, unpushed.json.code], [true, "unpushed"]);
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${B}`);
		const before = remoteTip(B);

		const dry = await runImpl(impl, o.main, { start: true, dryRun: true });
		assert.equal(dry.failed, false, JSON.stringify(dry.json));
		assert.deepEqual([dry.json.started.dryRun, dry.json.started.iterationBranch], [true, `${B}.1`]);
		assert.equal(remoteTip(B), before);
		assert.equal(remoteTip(`${B}.1`), "");

		// The same guards as an iteration's end: a worktree recording to the branch with uncommitted changes refuses it.
		sh(o.main, "worktree", "add", "-q", "-b", "side", join(t.root, "side"), "HEAD");
		sh(o.main, "branch", "--set-upstream-to", `origin/${B}`, "side");
		writeFileSync(join(t.root, "side", "x.txt"), "dirty\n");
		const dirty = await runImpl(impl, o.main, { start: true, teamReady: true });
		assert.deepEqual([dirty.failed, dirty.json.code], [true, "refused"]);
		assert.match(dirty.json.error, /uncommitted changes in a worktree/);
		sh(join(t.root, "side"), "checkout", "--", "x.txt");

		const r = await runImpl(impl, o.main, { start: true, teamReady: true });
		assert.equal(r.failed, false, JSON.stringify(r.json));
		const s = r.json.started;
		assert.deepEqual([s.iteration, s.iterationBranch, s.pushed, s.from], [1, `${B}.1`, true, before]);
		assert.equal(remoteTip(B), s.tip, "the effort's branch fast-forwards to the commit setting meta.iteration");
		assert.equal(sh(o.main, "rev-parse", `${s.tip}^`), before);
		assert.equal(remoteTip(`${B}.1`), s.tip, "<branch>.1 starts there");
		assert.equal(sh(o.main, "rev-parse", "HEAD"), s.tip);
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "beta@{upstream}"), `origin/${B}.1`);
		assert.equal((await readEfforts(o)).find((e) => e.name === "beta")!.iteration, 1);
		const mode = await modeOf(o);
		assert.equal(mode.mode === "effort" && mode.effort.name, "beta");

		assert.deepEqual(s.moved.map((m: { branch: string; result: string }) => [m.branch, m.result]), [["beta", "reset"], ["side", "reset"]], "the worktree on the branch moves to <branch>.1 too");
		const twice = await runImpl(impl, o.main, { start: true, teamReady: true });
		assert.deepEqual([twice.failed, twice.json.code], [true, "iterating"]);
	} finally {
		t.done();
	}
});
