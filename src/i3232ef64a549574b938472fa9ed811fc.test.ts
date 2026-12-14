import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { sh, team } from "../lib/katy/test-team.ts";
import { i3232ef64a549574b938472fa9ed811fc as impl } from "./i3232ef64a549574b938472fa9ed811fc.ts";

test("pr --ensure [--dry-run] [--overview <file>] [--as-lead]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		sh(o.main, "switch", "-q", "alpha");
		// The origin is a bare path: no provider, so it fails with the hint.
		const r = await runImpl(impl, o.main, { ensure: true, dryRun: true });
		assert.deepEqual([r.failed, r.json.code], [true, "failed"]);
		assert.match(r.json.details.pr.hint, /neither Azure DevOps nor GitHub/);
	} finally {
		t.done();
	}
});
