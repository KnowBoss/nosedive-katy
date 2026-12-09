import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i28a038124c6e5fed9e4430ac1f601ad1 as impl } from "./i28a038124c6e5fed9e4430ac1f601ad1.ts";

test("ack <session> <ids>...", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("hello");
	await setup.wait();
	const { json } = await runImpl(impl, hero, { session: "s1", ids: [told] });
	assert.deepEqual(json.heard, [told]);
	assert.equal((await runImpl(impl, hero, { session: "s2", ids: [told] })).json.code, "taken-over");
});
