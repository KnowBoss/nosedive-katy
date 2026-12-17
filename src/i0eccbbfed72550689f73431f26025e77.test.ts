import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i0eccbbfed72550689f73431f26025e77 as impl } from "./i0eccbbfed72550689f73431f26025e77.ts";

test("push --close-iteration [--dry-run]", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { closeIteration: true, dryRun: true });
		assert.deepEqual([r.failed, r.json.code], [true, "refused"]);
		assert.match(r.json.details.steps[0].refusals[0].why, /hero mode/);
	} finally {
		t.done();
	}
});
