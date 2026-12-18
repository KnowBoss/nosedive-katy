import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { id6625cbaafb3517d9dc616ba01ef9a25 as ask } from "./id6625cbaafb3517d9dc616ba01ef9a25.ts";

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

test("ask --thread naming no thread is refused as missing, as --reply-to is, and writes nothing", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero } = await (await import("../lib/katy/test-hero.ts")).hookedHero();
	const before = await runCommand("thread", {}, { cwd: hero });
	const unknown = await runImpl(ask, hero, { session: "s1", question: "Which one?", options: ["A", "B"], thread: "01a26000-0000-7000-8000-000000000abc" });
	assert.deepEqual([unknown.failed, unknown.json.code], [true, "missing"]);
	assert.match(unknown.json.error, /There is no thread 01a26000-0000-7000-8000-000000000abc/);
	const after = await runCommand("thread", {}, { cwd: hero });
	assert.deepEqual([(after.items as unknown[]).length, (after.threads as unknown[]).length], [(before.items as unknown[]).length, (before.threads as unknown[]).length], "no question, no stray thread");
	const started = await runImpl(ask, hero, { session: "s1", question: "Start?", options: ["a"] });
	const known = await runImpl(ask, hero, { session: "s1", question: "Then?", options: ["a"], thread: started.json.thread });
	assert.deepEqual([known.json.ok, known.json.thread], [true, started.json.thread], "a thread that exists still takes it");
});

test("ask into a deleted thread is refused as deleted and writes nothing; a closed thread still takes it (#263)", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await (await import("../lib/katy/test-hero.ts")).hookedHero();
	const pilot = { pilot: "test-pilot", via: "brij" };
	const told = await setup.tell("which one?");
	const kept = await setup.tell("and then?");
	await runCommand("close", { thread: told, ...pilot }, { cwd: hero });
	await runCommand("close", { thread: kept, ...pilot }, { cwd: hero });
	await runCommand("delete", { thread: told, ...pilot }, { cwd: hero });
	const before = (await runCommand("thread", {}, { cwd: hero })).items as unknown[];
	const refused = await runImpl(ask, hero, { session: "s1", question: "A or B?", options: ["A", "B"], thread: told });
	assert.deepEqual([refused.failed, refused.json.code], [true, "deleted"]);
	assert.match(refused.json.error, /start a new thread/);
	assert.equal(((await runCommand("thread", {}, { cwd: hero })).items as unknown[]).length, before.length, "no question written");
	const closed = await runImpl(ask, hero, { session: "s1", question: "Reopen it?", options: ["Yes", "No"], thread: kept });
	assert.deepEqual([closed.json.ok, closed.json.thread], [true, kept], "a closed thread that isn't deleted still takes it");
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
