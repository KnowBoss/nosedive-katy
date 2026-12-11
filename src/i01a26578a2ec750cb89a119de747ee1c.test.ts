import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i01a26578a2ec750cb89a119de747ee1c as impl } from "./i01a26578a2ec750cb89a119de747ee1c.ts";

test("pr --ready-check <ref>...: a ref that isn't a PR is refused as invalid", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { readyCheck: true, ref: ["nonsense"] });
		assert.deepEqual([r.failed, r.json.ok, r.json.code], [true, false, "invalid"]);
	} finally {
		t.done();
	}
});
