import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i37ad44d5316755b887449457a0ba9ef9 as impl } from "./i37ad44d5316755b887449457a0ba9ef9.ts";

test("park <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("dark mode, some day");
	await setup.wait();
	const { json } = await runImpl(impl, hero, { thread: told, pilot: "test-pilot", via: "brij" });
	assert.deepEqual([json.ok, json.parked, json.changed], [true, true, true]);
	// What a Sweep reads: the thread list marks it parked, by the pilot; katy hears nothing.
	const shown = await setup.thread(told) as Record<string, unknown>;
	assert.deepEqual([shown.parked, shown.parkedAt, shown.parkedBy], [true, json.at, "pilot"]);
	assert.deepEqual(await setup.wait(), []);
	assert.equal((await runImpl(impl, hero, { thread: "01a26084-0000-7000-8000-000000000001", pilot: "test-pilot", via: "brij" })).json.code, "missing");
});
