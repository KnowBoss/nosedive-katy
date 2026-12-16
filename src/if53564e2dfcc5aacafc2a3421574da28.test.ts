import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { if53564e2dfcc5aacafc2a3421574da28 as ask } from "./if53564e2dfcc5aacafc2a3421574da28.ts";

test("ask <session> <question> <options>... [--thread <id>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const asked = await runImpl(ask, hero, { session: "s1", question: "Merge PR 12?", options: ["Merge", "Hold"] });
	assert.equal(asked.json.options.length, 2);
	assert.notEqual(asked.json.options[0].id, asked.json.options[1].id);
	assert.equal((await runImpl(ask, hero, { session: "s1", question: "?", options: ["a", "a"] })).json.code, "invalid");
	assert.equal((await runImpl(ask, hero, { session: "s1", question: "?", options: ["a"], feat: "01a25000-0000-7000-8000-00000000dead" })).json.code, "no-feat", "a feat names a doc the hero holds");
});

test("ask binds hints as nosedive does: --hint:<n> <hint>, under hint:", async () => {
	const { hookedHero } = await import("../lib/katy/test-hero.ts");
	const { hero } = await hookedHero();
	const { json } = await runImpl(ask, hero, { session: "s1", question: "Ship?", options: ["Ship it", "Wait"], "hint:": { "1": "tests are green" }, recommended: "Ship it" });
	assert.equal(json.ok, true, json.error);
	assert.deepEqual(json.options.map((option: { label: string; hint?: string }) => [option.label, option.hint ?? null]), [["Ship it", "tests are green"], ["Wait", null]]);
	assert.equal(json.recommended, json.options[0].id);
});

test("ask --title starts a titled thread, as say does; a title with --thread is refused", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero } = await (await import("../lib/katy/test-hero.ts")).hookedHero();
	const { json } = await runImpl(ask, hero, { session: "s1", question: "Which PR first?", options: ["#12", "#13"], title: "PR order" });
	assert.equal(json.ok, true, json.error);
	assert.equal(json.thread, json.id, "the question starts its own thread");
	assert.equal(json.title, "PR order");
	const threads = (await runCommand("thread", {}, { cwd: hero })).threads as { id: string; title?: string }[];
	assert.equal(threads.find((one) => one.id === json.id)?.title, "PR order", "the thread is named by the title");
	const both = await runImpl(ask, hero, { session: "s1", question: "And?", options: ["a"], title: "T", thread: json.id });
	assert.deepEqual([both.failed, both.json.code], [true, "invalid"]);
});

test("ask --reply-to names the pilot's message it answers: in its thread, replyTo on the item, the message answered (katy-ask-anchoring)", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await (await import("../lib/katy/test-hero.ts")).hookedHero();
	const cwd = { cwd: hero };
	const thread = await setup.tell("which policy?");
	const told = ((await runCommand("thread", {}, cwd)).items as Record<string, any>[]).find((item) => item.kind === "message" && item.from === "pilot" && item.text === "which policy?")!;
	const { json } = await runImpl(ask, hero, { session: "s1", question: "Rebase only?", options: ["Yes", "No"], "reply-to": told.id });
	assert.equal(json.ok, true, json.error);
	assert.deepEqual([json.thread, json.replyTo], [thread, told.id], "it goes in the message's thread, naming it");
	const items = (await runCommand("thread", {}, cwd)).items as Record<string, any>[];
	assert.equal(items.find((item) => item.id === json.id)?.replyTo, told.id, "the item carries replyTo");
	assert.equal(items.find((item) => item.id === told.id)?.status, "answered", "the pilot's message reads answered");
	// A --thread naming another thread is a mix-up; a title starts a thread; an unknown id is missing.
	const other = await setup.tell("elsewhere");
	const mixed = await runImpl(ask, hero, { session: "s1", question: "?", options: ["a"], "reply-to": told.id, thread: other });
	assert.deepEqual([mixed.failed, mixed.json.code], [true, "thread-mismatch"]);
	const titled = await runImpl(ask, hero, { session: "s1", question: "?", options: ["a"], "reply-to": told.id, title: "T" });
	assert.deepEqual([titled.failed, titled.json.code], [true, "invalid"]);
	const missing = await runImpl(ask, hero, { session: "s1", question: "?", options: ["a"], "reply-to": "01a260d7-0000-7000-8000-000000000000" });
	assert.deepEqual([missing.failed, missing.json.code], [true, "missing"]);
	// Without --reply-to, a question in the thread names nothing: an app doesn't hang it under the pilot's newest message.
	const plain = await runImpl(ask, hero, { session: "s1", question: "Also?", options: ["a"], thread });
	assert.equal(((await runCommand("thread", {}, cwd)).items as Record<string, any>[]).find((item) => item.id === plain.json.id)?.replyTo, undefined);
});

test("ask that starts a thread without --title names it from its question (katy-thread-titles)", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero } = await (await import("../lib/katy/test-hero.ts")).hookedHero();
	const { json } = await runImpl(ask, hero, { session: "s1", question: "Which of the two open PRs should land first, given both touch the bridge?", options: ["#12", "#13"] });
	assert.equal(json.ok, true, json.error);
	assert.deepEqual([json.title, json.titleDerived], ["Which of the two open PRs should land first, given both…", true]);
	const view = await runCommand("thread", {}, { cwd: hero });
	const started = (view.threads as { id: string; title?: string; titleDerived?: true }[]).find((one) => one.id === json.id);
	assert.deepEqual([started?.title, started?.titleDerived], [json.title, true], "the thread is marked derived, so an app can show the question instead");
	assert.equal((view.items as Record<string, any>[]).find((item) => item.id === json.id)?.titleDerived, true, "so is the question item");
	const inThread = await runImpl(ask, hero, { session: "s1", question: "And then?", options: ["a"], thread: json.id });
	assert.equal(inThread.json.title, undefined);
});

test("ask --supersedes closes katy's earlier open questions in the thread, unanswered; comma-separated ids; refused outside the thread", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero } = await (await import("../lib/katy/test-hero.ts")).hookedHero();
	const first = (await runImpl(ask, hero, { session: "s1", question: "Ship A or B?", options: ["A", "B"], title: "Ship" })).json;
	const second = (await runImpl(ask, hero, { session: "s1", question: "Ship A or B, really?", options: ["A", "B"], thread: first.thread })).json;
	const titled = await runImpl(ask, hero, { session: "s1", question: "?", options: ["a"], title: "T", supersedes: first.id });
	assert.deepEqual([titled.failed, titled.json.code], [true, "invalid"], "a re-ask goes in the old question's thread");
	const { json } = await runImpl(ask, hero, { session: "s1", question: "Ship A, B or C?", options: ["A", "B", "C"], thread: first.thread, supersedes: `${first.id},${second.id}` });
	assert.equal(json.ok, true, json.error);
	assert.deepEqual(json.supersedes, [first.id, second.id]);
	const items = (await runCommand("thread", {}, { cwd: hero })).items as Record<string, any>[];
	for (const old of [first, second]) {
		const item = items.find((one) => one.id === old.id)!;
		assert.deepEqual([item.superseded, item.supersededBy, item.answer], [true, json.id, undefined]);
	}
	assert.equal(items.find((one) => one.id === json.id)!.superseded, undefined, "the re-ask is open");
});
