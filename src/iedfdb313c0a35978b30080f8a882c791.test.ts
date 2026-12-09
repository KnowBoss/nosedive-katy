import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { iedfdb313c0a35978b30080f8a882c791 as impl } from "./iedfdb313c0a35978b30080f8a882c791.ts";

test("assess [--repos <names>] [--baseline-until <date>]", async () => {
	const hero = makeHero();
	const r = await runImpl(impl, hero, { baselineUntil: "2026-11-01", repos: "nope" });
	assert.equal(r.json.ok, true);
	assert.deepEqual(r.json.unread, [{ repo: "nope", why: "no repo doc of the hero has that name or id", code: "no-doc" }]);
	assert.equal((await runImpl(impl, hero, { baselineUntil: "11/01/2026" })).json.code, "invalid");
	assert.equal((await runImpl(impl, hero, {})).json.code, "invalid", "no katy repo doc, no KATY.md: a baseline must be given");
});
