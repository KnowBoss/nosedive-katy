import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i632e0d69b8e65760993e01fc5ce82ddb as impl } from "./i632e0d69b8e65760993e01fc5ce82ddb.ts";

test("seen <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const asked = (await runCommand("ask", { session: "s1", question: "Ok?", options: ["Yes"] }, { cwd: hero })).thread as string;
	assert.equal((await setup.thread(asked)).new, true);
	assert.equal((await runImpl(impl, hero, { thread: asked, pilot: "test-pilot" })).json.ok, true);
	assert.equal((await setup.thread(asked)).new, false);
	assert.deepEqual(await setup.wait(), [], "seen is the pilot's alone");
});
