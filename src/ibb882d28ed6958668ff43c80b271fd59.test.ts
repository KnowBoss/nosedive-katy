import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i37ad44d5316755b887449457a0ba9ef9 as park } from "./i37ad44d5316755b887449457a0ba9ef9.ts";
import { ibb882d28ed6958668ff43c80b271fd59 as impl } from "./ibb882d28ed6958668ff43c80b271fd59.ts";

test("unpark <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("dark mode, some day");
	await setup.wait();
	await runImpl(park, hero, { thread: told, pilot: "test-pilot", via: "brij" });
	const { json } = await runImpl(impl, hero, { thread: told, pilot: "test-pilot", via: "brij" });
	assert.deepEqual([json.ok, json.parked, json.changed], [true, false, true]);
	// A Sweep reviews it again; katy hears nothing.
	assert.equal((await setup.thread(told) as Record<string, unknown>).parked, undefined);
	assert.deepEqual(await setup.wait(), []);
});
