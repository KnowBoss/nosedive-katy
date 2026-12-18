import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i386b1d2a4f9959c38013f9e553fe70c2 as read } from "./i386b1d2a4f9959c38013f9e553fe70c2.ts";

test("approve-wait", async () => {
	const hero = makeHero();
	const local = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }).local;
	const shell = { KATY_SESSION: undefined, KATY_TOKEN: undefined };
	// The default, 5 minutes, with its bounds; open to anyone.
	assert.deepEqual((await runImpl(read, hero, {}, shell)).json, { ok: true, approveWait: { waitMs: 300_000, seconds: 300, source: "default", minSeconds: 5, maxSeconds: 500 } });
	// KATY.md's line counts while no setting is made, clamped to 500 s.
	writeFileSync(join(local, "KATY.md"), "- **Approve wait**: 2m\n");
	assert.deepEqual([(await runImpl(read, hero, {}, shell)).json.approveWait.seconds, (await runImpl(read, hero, {}, shell)).json.approveWait.source], [120, "katy-md"]);
	writeFileSync(join(local, "KATY.md"), "- **Approve wait**: 20m\n");
	assert.equal((await runImpl(read, hero, {}, shell)).json.approveWait.seconds, 500);
	// The setting wins over the line; katy's own session reads it too.
	await runCommand("approve-wait", { seconds: "45" }, { cwd: hero });
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const bySession = (await runImpl(read, hero)).json;
	assert.deepEqual([bySession.approveWait.seconds, bySession.approveWait.source], [45, "setting"]);
});
