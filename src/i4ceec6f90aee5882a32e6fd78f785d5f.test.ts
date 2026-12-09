import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { i2e6cf27d4ecb5510890d2cca693a2eab as tell } from "./i2e6cf27d4ecb5510890d2cca693a2eab.ts";
import { id23890af49fc5bb3af71a979f80a99b0 as wait } from "./id23890af49fc5bb3af71a979f80a99b0.ts";
import { i4ceec6f90aee5882a32e6fd78f785d5f as withdraw } from "./i4ceec6f90aee5882a32e6fd78f785d5f.ts";

test("withdraw <id>", async () => {
	const hero = makeHero();
	startApp(hero);
	await runImpl(connect, hero, { session: "s1", mode: "hook" });
	const a = (await runImpl(tell, hero, { text: "oops", pilot: "dan" })).json.id;
	assert.equal((await runImpl(withdraw, hero, { id: a })).json.withdrawn, true);
	assert.deepEqual((await runImpl(wait, hero, { session: "s1", timeout: "0" })).json.inbound, [], "a withdrawn message is never handed over");
	const b = (await runImpl(tell, hero, { text: "keep", pilot: "dan" })).json.id;
	await runImpl(wait, hero, { session: "s1", timeout: "1" });
	assert.equal((await runImpl(withdraw, hero, { id: b })).json.code, "read");
});
