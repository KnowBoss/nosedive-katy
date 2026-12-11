import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { ic4c7a6ad67c65d608ba6371b0058de07 as impl } from "./ic4c7a6ad67c65d608ba6371b0058de07.ts";

test("pr <ref>... --ready-check: a ref that isn't a PR is refused as invalid", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { readyCheck: true, ref: ["nonsense"] });
		assert.deepEqual([r.failed, r.json.ok, r.json.code], [true, false, "invalid"]);
	} finally {
		t.done();
	}
});
