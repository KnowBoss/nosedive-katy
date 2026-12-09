import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i26e1a467684b52c08ab6fb3b6e6c84d4 as impl } from "./i26e1a467684b52c08ab6fb3b6e6c84d4.ts";

test("close <session> <thread>", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("done?");
	const { json } = await runImpl(impl, hero, { session: "s1", thread: told });
	assert.deepEqual([json.ok, json.action], [true, "closed"]);
	assert.equal(await setup.state(told), "resolved");
});
