import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ie107d0b3b0775c09afa0a4cbc87dbed5 as save } from "./ie107d0b3b0775c09afa0a4cbc87dbed5.ts";
import { i79dbb1022aff594080af1eb4895e7c5e as restore } from "./i79dbb1022aff594080af1eb4895e7c5e.ts";

test("state restore [--force]", async () => {
	const hero = makeHero();
	const brain = join(hero, ".nosedive", "local", "BRAIN.md");
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(brain, "saved\n");
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		await runImpl(save, hero);
		writeFileSync(brain, "changed here\n");
		// Nothing new in the state since this machine saved: the edit here stands.
		const kept = (await runImpl(restore, hero)).json;
		assert.deepEqual([kept.ok, kept.files.written, readFileSync(brain, "utf8")], [true, [], "changed here\n"]);
		const forced = (await runImpl(restore, hero, { force: true })).json;
		assert.deepEqual(forced.files.written, ["katy/BRAIN.md"]);
		assert.equal(readFileSync(brain, "utf8"), "saved\n");
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
});
