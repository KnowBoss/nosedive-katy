import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ic6fc094a8e065e48a7e268c799df0465 as impl } from "./ic6fc094a8e065e48a7e268c799df0465.ts";

test("hire --pilot <user> [--name <name>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const { json } = await runImpl(impl, hero, { pilot: "test-pilot" });
	assert.match(json.name, /^[a-z]+-[a-z]+$/);
	assert.equal((await runImpl(impl, hero, { pilot: "test-pilot", name: "Not Valid" })).json.code, "invalid");
	assert.deepEqual((await setup.wait()).map((item) => item.hired), [json.name]);
});
