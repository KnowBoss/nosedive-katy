import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i2528bb307c5357d5b78e71b6fbcc6a0a as impl } from "./i2528bb307c5357d5b78e71b6fbcc6a0a.ts";

test("watch-pr --mine <state>", async () => {
	const hero = makeHero();
	const on = await runImpl(impl, hero, { mine: "on" });
	assert.deepEqual([on.failed, on.json.mine, on.json.dropped], [false, true, 0]);
	const off = await runImpl(impl, hero, { mine: "off" });
	assert.deepEqual([off.failed, off.json.mine], [false, false]);
	const bad = await runImpl(impl, hero, { mine: "maybe" });
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
});
