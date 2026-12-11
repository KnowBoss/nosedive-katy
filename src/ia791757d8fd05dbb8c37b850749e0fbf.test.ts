import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { ia791757d8fd05dbb8c37b850749e0fbf as impl } from "./ia791757d8fd05dbb8c37b850749e0fbf.ts";

test("pr --ready-check <ref>...: a ref that isn't a PR is refused as invalid", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { readyCheck: true, ref: ["nonsense"] });
		assert.deepEqual([r.failed, r.json.ok, r.json.code], [true, false, "invalid"]);
	} finally {
		t.done();
	}
});
