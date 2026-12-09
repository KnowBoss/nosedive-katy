import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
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
