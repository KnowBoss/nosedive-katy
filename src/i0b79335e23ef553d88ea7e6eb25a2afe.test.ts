import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i0b79335e23ef553d88ea7e6eb25a2afe as start } from "./i0b79335e23ef553d88ea7e6eb25a2afe.ts";

test("build start <thing>... [--feat <id>] [--session <id>]", async () => {
	const hero = makeHero();
	const { json, failed } = await runImpl(start, hero, { thing: ["a", "hello", "action"], session: "s1" });
	assert.equal(failed, false, json.error);
	assert.match(json.build.id, /^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/, "the date and random hex, nothing from the thing's text");
	assert.deepEqual([json.build.thing, json.build.status, json.build.feat, json.build.session], ["a hello action", "shaping", null, "s1"]);
	const again = (await runImpl(start, hero, { thing: "a hello action", feat: "01a25c9e" })).json.build;
	assert.notEqual(again.id, json.build.id, "the same thing again gets its own id");
	assert.equal(again.status, "building", "a known feat skips shaping");
	assert.equal((await runImpl(start, hero, {})).json.code, "invalid");
});
