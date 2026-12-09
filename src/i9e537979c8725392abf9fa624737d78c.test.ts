import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { i9e537979c8725392abf9fa624737d78c as ask } from "./i9e537979c8725392abf9fa624737d78c.ts";

test("ask <session> <question> <options>... [--thread <id>] [--hint <hint>]... [--recommended <label>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const asked = await runImpl(ask, hero, { session: "s1", question: "Merge PR 12?", options: ["Merge", "Hold"] });
	assert.equal(asked.json.options.length, 2);
	assert.notEqual(asked.json.options[0].id, asked.json.options[1].id);
	assert.equal((await runImpl(ask, hero, { session: "s1", question: "?", options: ["a", "a"] })).json.code, "invalid");
});
