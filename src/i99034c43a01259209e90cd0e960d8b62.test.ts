import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runHook } from "../lib/katy/test-hero.ts";
import { i99034c43a01259209e90cd0e960d8b62 as preCompact } from "./i99034c43a01259209e90cd0e960d8b62.ts";

test("hook pre-compact", async () => {
	const hero = makeHero();
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "# brain\n");
	// No pilot known: silent, and nothing fails.
	assert.deepEqual(await runHook(preCompact, hero, "{\"session_id\":\"s1\"}"), []);
	process.env.KATY_STATE_PILOT = "dan";
	try {
		const saved = await runHook(preCompact, hero);
		assert.equal(saved.length, 1);
		assert.match(saved[0]!, /^katy: saved its state to refs\/nosedive\/pilot\/dan\/state \([0-9a-f]{8}, not pushed yet\)/);
		// Unchanged: no commit, silent.
		assert.deepEqual(await runHook(preCompact, hero), []);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
	// Not a hero at all: still silent.
	assert.deepEqual(await runHook(preCompact, "/"), []);
});
