import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { draftsDir } from "../lib/katy/cli.ts";
import { findHero } from "../lib/katy/hero.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i44943ffbec705961b7c0713a475f8264 as closeFile } from "./i44943ffbec705961b7c0713a475f8264.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

const LONG = "**Finding**: superseded by the newer plan.\n\n- PR #12's \"proof\" is green\n- `katy:close` needs no 'quoting'\n- $HOME stays literal";

const draftsOf = (hero: string) => {
	const dir = draftsDir(findHero(hero));
	mkdirSync(dir, { recursive: true });
	return dir;
};
const itemsOf = async (hero: string) => (await runImpl(thread, hero)).json.items as { id: string; from?: string; text?: string; thread?: string }[];

test("close <session> <thread> --text-file <path> [--since <id>] [--follow-up:<n> <json>]...", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("done?");
	const drafts = draftsOf(hero);
	writeFileSync(join(drafts, "say.md"), `${LONG}\n\n`);
	const closed = (await runImpl(closeFile, hero, { session: "s1", thread: told, textFile: "say.md" })).json;
	assert.deepEqual([closed.ok, closed.action], [true, "closed"], closed.error);
	assert.equal(await setup.state(told), "resolved");
	const said = (await itemsOf(hero)).find((item) => item.id === closed.finding);
	assert.deepEqual([said?.from, said?.text, said?.thread], ["katy", LONG, told], "the file is the finding, said in the thread as --finding would say it");
	assert.doesNotMatch(JSON.stringify(await itemsOf(hero)) + JSON.stringify(closed), /say\.md|drafts/, "the path reaches neither the thread nor the answer");
	assert.equal(readFileSync(join(drafts, "say.md"), "utf8"), `${LONG}\n\n`, "the file is only read");
	// A follow-up still rides as an argument beside it.
	const other = await setup.tell("half done");
	const followed = (await runImpl(closeFile, hero, { session: "s1", thread: other, textFile: "-", "followUp:": { "1": JSON.stringify({ text: "Merge it?", title: "Merge", options: ["Yes", "No"] }) } }, undefined, "From stdin.\n")).json;
	assert.equal(followed.ok, true, followed.error);
	assert.equal((await itemsOf(hero)).find((item) => item.id === followed.finding)?.text?.startsWith("From stdin."), true);
	assert.equal((followed.opened as unknown[]).length, 1, "the follow-up opened its thread");
});

test("close --text-file reads only a regular file in katy's drafts dir: outside it, through a symlink, missing or blank is refused, and the thread stays open", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("done?");
	const drafts = draftsOf(hero);
	const before = (await itemsOf(hero)).length;
	const outside = mkdtempSync(join(tmpdir(), "katy-close-file-"));
	writeFileSync(join(outside, "secret.txt"), "a secret\n");
	symlinkSync(join(outside, "secret.txt"), join(drafts, "link.md"));
	writeFileSync(join(drafts, "blank.md"), " \n");
	const refused = async (textFile: string, why: RegExp, stdin?: string) => {
		const run = await runImpl(closeFile, hero, { session: "s1", thread: told, textFile }, undefined, stdin);
		assert.deepEqual([run.failed, run.json.code], [true, "invalid"], textFile);
		assert.match(run.json.error, why, textFile);
		assert.doesNotMatch(run.json.error, /a secret/, "the refusal quotes nothing of the file");
	};
	await refused(join(outside, "secret.txt"), /outside katy's drafts dir/);
	await refused("link.md", /outside katy's drafts dir/);
	await refused("none.md", /ENOENT/);
	await refused("blank.md", /is empty: nothing to close with/);
	await refused("-", /is empty: nothing to close with/, "");
	assert.equal(await setup.state(told), "open", "not closed");
	assert.equal((await itemsOf(hero)).length, before, "nothing was said");
});
