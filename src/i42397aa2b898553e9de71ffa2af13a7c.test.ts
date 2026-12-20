import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { sh, team } from "../lib/katy/test-team.ts";
import { i42397aa2b898553e9de71ffa2af13a7c as impl } from "./i42397aa2b898553e9de71ffa2af13a7c.ts";

test("effort --retire <name> --into <effort> [--dry-run]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "bravo");
		await createEffort(o, "alpha", { from: "bravo" });
		// alpha's commits aren't in bravo yet: refused.
		const early = await runImpl(impl, o.main, { retire: "alpha", into: "bravo", dryRun: true });
		assert.deepEqual([early.failed, early.json.code], [true, "not-merged"]);
		// Brought whole into bravo, it retires there with no PR of its own.
		sh(o.main, "push", "-q", t.remote, "refs/remotes/origin/nosedive/katy/effort/alpha:refs/heads/nosedive/katy/effort/bravo");
		const r = await runImpl(impl, o.main, { retire: "alpha", into: "bravo", dryRun: true });
		assert.equal(r.failed, false, JSON.stringify(r.json));
		assert.deepEqual([r.json.retired.effort, r.json.retired.into.effort, r.json.retired.commit, r.json.retired.threads], ["alpha", "bravo", null, []]);
	} finally {
		t.done();
	}
});
