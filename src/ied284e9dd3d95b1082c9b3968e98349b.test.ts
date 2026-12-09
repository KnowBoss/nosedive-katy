import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { ied284e9dd3d95b1082c9b3968e98349b as say } from "./ied284e9dd3d95b1082c9b3968e98349b.ts";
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
