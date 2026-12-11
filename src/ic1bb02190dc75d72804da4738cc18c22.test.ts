import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ic1bb02190dc75d72804da4738cc18c22 as impl } from "./ic1bb02190dc75d72804da4738cc18c22.ts";

test("unsettle <question> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const cwd = { cwd: hero };
	const thread = await setup.tell("land it?");
	const asked = await runCommand("ask", { session: "s1", question: "Land now?", options: ["Land", "Wait"], thread }, cwd);
	const said = await runCommand("tell", { text: "yes", thread, pilot: "test-pilot", via: "brij" }, cwd);
	await setup.wait();
	const settled = await runCommand("settle", { session: "s1", question: asked.id, option: "Land", from: said.id }, cwd);
	assert.equal((await runImpl(impl, hero, { question: asked.id as string, pilot: "test-pilot" })).json.ok, true);
	const [undo] = await setup.wait();
	assert.deepEqual([undo!.kind, undo!.action, undo!.question, undo!.answer, undo!.label], ["request", "unsettle", asked.id, settled.id, "Land"]);
	await assert.rejects(runCommand("word", { option: settled.option }, cwd), { code: "no-word" }, "the undone pick is no word");
});
