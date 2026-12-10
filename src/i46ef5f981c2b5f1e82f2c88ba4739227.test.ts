import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

test("thread [--limit <n>]", async () => {
	const hero = makeHero();
	startApp(hero);
	assert.deepEqual((await runImpl(thread, hero)).json.items, []);
	await runImpl(connect, hero, { session: "s1", harness: "codex", mode: "hook" });
	const { json } = await runImpl(thread, hero, { limit: "1" });
	assert.equal(json.katy.state, "busy");
	assert.deepEqual(json.items, [{ kind: "connect", at: json.items[0].at, session: "s1", harness: "codex", mode: "hook" }]);
	assert.equal((await runImpl(thread, hero, { limit: "0" })).json.code, "invalid");
});
