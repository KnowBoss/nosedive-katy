import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { trackSpawns } from "../lib/katy/perf.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ic8ddbc102a5a592aa544be9fc7a651d2 as impl } from "./ic8ddbc102a5a592aa544be9fc7a651d2.ts";

test("brain --list: the brains katy:status lists, and nothing else, for a fraction of its git calls", async () => {
	const hero = makeHero();
	const local = join(hero, ".nosedive", "local");
	// No brain yet: an empty list, never a failure.
	const none = await runImpl(impl, hero, { list: true });
	assert.equal(none.failed, false, JSON.stringify(none.json));
	assert.deepEqual(none.json, { ok: true, brains: [] });

	mkdirSync(local, { recursive: true });
	writeFileSync(join(local, "BRAIN.md"), "# the hero's brain\n\n- a note\n");
	const listed = await runImpl(impl, hero, { list: true });
	assert.equal(listed.failed, false, JSON.stringify(listed.json));
	assert.deepEqual(Object.keys(listed.json).sort(), ["brains", "ok"], "the brains alone");
	assert.equal(listed.json.brains.length, 1);
	assert.deepEqual([listed.json.brains[0].key, listed.json.brains[0].current], ["hero", true]);

	// The same list status carries, at a fraction of status's git calls.
	const tracker = trackSpawns();
	try {
		const status = await runCommand("status", {}, { cwd: hero });
		const statusGit = tracker.counts().programs.git ?? 0;
		tracker.reset();
		const brains = await runCommand("brain", { list: true }, { cwd: hero });
		const brainsGit = tracker.counts().programs.git ?? 0;
		assert.deepEqual(brains.brains, status.brains);
		assert.ok(brainsGit < statusGit, `brain --list ran ${brainsGit} git calls, status ${statusGit}`);
	} finally {
		tracker.stop();
	}
});
