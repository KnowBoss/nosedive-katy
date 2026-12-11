import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { if8903061828c5672a9b6539c591523ec as ask } from "./if8903061828c5672a9b6539c591523ec.ts";
import { i62180b1967415409bc355ea1bb9dbfd6 as answer } from "./i62180b1967415409bc355ea1bb9dbfd6.ts";

test("answer <question> <option> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const { json: q } = await runImpl(ask, hero, { session: "s1", question: "Which?", options: ["A", "B"] });
	assert.equal((await runImpl(answer, hero, { question: q.id, option: q.options[1].id })).json.code, "invalid");
	const ok = await runImpl(answer, hero, { question: q.id, option: q.options[1].id, pilot: "test-pilot", via: "helm" });
	assert.equal(ok.json.label, "B");
	assert.equal((await runImpl(answer, hero, { question: q.id, option: q.options[0].id, pilot: "test-pilot" })).json.code, "answered");
});
