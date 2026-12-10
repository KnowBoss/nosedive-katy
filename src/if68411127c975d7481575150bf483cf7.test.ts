import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { if68411127c975d7481575150bf483cf7 as ask } from "./if68411127c975d7481575150bf483cf7.ts";

test("ask <session> <question> <options>... [--thread <id>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const asked = await runImpl(ask, hero, { session: "s1", question: "Merge PR 12?", options: ["Merge", "Hold"] });
	assert.equal(asked.json.options.length, 2);
	assert.notEqual(asked.json.options[0].id, asked.json.options[1].id);
	assert.equal((await runImpl(ask, hero, { session: "s1", question: "?", options: ["a", "a"] })).json.code, "invalid");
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
