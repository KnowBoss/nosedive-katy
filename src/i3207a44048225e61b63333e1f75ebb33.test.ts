import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i3207a44048225e61b63333e1f75ebb33 as impl } from "./i3207a44048225e61b63333e1f75ebb33.ts";

test("push [--dry-run] [--request <thread>] [--gist:<bucket> <text>]...", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { dryRun: true });
		assert.deepEqual([r.failed, r.json.code], [true, "refused"]);
		assert.match(r.json.details.steps[0].refusals[0].why, /hero mode/);
	} finally {
		t.done();
	}
});
