import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { i44d8057f990f562eb156a2a4abc74341 as tell } from "./i44d8057f990f562eb156a2a4abc74341.ts";
import { ib12f89fef49856388936141bafdcf299 as wait } from "./ib12f89fef49856388936141bafdcf299.ts";

test("wait <session> [--timeout <seconds>] [--no-ack]", async () => {
	const hero = makeHero();
	startApp(hero);
	await runImpl(connect, hero, { session: "s1", mode: "hook" });
	const empty = await runImpl(wait, hero, { session: "s1", timeout: "0" });
	assert.deepEqual(empty.json.inbound, []);
	await runImpl(tell, hero, { text: "start my day", pilot: "test-pilot" });
	const got = await runImpl(wait, hero, { session: "s1", timeout: "5" });
	assert.equal(got.json.inbound.length, 1);
	assert.equal(got.json.inbound[0].text, "start my day");
	assert.equal((await runImpl(wait, hero, { session: "s1", timeout: "nope" })).json.code, "invalid");
});

test("wait leaves katy busy, not listening, once it returns", async () => {
	const hero = makeHero();
	startApp(hero);
	await runImpl(connect, hero, { session: "s1", mode: "hook" });
	await runImpl(wait, hero, { session: "s1", timeout: "0" });
	const { i5634fd2ac27a5c3e8732db5c7254f11e: status } = await import("./i5634fd2ac27a5c3e8732db5c7254f11e.ts");
	assert.equal((await runImpl(status, hero)).json.katy.state, "busy");
});
