import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i996f2a9140e158f39b4214dc41d7fc66 as connect } from "./i996f2a9140e158f39b4214dc41d7fc66.ts";
import { i66186f586c565b7d87b287e67bf44d86 as say } from "./i66186f586c565b7d87b287e67bf44d86.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

test("say <session> <text> [--thread <id>]", async () => {
	const hero = makeHero();
	assert.equal((await runImpl(say, hero, { session: "s1", text: "hi" })).json.code, "not-connected");
	await runImpl(connect, hero, { session: "s1" });
	const said = await runImpl(say, hero, { session: "s1", text: "Good morning" });
	assert.equal(said.json.ok, true);
	const items = (await runImpl(thread, hero)).json.items;
	assert.equal(items.at(-1).from, "katy");
	assert.equal(items.at(-1).text, "Good morning");
	assert.equal((await runImpl(say, hero, { session: "s1", text: "x", thread: "nope" })).json.code, "invalid");
});
