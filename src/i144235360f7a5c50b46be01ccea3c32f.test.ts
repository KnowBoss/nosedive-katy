import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { i144235360f7a5c50b46be01ccea3c32f as disconnect } from "./i144235360f7a5c50b46be01ccea3c32f.ts";

test("disconnect <session>", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	assert.equal((await runImpl(disconnect, hero, { session: "s2" })).json.code, "taken-over");
	assert.equal((await runImpl(disconnect, hero, { session: "s1" })).json.disconnected, true);
	assert.equal((await runImpl(disconnect, hero, { session: "s1" })).json.code, "not-connected");
});
