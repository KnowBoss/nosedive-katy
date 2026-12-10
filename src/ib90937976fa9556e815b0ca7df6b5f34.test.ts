import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ib90937976fa9556e815b0ca7df6b5f34 as impl } from "./ib90937976fa9556e815b0ca7df6b5f34.ts";

test("propose <session> <text> [--thread <id>] [--reply-to <id>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("find me work");
	const { json } = await runImpl(impl, hero, { session: "s1", text: "Fix the flaky test", thread: told });
	assert.equal(json.thread, told);
	assert.equal((await runImpl(impl, hero, { session: "s1", text: "x" })).json.code, "invalid", "neither --thread nor --reply-to");
});

test("propose --reply-to names the pilot's message it answers: its thread, replyTo on the item (katy-ask-anchoring)", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await hookedHero();
	const thread = await setup.tell("find me work");
	const items = async () => (await runCommand("thread", {}, { cwd: hero })).items as Record<string, any>[];
	const message = (await items()).find((item) => item.kind === "message" && item.from === "pilot")!;
	const { json } = await runImpl(impl, hero, { session: "s1", text: "Fix the flaky test", "reply-to": message.id });
	assert.equal(json.ok, true, json.error);
	assert.equal(json.thread, thread);
	const proposal = (await items()).find((item) => item.id === json.id)!;
	assert.deepEqual([proposal.proposal, proposal.replyTo], [true, message.id]);
	const other = await setup.tell("elsewhere");
	assert.equal((await runImpl(impl, hero, { session: "s1", text: "x", "reply-to": message.id, thread: other })).json.code, "thread-mismatch");
});
