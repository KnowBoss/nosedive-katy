import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ic6fc094a8e065e48a7e268c799df0465 as hire } from "./ic6fc094a8e065e48a7e268c799df0465.ts";
import { i14d7ae35d046571697591d22792d6779 as impl } from "./i14d7ae35d046571697591d22792d6779.ts";

test("fire <name> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	assert.equal((await runImpl(impl, hero, { name: "kit-moss", pilot: "test-pilot" })).json.code, "missing", "only a name on the roster");
	await runImpl(hire, hero, { name: "kit-moss", pilot: "test-pilot" });
	assert.equal((await runImpl(impl, hero, { name: "kit-moss", pilot: "test-pilot" })).json.ok, true);
	assert.deepEqual((await setup.wait()).map((item) => item.fired ?? item.hired), ["kit-moss", "kit-moss"]);
	assert.equal((await runImpl(impl, hero, { name: "ada-stone", pilot: "test-pilot" })).json.code, "last", "never the last");
});
