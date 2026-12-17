import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { ia8c7c2cecc1b5640af4db1aa50ed7640 as impl } from "./ia8c7c2cecc1b5640af4db1aa50ed7640.ts";

test("push --close-iteration [--done] [--dry-run]", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { closeIteration: true, dryRun: true });
		assert.deepEqual([r.failed, r.json.code], [true, "refused"]);
		assert.match(r.json.details.steps[0].refusals[0].why, /hero mode/);
	} finally {
		t.done();
	}
});
