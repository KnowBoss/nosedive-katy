import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ieba31340cc8d584d89886e8e9afe774f as impl } from "./ieba31340cc8d584d89886e8e9afe774f.ts";

test("proposal-approve <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const thread = (await runCommand("find-work", { agent: "ada-stone", category: "tidy", pilot: "test-pilot" }, { cwd: hero })).thread as string;
	assert.equal((await runImpl(impl, hero, { thread, pilot: "test-pilot" })).json.code, "missing");
	await runCommand("propose", { session: "s1", text: "Drop dead code", thread }, { cwd: hero });
	assert.equal((await runImpl(impl, hero, { thread, pilot: "test-pilot" })).json.ok, true);
	assert.deepEqual((await setup.wait()).map((item) => item.action), ["find-work", "find-work-approve"]);
});
