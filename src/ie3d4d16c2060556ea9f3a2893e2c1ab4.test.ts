import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ie3d4d16c2060556ea9f3a2893e2c1ab4 as impl } from "./ie3d4d16c2060556ea9f3a2893e2c1ab4.ts";

test("watch-pr --drop <watch>", async () => {
	const hero = makeHero();
	const none = await runImpl(impl, hero, { drop: "0123abcd" });
	assert.deepEqual([none.failed, none.json.code], [true, "missing"]);
	const bad = await runImpl(impl, hero, { drop: "not-an-id!" });
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
});
