import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { ib6914b0506295f1d87b18059fc93716f as impl } from "./ib6914b0506295f1d87b18059fc93716f.ts";

test("push [--dry-run]", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { dryRun: true });
		assert.deepEqual([r.failed, r.json.code], [true, "refused"]);
		assert.match(r.json.details.steps[0].refusals[0].why, /main mode/);
	} finally {
		t.done();
	}
});
