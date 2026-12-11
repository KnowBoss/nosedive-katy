import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ib312e601412758b4a4c8de1af34f3df7 as compact } from "./ib312e601412758b4a4c8de1af34f3df7.ts";

test("state compact", async () => {
	const hero = makeHero();
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		// No remote to fetch the ref from: refused, nothing compacted (the two-machine run is in lib/katy/live-state.test.ts).
		const { json, failed } = await runImpl(compact, hero);
		assert.deepEqual([failed, json.ok, json.code], [true, false, "not-compacted"]);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
});
