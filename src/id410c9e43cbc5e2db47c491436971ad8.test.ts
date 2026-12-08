import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i996f2a9140e158f39b4214dc41d7fc66 as connect } from "./i996f2a9140e158f39b4214dc41d7fc66.ts";
import { id410c9e43cbc5e2db47c491436971ad8 as ask } from "./id410c9e43cbc5e2db47c491436971ad8.ts";

test("ask <session> <question> <options>... [--thread <id>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const asked = await runImpl(ask, hero, { session: "s1", question: "Merge PR 12?", options: ["Merge", "Hold"] });
	assert.equal(asked.json.options.length, 2);
	assert.notEqual(asked.json.options[0].id, asked.json.options[1].id);
	assert.equal((await runImpl(ask, hero, { session: "s1", question: "?", options: ["a", "a"] })).json.code, "invalid");
});
