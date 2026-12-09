import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ifea8d774a0315cf193d29ec33a0cea86 as tell } from "./ifea8d774a0315cf193d29ec33a0cea86.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

test("tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--image <name>]... [--command <name>] [--instruction <text>]", async () => {
	const hero = makeHero();
	const told = await runImpl(tell, hero, { text: "what's next?", pilot: "dan", via: "bridge" });
	assert.equal(told.json.ok, true, "the pilot can tell katy something while katy is disconnected");
	const reply = await runImpl(tell, hero, { text: "and then?", pilot: "dan", thread: told.json.id });
	assert.equal(reply.json.ok, true);
	const items = (await runImpl(thread, hero)).json.items;
	assert.deepEqual(items.map((i: { status: string }) => i.status), ["queued", "queued"]);
	assert.equal(items[1].thread, told.json.id);
	assert.equal((await runImpl(tell, hero, { text: "x" })).json.code, "invalid");
});
