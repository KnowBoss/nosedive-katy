import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { effortCommand } from "../lib/katy/team.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { fakeHost, sh, team } from "../lib/katy/test-team.ts";
import { i9fc5a8911f3a59138c6c61dfd02127c4 as impl } from "./i9fc5a8911f3a59138c6c61dfd02127c4.ts";

test("effort --retire <name> [--dry-run]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		// The origin is a bare path, no PR host: katy can't tell it merged, so it refuses.
		const r = await runImpl(impl, o.main, { retire: "alpha", dryRun: true });
		assert.deepEqual([r.failed, r.json.code], [true, "refused"]);
		assert.match(r.json.error, /hasn't merged \(origin is neither Azure DevOps nor GitHub/);
	} finally {
		t.done();
	}
});

test("effort --retire never pushes the trunk: the retire commit goes up on its own branch, and a second run opens its PR into the trunk", async () => {
	const t = team(1, "https://github.com/example-org/hero.git");
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		sh(o.main, "push", "-q", "origin", `${c.commit}:refs/heads/main`);
		const trunk = sh(t.remote, "rev-parse", "main");
		const host = fakeHost([{ id: "7", title: "alpha", body: "", draft: false, branch: "nosedive/katy/effort/alpha", target: "main", state: "merged" }]);
		const env = { cwd: o.main, env: { ...process.env, KATY_STATE_PILOT: o.pilot }, run: host.run };
		const first = ((await effortCommand({ retire: "alpha" }, env)) as Record<string, any>).retired;
		assert.deepEqual([first.pushed, first.via, first.pr], [false, "nosedive/katy/retire/alpha", "7"]);
		assert.deepEqual(first.commands.map((x: string) => x.replace(/^git -C \S+ /, "")), [`push origin ${first.commit}:refs/heads/nosedive/katy/retire/alpha`]);
		assert.equal(first.retirePr, undefined, "no PR before the branch is up");
		assert.ok(!host.calls.some((x) => x[2] === "create"));
		sh(o.main, "push", "-q", "origin", `${first.commit}:refs/heads/${first.via}`);
		const second = ((await effortCommand({ retire: "alpha" }, env)) as Record<string, any>).retired;
		assert.deepEqual([second.pushed, second.commit, second.retirePr.action], [true, first.commit, "created"]);
		const pr = host.prs.find((p) => p.branch === "nosedive/katy/retire/alpha")!;
		assert.deepEqual([pr.target, pr.draft, pr.title], ["main", true, "root(alpha): retire the alpha effort"]);
		assert.match(pr.body, /rebase and fast-forward/);
		assert.deepEqual(second.commands.map((x: string) => x.replace(/^git -C \S+ /, "")), ["push origin --delete nosedive/katy/effort/alpha", "branch -D alpha"]);
		const third = ((await effortCommand({ retire: "alpha" }, env)) as Record<string, any>).retired;
		assert.equal(third.retirePr.action, "found", "a rerun finds the open PR, opens no second");
		assert.equal(host.prs.filter((p) => p.branch === "nosedive/katy/retire/alpha").length, 1);
		assert.equal(sh(t.remote, "rev-parse", "main"), trunk, "the trunk was never pushed");
		// Its PR merges by rebase and fast-forward: a rerun says it landed and opens no second, empty PR.
		sh(t.remote, "update-ref", "refs/heads/main", first.commit, trunk);
		const after = ((await effortCommand({ retire: "alpha" }, env)) as Record<string, any>).retired;
		assert.deepEqual([after.landed, after.retirePr], [true, undefined]);
		assert.equal(host.prs.filter((p) => p.branch === "nosedive/katy/retire/alpha").length, 1);
	} finally {
		t.done();
	}
});
