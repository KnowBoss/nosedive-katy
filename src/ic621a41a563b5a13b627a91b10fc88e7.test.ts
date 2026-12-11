import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ic621a41a563b5a13b627a91b10fc88e7 as impl } from "./ic621a41a563b5a13b627a91b10fc88e7.ts";

test("reopen <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("topic");
	assert.equal((await runImpl(impl, hero, { thread: told, pilot: "test-pilot" })).json.code, "invalid");
	await runCommand("close", { session: "s1", thread: told }, { cwd: hero });
	assert.equal((await runImpl(impl, hero, { thread: told, pilot: "test-pilot" })).json.ok, true);
	assert.equal(await setup.state(told), "open");
});
