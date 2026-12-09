import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ief893e0e657557908e60d093bb154e6c as impl } from "./ief893e0e657557908e60d093bb154e6c.ts";

test("rules <session>", async () => {
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero });
	// No pilot rules: nothing to confirm, and the sign-off on the core and hero rules alone.
	const { json, failed } = await runImpl(impl, hero, { session: "s1" });
	assert.equal(failed, false, json.error);
	assert.deepEqual([json.confirmed, json.open, json.signoff.rules.pilot], [[], [], []]);
});
