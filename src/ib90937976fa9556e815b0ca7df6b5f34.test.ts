import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ib90937976fa9556e815b0ca7df6b5f34 as impl } from "./ib90937976fa9556e815b0ca7df6b5f34.ts";

/** The pilot asks katy to find work: the find-work thread's id, the only kind a proposal goes in. */
async function findWork(hero: string) {
	const { runCommand } = await import("../lib/katy/commands.ts");
	return (await runCommand("find-work", { agent: "ada-stone", category: "tidy", pilot: "test-pilot", via: "brij" }, { cwd: hero })).thread as string;
}

test("propose <session> <text> [--thread <id>] [--reply-to <id>]", async () => {
	const { hero } = await hookedHero();
	const asked = await findWork(hero);
	const { json } = await runImpl(impl, hero, { session: "s1", text: "Fix the flaky test", thread: asked });
	assert.equal(json.thread, asked);
	assert.equal((await runImpl(impl, hero, { session: "s1", text: "x" })).json.code, "invalid", "neither --thread nor --reply-to");
});

test("propose refuses a thread that isn't a find-work thread, pointing to katy:ask", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("find me work");
	const refused = (await runImpl(impl, hero, { session: "s1", text: "Fix the flaky test", thread: told })).json;
	assert.deepEqual([refused.code, /katy:ask/.test(refused.error)], ["not-find-work", true]);
});

test("propose --thread naming no thread is missing, and its hint names the find-work thread, never leaving --thread off", async () => {
	const { hero } = await hookedHero();
	const refused = await runImpl(impl, hero, { session: "s1", text: "Fix the flaky test", thread: "01a26000-0000-7000-8000-000000000ac1" });
	assert.deepEqual([refused.failed, refused.json.code], [true, "missing"]);
	assert.match(refused.json.error, /find-work thread's id/);
	assert.doesNotMatch(refused.json.error, /leave --thread off/, "a proposal can't start a thread");
});

test("propose into a deleted find-work thread is refused as deleted, its hint never starting a new thread (#263)", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero } = await hookedHero();
	const asked = await findWork(hero);
	await runCommand("close", { thread: asked, pilot: "test-pilot", via: "brij" }, { cwd: hero });
	await runCommand("delete", { thread: asked, pilot: "test-pilot", via: "brij" }, { cwd: hero });
	const refused = await runImpl(impl, hero, { session: "s1", text: "Fix the flaky test", thread: asked });
	assert.deepEqual([refused.failed, refused.json.code], [true, "deleted"]);
	assert.match(refused.json.error, /live find-work thread/);
	assert.doesNotMatch(refused.json.error, /start a new thread/, "a proposal can't start a thread");
});

test("propose --reply-to names the pilot's message it answers: its thread, replyTo on the item (katy-ask-anchoring)", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await hookedHero();
	const thread = await findWork(hero);
	await runCommand("tell", { text: "something small, please", thread, pilot: "test-pilot", via: "brij" }, { cwd: hero });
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
