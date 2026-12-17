import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { draftsDir } from "../lib/katy/cli.ts";
import { findHero } from "../lib/katy/hero.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i5e894f4e92615c7180768c08cba59f27 as sayFile } from "./i5e894f4e92615c7180768c08cba59f27.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

const LONG = "**Sweep**: three threads wait.\n\n- PR #12's \"proof\" is green\n- `katy:say` needs no 'quoting'\n- $HOME stays literal";

/** The hero's drafts dir, made, as katy's file-write tool would make it. */
const draftsOf = (hero: string) => {
	const dir = draftsDir(findHero(hero));
	mkdirSync(dir, { recursive: true });
	return dir;
};
const textOf = async (hero: string, id: string) => ((await runImpl(thread, hero)).json.items as { id: string; text?: string }[]).find((item) => item.id === id)?.text;

test("say <session> --text-file <path> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]", async () => {
	const { hero } = await hookedHero();
	const drafts = draftsOf(hero);
	writeFileSync(join(drafts, "say.md"), `${LONG}\n\n`);
	// A name is taken from the drafts dir.
	const said = await runImpl(sayFile, hero, { session: "s1", textFile: "say.md", title: "Sweep" });
	assert.equal(said.json.ok, true, said.json.error);
	assert.equal(await textOf(hero, said.json.id), LONG, "the file's text, as it is, without its trailing line breaks");
	const items = (await runImpl(thread, hero)).json.items;
	assert.doesNotMatch(JSON.stringify(items) + JSON.stringify(said.json), /say\.md|drafts/, "the path reaches neither the thread nor the answer");
	assert.equal(readFileSync(join(drafts, "say.md"), "utf8"), `${LONG}\n\n`, "the file is only read");
	// So is a full path inside it.
	writeFileSync(join(drafts, "say.md"), "Again.\n");
	const full = await runImpl(sayFile, hero, { session: "s1", textFile: join(drafts, "say.md"), thread: said.json.thread });
	assert.equal(full.json.ok, true, full.json.error);
	assert.equal(await textOf(hero, full.json.id), "Again.");
});

test("say --text-file - reads the text from stdin", async () => {
	const { hero } = await hookedHero();
	const said = await runImpl(sayFile, hero, { session: "s1", textFile: "-" }, undefined, `${LONG}\n`);
	assert.equal(said.json.ok, true, said.json.error);
	assert.equal(await textOf(hero, said.json.id), LONG);
});

test("say --text-file reads only a regular file in katy's drafts dir: outside it, through a symlink, a dir, too big, missing or blank is refused, and nothing is said", async () => {
	const { hero } = await hookedHero();
	const drafts = draftsOf(hero);
	const before = ((await runImpl(thread, hero)).json.items as unknown[]).length;
	const outside = mkdtempSync(join(tmpdir(), "katy-say-file-"));
	writeFileSync(join(outside, "secret.txt"), "a secret\n");
	writeFileSync(join(hero, "inside-hero.md"), "not a draft\n");
	symlinkSync(join(outside, "secret.txt"), join(drafts, "link.md"));
	mkdirSync(join(drafts, "dir.md"));
	writeFileSync(join(drafts, "big.md"), "x".repeat(16_384 * 4 + 1));
	writeFileSync(join(drafts, "blank.md"), " \n\n");
	const refused = async (textFile: string, why: RegExp, stdin?: string) => {
		const run = await runImpl(sayFile, hero, { session: "s1", textFile }, undefined, stdin);
		assert.deepEqual([run.failed, run.json.code], [true, "invalid"], textFile);
		assert.match(run.json.error, why, textFile);
		assert.doesNotMatch(run.json.error, /a secret/, "the refusal quotes nothing of the file");
	};
	await refused(join(outside, "secret.txt"), /outside katy's drafts dir\. Write the text to a file in /);
	await refused("../../../../inside-hero.md", /outside katy's drafts dir/);
	await refused(join(hero, "inside-hero.md"), /outside katy's drafts dir/);
	await refused("link.md", /outside katy's drafts dir/);
	await refused("dir.md", /not a regular file/);
	await refused("big.md", /over 65536 bytes/);
	await refused("none.md", /ENOENT/);
	await refused("blank.md", /is empty: nothing to say/);
	await refused("-", /is empty: nothing to say/, "");
	assert.equal(((await runImpl(thread, hero)).json.items as unknown[]).length, before, "nothing was said");
});
