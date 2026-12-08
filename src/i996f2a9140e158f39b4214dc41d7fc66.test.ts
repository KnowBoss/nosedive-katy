import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i996f2a9140e158f39b4214dc41d7fc66 as connect } from "./i996f2a9140e158f39b4214dc41d7fc66.ts";

test("connect <session> [--harness <name>] [--take-over]", async () => {
	const hero = makeHero();
	const first = await runImpl(connect, hero, { session: "s1", harness: "codex" });
	assert.equal(first.json.ok, true);
	assert.equal(first.json.harness, "codex");
	const refused = await runImpl(connect, hero, { session: "s2" });
	assert.equal(refused.failed, true);
	assert.equal(refused.json.code, "taken");
	const taken = await runImpl(connect, hero, { session: "s2", "take-over": true });
	assert.equal(taken.json.tookOver, "s1");
});
