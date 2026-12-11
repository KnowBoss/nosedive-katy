import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ife1b027ec16e56f38185ccffff812750 as impl } from "./ife1b027ec16e56f38185ccffff812750.ts";

test("thread-request <thread> <kind> --pilot <user> [--message <id>] [--until <when>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("where is the land?");
	await setup.wait();
	const asked = await runImpl(impl, hero, { thread: told, kind: "status", pilot: "test-pilot" });
	assert.equal(asked.json.ok, true);
	assert.equal(((await setup.thread(told)) as unknown as { asked: string }).asked, "status");
	const [status] = await setup.wait();
	assert.deepEqual([status!.kind, status!.action, status!.thread, status!.history.length], ["request", "status", told, 1]);
	assert.equal((await runImpl(impl, hero, { thread: told, kind: "nap", pilot: "test-pilot" })).json.code, "invalid");
});
