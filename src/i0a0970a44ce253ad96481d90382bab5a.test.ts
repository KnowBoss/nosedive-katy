import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i0a0970a44ce253ad96481d90382bab5a as impl } from "./i0a0970a44ce253ad96481d90382bab5a.ts";

test("push [--dry-run] [--as-lead]", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { dryRun: true });
		assert.deepEqual([r.failed, r.json.code], [true, "refused"]);
		assert.match(r.json.details.steps[0].refusals[0].why, /hero mode/);
	} finally {
		t.done();
	}
});
