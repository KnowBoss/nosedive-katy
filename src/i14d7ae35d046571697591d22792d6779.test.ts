import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i14d7ae35d046571697591d22792d6779 as impl } from "./i14d7ae35d046571697591d22792d6779.ts";

test("fire <name> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	assert.equal((await runImpl(impl, hero, { name: "kit-moss", pilot: "dan" })).json.ok, true);
	assert.deepEqual((await setup.wait()).map((item) => item.fired), ["kit-moss"]);
});
