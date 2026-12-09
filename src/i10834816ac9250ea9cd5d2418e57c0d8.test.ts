import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { i10834816ac9250ea9cd5d2418e57c0d8 as ask } from "./i10834816ac9250ea9cd5d2418e57c0d8.ts";

test("ask <session> <question> <options>... [--thread <id>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const asked = await runImpl(ask, hero, { session: "s1", question: "Merge PR 12?", options: ["Merge", "Hold"] });
	assert.equal(asked.json.options.length, 2);
	assert.notEqual(asked.json.options[0].id, asked.json.options[1].id);
	assert.equal((await runImpl(ask, hero, { session: "s1", question: "?", options: ["a", "a"] })).json.code, "invalid");
});

test("ask binds hints as nosedive does: --hint:<n> <hint>, under hint:", async () => {
	const { hookedHero } = await import("../lib/katy/test-hero.ts");
	const { hero } = await hookedHero();
	const { json } = await runImpl(ask, hero, { session: "s1", question: "Ship?", options: ["Ship it", "Wait"], "hint:": { "1": "tests are green" }, recommended: "Ship it" });
	assert.equal(json.ok, true, json.error);
	assert.deepEqual(json.options.map((option: { label: string; hint?: string }) => [option.label, option.hint ?? null]), [["Ship it", "tests are green"], ["Wait", null]]);
	assert.equal(json.recommended, json.options[0].id);
});
