import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { draftsDir } from "../lib/katy/cli.ts";
import { findHero } from "../lib/katy/hero.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i2927cc455c7152c6aa4d42aac0a32060 as proposeFile } from "./i2927cc455c7152c6aa4d42aac0a32060.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

const LONG = "**Proposal**: fix the flaky test.\n\n- it fails 1 run in 20 on \"slow\" machines\n- `katy:propose` needs no 'quoting'\n- $HOME stays literal";

/** The pilot asks katy to find work: the find-work thread's id, the only kind a proposal goes in. */
async function findWork(hero: string) {
	const { runCommand } = await import("../lib/katy/commands.ts");
	return (await runCommand("find-work", { agent: "ada-stone", category: "tidy", pilot: "test-pilot", via: "brij" }, { cwd: hero })).thread as string;
}

const draftsOf = (hero: string) => {
	const dir = draftsDir(findHero(hero));
	mkdirSync(dir, { recursive: true });
	return dir;
};
const itemsOf = async (hero: string) => (await runImpl(thread, hero)).json.items as { id: string; text?: string; proposal?: boolean }[];

test("propose <session> --text-file <path> [--thread <id>] [--reply-to <id>]", async () => {
	const { hero } = await hookedHero();
	const asked = await findWork(hero);
	const drafts = draftsOf(hero);
	writeFileSync(join(drafts, "say.md"), `${LONG}\n\n`);
	const proposed = await runImpl(proposeFile, hero, { session: "s1", textFile: "say.md", thread: asked });
	assert.equal(proposed.json.ok, true, proposed.json.error);
	assert.equal(proposed.json.thread, asked);
	const item = (await itemsOf(hero)).find((each) => each.id === proposed.json.id);
	assert.deepEqual([item?.text, item?.proposal], [LONG, true], "the file's text, as it is, without its trailing line breaks, as a proposal");
	assert.doesNotMatch(JSON.stringify(await itemsOf(hero)) + JSON.stringify(proposed.json), /say\.md|drafts/, "the path reaches neither the thread nor the answer");
	assert.equal(readFileSync(join(drafts, "say.md"), "utf8"), `${LONG}\n\n`, "the file is only read");
	const stdin = await runImpl(proposeFile, hero, { session: "s1", textFile: "-", thread: asked }, undefined, "From stdin.\n");
	assert.equal(stdin.json.ok, true, stdin.json.error);
	assert.equal((await itemsOf(hero)).find((each) => each.id === stdin.json.id)?.text, "From stdin.");
});

test("propose --text-file reads only a regular file in katy's drafts dir: outside it, through a symlink, missing or blank is refused, and nothing is proposed", async () => {
	const { hero } = await hookedHero();
	const asked = await findWork(hero);
	const drafts = draftsOf(hero);
	const before = (await itemsOf(hero)).length;
	const outside = mkdtempSync(join(tmpdir(), "katy-propose-file-"));
	writeFileSync(join(outside, "secret.txt"), "a secret\n");
	symlinkSync(join(outside, "secret.txt"), join(drafts, "link.md"));
	writeFileSync(join(drafts, "blank.md"), "\n");
	const refused = async (textFile: string, why: RegExp, stdin?: string) => {
		const run = await runImpl(proposeFile, hero, { session: "s1", textFile, thread: asked }, undefined, stdin);
		assert.deepEqual([run.failed, run.json.code], [true, "invalid"], textFile);
		assert.match(run.json.error, why, textFile);
		assert.doesNotMatch(run.json.error, /a secret/, "the refusal quotes nothing of the file");
	};
	await refused(join(outside, "secret.txt"), /outside katy's drafts dir/);
	await refused("link.md", /outside katy's drafts dir/);
	await refused("none.md", /ENOENT/);
	await refused("blank.md", /is empty: nothing to propose/);
	await refused("-", /is empty: nothing to propose/, "");
	assert.equal((await itemsOf(hero)).length, before, "nothing was proposed");
});
