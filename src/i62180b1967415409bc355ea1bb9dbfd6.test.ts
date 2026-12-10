import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { if68411127c975d7481575150bf483cf7 as ask } from "./if68411127c975d7481575150bf483cf7.ts";
import { i62180b1967415409bc355ea1bb9dbfd6 as answer } from "./i62180b1967415409bc355ea1bb9dbfd6.ts";

test("answer <question> <option> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const { json: q } = await runImpl(ask, hero, { session: "s1", question: "Which?", options: ["A", "B"] });
	assert.equal((await runImpl(answer, hero, { question: q.id, option: q.options[1].id })).json.code, "invalid");
	const ok = await runImpl(answer, hero, { question: q.id, option: q.options[1].id, pilot: "dan", via: "helm" });
	assert.equal(ok.json.label, "B");
	assert.equal((await runImpl(answer, hero, { question: q.id, option: q.options[0].id, pilot: "dan" })).json.code, "answered");
});
