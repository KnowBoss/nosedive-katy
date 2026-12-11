import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i45f214171f575ec8917f64de93a1c0cc as restoreState } from "./i45f214171f575ec8917f64de93a1c0cc.ts";

test("restore-state", async () => {
	const hero = makeHero();
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		// Nothing saved yet: nothing written.
		const { json } = await runImpl(restoreState, hero);
		assert.deepEqual([json.ok, json.commit, json.written], [true, null, false]);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
});
