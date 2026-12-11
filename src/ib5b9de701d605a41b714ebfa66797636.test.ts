import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ib5b9de701d605a41b714ebfa66797636 as impl } from "./ib5b9de701d605a41b714ebfa66797636.ts";

test("find-work <agent> <category> --pilot <user> [--hint <hint>] [--effort <name>] [--hero-pr <url>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const { json } = await runImpl(impl, hero, { agent: "ada-stone", category: "tidy", pilot: "test-pilot", heroPr: "https://x/pr/2" });
	assert.equal(json.thread, json.id);
	const [got] = await setup.wait();
	assert.deepEqual([got!.action, got!.agent, got!.category, got!.heroPr], ["find-work", "ada-stone", "tidy", "https://x/pr/2"]);
});
