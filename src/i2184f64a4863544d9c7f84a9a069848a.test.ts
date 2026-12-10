import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { i2184f64a4863544d9c7f84a9a069848a as say } from "./i2184f64a4863544d9c7f84a9a069848a.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

test("say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>]", async () => {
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
