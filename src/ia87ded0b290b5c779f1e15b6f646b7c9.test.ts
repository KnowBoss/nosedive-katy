import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia87ded0b290b5c779f1e15b6f646b7c9 as impl } from "./ia87ded0b290b5c779f1e15b6f646b7c9.ts";

test("delete <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("forget this");
	assert.equal((await runImpl(impl, hero, { thread: told, pilot: "test-pilot" })).json.code, "invalid");
	await runCommand("close", { session: "s1", thread: told }, { cwd: hero });
	const { json } = await runImpl(impl, hero, { thread: told, pilot: "test-pilot" });
	assert.deepEqual([json.ok, json.action], [true, "deleted"]);
	assert.equal(await setup.state(told), "deleted");
});
