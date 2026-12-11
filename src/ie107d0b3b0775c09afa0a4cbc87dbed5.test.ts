import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ie107d0b3b0775c09afa0a4cbc87dbed5 as save } from "./ie107d0b3b0775c09afa0a4cbc87dbed5.ts";

test("state save [--reason <reason>]", async () => {
	const hero = makeHero();
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "# brain\n");
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		// No remote: the commit is kept locally, for the next save to push.
		const { json } = await runImpl(save, hero, { reason: "test" });
		assert.deepEqual([json.ok, json.ref, json.changed, json.pushed, json.files], [true, "refs/nosedive/pilot/test-pilot/state", true, false, ["katy/BRAIN.md"]]);
		assert.equal((await runImpl(save, hero)).json.changed, false, "unchanged: no commit");
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
	assert.equal((await runImpl(save, hero)).json.code, "no-pilot");
});
