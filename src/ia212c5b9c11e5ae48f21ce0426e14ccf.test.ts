import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { ia212c5b9c11e5ae48f21ce0426e14ccf as impl } from "./ia212c5b9c11e5ae48f21ce0426e14ccf.ts";

test("push --close-iteration [--done] [--dry-run] [--request <thread>] [--gist:<bucket> <text>]...", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { closeIteration: true, dryRun: true });
		assert.deepEqual([r.failed, r.json.code], [true, "refused"]);
		assert.match(r.json.details.steps[0].refusals[0].why, /hero mode/);
	} finally {
		t.done();
	}
});
