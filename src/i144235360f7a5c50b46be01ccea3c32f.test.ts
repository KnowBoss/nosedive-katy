import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { i144235360f7a5c50b46be01ccea3c32f as disconnect } from "./i144235360f7a5c50b46be01ccea3c32f.ts";

test("disconnect <session>", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	assert.equal((await runImpl(disconnect, hero, { session: "s2" })).json.code, "taken-over");
	assert.equal((await runImpl(disconnect, hero, { session: "s1" })).json.disconnected, true);
	assert.equal((await runImpl(disconnect, hero, { session: "s1" })).json.code, "not-connected");
});
