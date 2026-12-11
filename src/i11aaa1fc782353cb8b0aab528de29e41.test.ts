import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { if8903061828c5672a9b6539c591523ec as ask } from "./if8903061828c5672a9b6539c591523ec.ts";
import { i62180b1967415409bc355ea1bb9dbfd6 as answer } from "./i62180b1967415409bc355ea1bb9dbfd6.ts";
import { i11aaa1fc782353cb8b0aab528de29e41 as word } from "./i11aaa1fc782353cb8b0aab528de29e41.ts";

test("word <option>", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const { json: q } = await runImpl(ask, hero, { session: "s1", question: "Push?", options: ["Push", "Wait"] });
	const none = await runImpl(word, hero, { option: q.options[0].id });
	assert.equal(none.failed, true);
	assert.equal(none.json.code, "no-word");
	await runImpl(answer, hero, { question: q.id, option: q.options[0].id, pilot: "test-pilot" });
	assert.equal((await runImpl(word, hero, { option: q.options[0].id })).json.word.label, "Push");
	assert.equal((await runImpl(word, hero, { option: q.options[1].id })).failed, true);
});
