import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { i593b05d433fe51e6930e030cdabb32ee as say } from "./i593b05d433fe51e6930e030cdabb32ee.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

test("say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan]", async () => {
	const hero = makeHero();
	assert.equal((await runImpl(say, hero, { session: "s1", text: "hi" })).json.code, "not-connected");
	await runImpl(connect, hero, { session: "s1" });
	const said = await runImpl(say, hero, { session: "s1", text: "Good morning" });
	assert.equal(said.json.ok, true);
	const items = (await runImpl(thread, hero)).json.items;
	assert.equal(items.at(-1).from, "katy");
	assert.equal(items.at(-1).text, "Good morning");
	assert.equal((await runImpl(say, hero, { session: "s1", text: "x", thread: "nope" })).json.code, "invalid");
	// A plan answers the pilot's ✓ (a carry-on): with no --reply-to, or replying to anything else, it is refused.
	assert.equal((await runImpl(say, hero, { session: "s1", text: "plan", thread: said.json.thread, plan: true })).json.code, "invalid");
});
