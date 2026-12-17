import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { draftsDir } from "../lib/katy/cli.ts";
import { findHero } from "../lib/katy/hero.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { idf10a3c580935fad9c4c2cbd1f473d8e as askFile } from "./idf10a3c580935fad9c4c2cbd1f473d8e.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

const QUESTION = "Which goes first?\n\n- PR #12 \"bridge\" fix\n- PR #13's `rpc` bump";

test("ask <session> --text-file <path> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>]", async () => {
	const { hero } = await hookedHero();
	const drafts = draftsDir(findHero(hero));
	mkdirSync(drafts, { recursive: true });
	writeFileSync(join(drafts, "ask.md"), `${QUESTION}\n`);
	const { json } = await runImpl(askFile, hero, { session: "s1", textFile: "ask.md", options: ["#12", "#13"], "hint:": { "1": "smaller" }, recommended: "#12", title: "PR order" });
	assert.equal(json.ok, true, json.error);
	assert.deepEqual(json.options.map((option: { label: string; hint?: string }) => [option.label, option.hint ?? null]), [["#12", "smaller"], ["#13", null]], "the options stay arguments");
	assert.equal(json.recommended, json.options[0].id);
	const items = (await runImpl(thread, hero)).json.items as { id: string; text?: string }[];
	assert.equal(items.find((item) => item.id === json.id)?.text, QUESTION, "the file's text is the question");
	assert.doesNotMatch(JSON.stringify(items) + JSON.stringify(json), /ask\.md|drafts/, "the path reaches neither the thread nor the answer");
	// A file outside katy's drafts dir is refused, and nothing is asked.
	const outside = mkdtempSync(join(tmpdir(), "katy-ask-file-"));
	writeFileSync(join(outside, "q.md"), "Outside?\n");
	const refused = await runImpl(askFile, hero, { session: "s1", textFile: join(outside, "q.md"), options: ["Yes"] });
	assert.deepEqual([refused.failed, refused.json.code], [true, "invalid"]);
	assert.match(refused.json.error, /outside katy's drafts dir/);
	assert.equal(((await runImpl(thread, hero)).json.items as unknown[]).length, items.length);
});

test("ask --text-file - reads the question from stdin; a blank one is refused and nothing is asked", async () => {
	const { hero } = await hookedHero();
	const { json } = await runImpl(askFile, hero, { session: "s1", textFile: "-", options: ["Yes", "No"] }, undefined, `${QUESTION}\n`);
	assert.equal(json.ok, true, json.error);
	const before = (await runImpl(thread, hero)).json.items as { id: string; text?: string }[];
	assert.equal(before.find((item) => item.id === json.id)?.text, QUESTION);
	const blank = await runImpl(askFile, hero, { session: "s1", textFile: "-", options: ["Yes"] }, undefined, "\n");
	assert.deepEqual([blank.failed, blank.json.code], [true, "invalid"]);
	assert.match(blank.json.error, /nothing to ask/);
	assert.equal(((await runImpl(thread, hero)).json.items as unknown[]).length, before.length);
});
