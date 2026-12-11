import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ib0d7050bf51a5fce8b30e5d2b5ed5152 as impl } from "./ib0d7050bf51a5fce8b30e5d2b5ed5152.ts";

test("help-request <thread> --pilot <user> [--message <id>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("is the land safe?");
	await setup.wait();
	const asked = await runImpl(impl, hero, { thread: told, message: told, pilot: "test-pilot" });
	assert.equal(asked.json.ok, true);
	assert.equal(asked.json.about, "message");
	assert.equal(((await setup.thread(told)) as unknown as { asked: string }).asked, "help");
	const [help] = await setup.wait();
	assert.deepEqual([help!.kind, help!.action, help!.thread, help!.message, help!.text], ["request", "help", told, told, "is the land safe?"]);
});
