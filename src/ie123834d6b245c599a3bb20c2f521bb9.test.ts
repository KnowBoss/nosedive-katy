import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ie123834d6b245c599a3bb20c2f521bb9 as impl } from "./ie123834d6b245c599a3bb20c2f521bb9.ts";

test("retag <session> <thread> <effort>", async () => {
	const { hero, tell } = await hookedHero();
	const thread = await tell("tidy the kb");
	const r = await runImpl(impl, hero, { session: "s1", thread, effort: "alpha" });
	assert.deepEqual([r.json.ok, r.json.effort, r.json.changed], [true, "alpha", true]);
	assert.equal((await runImpl(impl, hero, { session: "s1", thread, effort: "alpha" })).json.changed, false);
});
