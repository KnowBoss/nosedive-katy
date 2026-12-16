import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i767b4ea09a08521f99382949851ba38b as impl } from "./i767b4ea09a08521f99382949851ba38b.ts";

test("dismiss <question> --pilot <user> [--by <id>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const cwd = { cwd: hero };
	const thread = await setup.tell("ship it?");
	const asked = await runCommand("ask", { session: "s1", question: "Ship A or B?", options: ["A", "B"], thread }, cwd);
	const newer = await runCommand("say", { session: "s1", text: "Never mind: A is out, shipping B.", thread }, cwd);
	await setup.wait();
	const { json } = await runImpl(impl, hero, { question: asked.id as string, by: newer.id as string, pilot: "test-pilot" });
	assert.equal(json.ok, true, json.error);
	const [heard] = await setup.wait();
	assert.deepEqual([heard!.kind, heard!.action, heard!.question, heard!.by], ["request", "dismiss", asked.id, newer.id]);
	const item = ((await runCommand("thread", {}, cwd)).items as Record<string, any>[]).find((one) => one.id === asked.id)!;
	assert.deepEqual([item.superseded, item.dismissed, item.supersededBy, item.answer], [true, true, newer.id, undefined]);
	assert.equal((await runImpl(impl, hero, { question: asked.id as string, pilot: "test-pilot" })).json.code, "superseded", "once");
});
