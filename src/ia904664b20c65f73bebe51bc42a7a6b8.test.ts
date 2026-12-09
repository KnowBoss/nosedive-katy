import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";

test("connect <session> [--harness <name>] [--mode <mode>] [--take-over]", async () => {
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

test("connect --mode: chat by default, hook only with an app running", async () => {
	const hero = makeHero();
	assert.equal((await runImpl(connect, hero, { session: "s1" })).json.mode, "chat");
	const refused = await runImpl(connect, hero, { session: "s2", mode: "hook", "take-over": true });
	assert.equal(refused.json.code, "no-app");
	assert.match(refused.json.error, /nosedive brij:serve/);
	startApp(hero);
	const hooked = await runImpl(connect, hero, { session: "s1", mode: "hook" });
	assert.deepEqual([hooked.json.mode, hooked.json.reconnected, hooked.json.apps[0].name], ["hook", true, "brij"]);
	assert.equal((await runImpl(connect, hero, { session: "s1", mode: "sideways" })).json.code, "invalid");
});
