import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ie03c3eac7fb8506ea19f65f4c1f2e063 as impl } from "./ie03c3eac7fb8506ea19f65f4c1f2e063.ts";

test("brain --archive: the live brain archived unchanged, whatever its length, never overwriting; no brain is no-brain", async () => {
	const hero = makeHero();
	const local = join(hero, ".nosedive", "local");
	const none = await runImpl(impl, hero, { archive: true });
	assert.deepEqual([none.failed, none.json.ok, none.json.code], [true, false, "no-brain"]);

	mkdirSync(local, { recursive: true });
	writeFileSync(join(local, "BRAIN.md"), "# short\n\n- the session's last note\n");
	const first = await runImpl(impl, hero, { archive: true });
	assert.equal(first.failed, false, JSON.stringify(first.json));
	const day = new Date().toISOString().slice(0, 10);
	assert.deepEqual([first.json.ok, first.json.archive, first.json.lines, first.json.host], [true, `.nosedive/local/katy/archive/hero-BRAIN-${day}.md`, 3, hostname()]);
	assert.equal(readFileSync(join(hero, first.json.archive), "utf8"), "# short\n\n- the session's last note\n");
	assert.equal(readFileSync(join(local, "BRAIN.md"), "utf8"), "# short\n\n- the session's last note\n", "BRAIN.md is left as it is");

	const second = await runImpl(impl, hero, { archive: true });
	assert.equal(second.json.archive, `.nosedive/local/katy/archive/hero-BRAIN-${day}-2.md`, "a same-day one is numbered, the first kept");
});
