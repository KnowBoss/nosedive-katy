import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { id5c570f478405898bfb9c9732d3a64b5 as impl } from "./id5c570f478405898bfb9c9732d3a64b5.ts";

test("effort --retire <name> [--dry-run] [--as-lead]", async () => {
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
