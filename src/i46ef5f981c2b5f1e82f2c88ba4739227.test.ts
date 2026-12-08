import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i996f2a9140e158f39b4214dc41d7fc66 as connect } from "./i996f2a9140e158f39b4214dc41d7fc66.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

test("thread [--limit <n>]", async () => {
	const hero = makeHero();
	assert.deepEqual((await runImpl(thread, hero)).json.items, []);
	await runImpl(connect, hero, { session: "s1", harness: "codex" });
	const { json } = await runImpl(thread, hero, { limit: "1" });
	assert.equal(json.katy.state, "busy");
	assert.deepEqual(json.items, [{ kind: "connect", at: json.items[0].at, session: "s1", harness: "codex" }]);
	assert.equal((await runImpl(thread, hero, { limit: "0" })).json.code, "invalid");
});
