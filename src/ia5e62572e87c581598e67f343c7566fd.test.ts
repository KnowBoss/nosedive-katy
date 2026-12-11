import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia5e62572e87c581598e67f343c7566fd as saveState } from "./ia5e62572e87c581598e67f343c7566fd.ts";

test("save-state [--reason <reason>]", async () => {
	const hero = makeHero();
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		await runCommand("tell", { text: "hello", pilot: "test-pilot" }, { cwd: hero });
		// No remote: the commit is kept locally, for the next save to push.
		const { json } = await runImpl(saveState, hero, { reason: "test" });
		assert.deepEqual([json.ok, json.ref, json.changed, json.pushed], [true, "refs/nosedive/pilot/test-pilot/state", true, false]);
		assert.match(json.commit, /^[0-9a-f]{40}$/);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
	assert.equal((await runImpl(saveState, hero)).json.code, "no-pilot");
});
