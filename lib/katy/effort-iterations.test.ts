import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { checkDive } from "./design-gate.ts";
import { createEffort, effortOn, iterationOf, listEfforts, localBranchOf, modeOf, renderEfforts, switchEffort } from "./efforts.ts";
import { findWorkIn } from "./find-work.ts";
import { sh, team } from "./test-team.ts";

// An effort's iteration: a branch `<effort branch>.<n>` its own, which a local branch records to while the effort's
// branch stays the hero PR's source.

test("iterationOf reads <effort branch>.<n> and refuses look-alikes", () => {
	const b = "nosedive/katy/effort/foo";
	assert.deepEqual(iterationOf(b, `${b}.1`), { n: 1, branch: `${b}.1` });
	assert.deepEqual(iterationOf(b, `${b}.12`), { n: 12, branch: `${b}.12` });
	for (const bad of [b, `${b}.0`, `${b}.01`, `${b}.`, `${b}.1x`, `${b}.x`, `${b}-1`, `${b}.1.2`, `${b}bar.1`, `nosedive/katy/effort/fo.1`, `x${b}.1`, "", null, undefined]) assert.equal(iterationOf(b, bad), null, String(bad));
	// The effort's branch is matched literally, its dots and other regex characters included.
	assert.equal(iterationOf("a.b", "axb.1"), null);
	assert.deepEqual(iterationOf("a+b(c)", "a+b(c).3"), { n: 3, branch: "a+b(c).3" });
});

test("effortOn: an exact branch wins over an iteration, and no effort's own branch is another's iteration", () => {
	const foo = { name: "foo", branch: "nosedive/katy/effort/foo" };
	const foo1 = { name: "foo.1", branch: "nosedive/katy/effort/foo.1" };
	const bar = { name: "bar", branch: "nosedive/katy/effort/bar" };
	assert.deepEqual(effortOn([foo, bar], ["nosedive/katy/effort/foo.1"]), { effort: foo, iteration: { n: 1, branch: "nosedive/katy/effort/foo.1" } });
	assert.deepEqual(effortOn([foo, foo1, bar], ["nosedive/katy/effort/foo.1"]), { effort: foo1, iteration: null }, "an effort on <b>.1 is that effort, not <b>'s iteration 1");
	assert.deepEqual(effortOn([foo1, foo], ["nosedive/katy/effort/foo.1"]), { effort: foo1, iteration: null }, "whatever the order");
	assert.deepEqual(effortOn([foo, foo1], ["nosedive/katy/effort/foo.1.2"]), { effort: foo1, iteration: { n: 2, branch: "nosedive/katy/effort/foo.1.2" } });
	// Exact on any name (the branch's own name) wins over an iteration on the record target.
	assert.deepEqual(effortOn([foo, bar], ["nosedive/katy/effort/foo.2", "nosedive/katy/effort/bar"]), { effort: bar, iteration: null });
	assert.equal(effortOn([foo, bar], ["nosedive/katy/effort/foo-1", "nosedive/katy/effort/foo.0"]), null);
	assert.equal(effortOn([foo], ["nosedive/katy/effort/foo.1"], () => false), null, "an effort `ok` refuses isn't matched");
	assert.equal(effortOn([foo], ["", null, undefined]), null);
});

test("a local branch recording to an iteration is in the effort: mode, efforts, status, find work, the design gate", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha", { branch: "nosedive/katy/effort/alpha" });
		// Iteration 1: its own branch on origin, which the local `alpha` now records to.
		sh(o.main, "push", "-q", t.remote, `${c.commit}:refs/heads/nosedive/katy/effort/alpha.1`);
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "switch", "-q", "alpha");
		sh(o.main, "branch", "--set-upstream-to", "origin/nosedive/katy/effort/alpha.1", "alpha");
		const iteration = { n: 1, branch: "nosedive/katy/effort/alpha.1" };
		const mode = await modeOf(o);
		assert.deepEqual(mode.mode === "effort" ? [mode.effort.name, mode.branch, mode.iteration] : mode, ["alpha", "alpha", iteration]);
		const l = await listEfforts(o);
		const row = l.efforts.find((e) => e.name === "alpha")!;
		assert.deepEqual([row.current, row.local, row.iteration], [true, "alpha", iteration]);
		assert.match(renderEfforts(l), /\*\*alpha\*\* \(current\): .*local alpha, iteration 1 \(nosedive\/katy\/effort\/alpha\.1\)/);
		const env = { cwd: o.main, env: { ...process.env, NOSEDIVE_HERO: o.main } };
		const j = await runCommand("efforts", {}, env);
		assert.deepEqual([j.mode, j.effort, j.iteration], ["effort", "alpha", iteration]);
		assert.match(String(j.markdown), /iteration 1 \(nosedive\/katy\/effort\/alpha\.1\)/);
		const s = await runCommand("status", {}, env);
		assert.deepEqual([s.effort, s.iteration], ["alpha", iteration]);
		assert.equal(findWorkIn({ dir: o.main }, undefined, o.pilot)?.effort, "alpha", "find work reads the effort");
		assert.equal(checkDive(o.main, "01a25000-0000-7000-8000-00000000d1e0").effort, "alpha", "the design gate finds the effort, so it isn't skipped");
		// katy:push compacts and force-pushes the effort's branch only: refused on an iteration, naming it.
		const refused = (await runCommand("push", { "dry-run": true }, env).catch((e: unknown) => e)) as { code: string; message: string };
		assert.equal(refused.code, "iteration");
		assert.match(refused.message, /iteration 1 of alpha/);
		// The trunk, and a branch recording nowhere, are as before.
		sh(o.main, "switch", "-q", "main");
		assert.equal((await modeOf(o)).mode, "hero");
		assert.equal((await runCommand("status", {}, env)).iteration, null);
	} finally {
		t.done();
	}
});

test("a branch on an effort's exact branch is that effort even when it looks like another's iteration", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha", { branch: "nosedive/katy/effort/alpha" });
		const two = await createEffort(o, "alpha-two", { branch: "nosedive/katy/effort/alpha.2" });
		sh(o.main, "switch", "-q", "alpha-two");
		const mode = await modeOf(o);
		assert.deepEqual(mode.mode === "effort" ? [mode.effort.name, mode.iteration] : mode, ["alpha-two", null]);
		const l = await listEfforts(o);
		assert.deepEqual(l.efforts.map((e) => [e.name, e.local, e.iteration]), [["alpha", "alpha", null], ["alpha-two", "alpha-two", null]], "alpha-two's branch is never alpha's local branch");
		assert.equal(two.branch, "nosedive/katy/effort/alpha.2");
	} finally {
		t.done();
	}
});

test("a switch to an effort whose local branch records to an iteration keeps that upstream", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha", { branch: "nosedive/katy/effort/alpha" });
		await createEffort(o, "beta");
		sh(o.main, "push", "-q", t.remote, `${c.commit}:refs/heads/nosedive/katy/effort/alpha.1`);
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "branch", "--set-upstream-to", "origin/nosedive/katy/effort/alpha.1", "alpha");
		assert.equal(await localBranchOf(o.main, (await listEfforts(o)).efforts.find((e) => e.name === "alpha")!), "alpha");
		await switchEffort(o, "beta");
		const s = await switchEffort(o, "alpha");
		assert.deepEqual([s.from, s.to, s.branch, s.switched], ["beta", "alpha", "alpha", true]);
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), "origin/nosedive/katy/effort/alpha.1", "the iteration upstream is kept, not repointed to the effort's branch");
		const mode = await modeOf(o);
		assert.deepEqual(mode.mode === "effort" ? [mode.effort.name, mode.iteration?.n] : mode, ["alpha", 1]);
		// Iteration 1 moves ahead on origin: the switch fast-forwards the local branch from it, not from the effort's branch.
		await switchEffort(o, "beta");
		sh(o.main, "push", "-q", t.remote, `${sh(o.main, "commit-tree", "-p", c.commit, "-m", "iteration work", `${c.commit}^{tree}`)}:refs/heads/nosedive/katy/effort/alpha.1`);
		sh(o.main, "fetch", "-q", "origin");
		const again = await switchEffort(o, "alpha", { forward: true });
		assert.equal(again.branch, "alpha");
		assert.equal(sh(o.main, "rev-parse", "alpha"), sh(o.main, "rev-parse", "origin/nosedive/katy/effort/alpha.1"));
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), "origin/nosedive/katy/effort/alpha.1");
	} finally {
		t.done();
	}
});
