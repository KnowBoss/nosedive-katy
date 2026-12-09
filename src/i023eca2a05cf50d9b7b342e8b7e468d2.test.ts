import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i023eca2a05cf50d9b7b342e8b7e468d2 as impl } from "./i023eca2a05cf50d9b7b342e8b7e468d2.ts";

test("retag <session> <thread> --feat <feat>", async () => {
	const { hero, tell } = await hookedHero();
	const thread = await tell("tidy the kb");
	const r = await runImpl(impl, hero, { session: "s1", thread, feat: "01a25000-0000-7000-8000-00000000dead" });
	assert.deepEqual([r.json.ok, r.json.effort], [true, null], "no effort reaches the feat: main");
});
