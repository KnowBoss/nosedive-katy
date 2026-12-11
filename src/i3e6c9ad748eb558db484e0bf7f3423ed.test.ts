import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i3e6c9ad748eb558db484e0bf7f3423ed as impl } from "./i3e6c9ad748eb558db484e0bf7f3423ed.ts";

test("proposal-decline <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const thread = (await runCommand("find-work", { agent: "ada-stone", category: "tidy", pilot: "test-pilot" }, { cwd: hero })).thread as string;
	await runCommand("propose", { session: "s1", text: "Drop dead code", thread }, { cwd: hero });
	assert.equal((await runImpl(impl, hero, { thread, pilot: "test-pilot" })).json.ok, true);
	assert.deepEqual((await setup.wait()).map((item) => item.action), ["find-work", "find-work-decline"]);
});
