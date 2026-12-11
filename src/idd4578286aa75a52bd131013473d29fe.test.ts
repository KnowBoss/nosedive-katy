import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { idd4578286aa75a52bd131013473d29fe as impl } from "./idd4578286aa75a52bd131013473d29fe.ts";

test("settle <session> <question> <option> --from <message>", async () => {
	const { hero, ...setup } = await hookedHero();
	const cwd = { cwd: hero };
	const thread = await setup.tell("land it?");
	const asked = await runCommand("ask", { session: "s1", question: "Land now?", options: ["Land", "Wait"], thread }, cwd);
	const said = await runCommand("tell", { text: "your rec, wait", thread, pilot: "test-pilot", via: "brij" }, cwd);
	await setup.wait();
	const settled = await runImpl(impl, hero, { session: "s1", question: asked.id as string, option: "wait", from: said.id as string });
	assert.equal(settled.json.ok, true);
	assert.deepEqual([settled.json.label, settled.json.via, settled.json.from], ["Wait", "text", said.id]);
	const { word } = await runCommand("word", { option: settled.json.option }, cwd) as { word: Record<string, string> };
	assert.deepEqual([word.label, word.via, word.from], ["Wait", "text", said.id]);
	assert.deepEqual(await setup.wait(), [], "katy settled it: nothing handed back");
});
