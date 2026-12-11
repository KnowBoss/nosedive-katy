import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i963fe3b6af7355c9826c40510c90eea9 as stateFile } from "./i963fe3b6af7355c9826c40510c90eea9.ts";

test("state-file <path>", async () => {
	const hero = makeHero();
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		// No remote and no ref yet: nothing there.
		const { json } = await runImpl(stateFile, hero, { path: "bridge-chat.json" });
		assert.deepEqual([json.ok, json.ref, json.commit, json.text], [true, "refs/nosedive/pilot/test-pilot/state", null, null]);
		assert.equal((await runImpl(stateFile, hero, { path: "/etc/passwd" })).json.code, "invalid");
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
});
