import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i6ec023ea84e858c08f821f29c2827be4 as impl } from "./i6ec023ea84e858c08f821f29c2827be4.ts";

test("close-request <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("topic");
	await setup.wait();
	assert.equal((await runImpl(impl, hero, { thread: told, pilot: "test-pilot" })).json.ok, true);
	assert.equal((await setup.thread(told)).checking, true);
	assert.deepEqual((await setup.wait()).map((item) => [item.kind, item.action]), [["request", "close"]]);
});
