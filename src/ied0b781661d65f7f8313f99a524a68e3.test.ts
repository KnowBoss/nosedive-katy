import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { draftsDir } from "../lib/katy/cli.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { ied0b781661d65f7f8313f99a524a68e3 as handoffFile } from "./ied0b781661d65f7f8313f99a524a68e3.ts";

/** A session that isn't katy's (s1 holds the claim). */
const other = { KATY_SESSION: "other-session", KATY_TOKEN: undefined };
const NOTES = "Branch fix-x pushed; tests green.\n\n- PR left to open: \"fix x\"\n- `npm test` needs no 'quoting'\n- $HOME stays literal";

async function hooked() {
	const hero = makeHero();
	startApp(hero);
	await runCommand("connect", { session: "s1", mode: "hook" }, { cwd: hero });
	return hero;
}
const draftsOf = (hero: string) => {
	const dir = draftsDir(findHero(hero));
	mkdirSync(dir, { recursive: true });
	return dir;
};
const log = (hero: string) => readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8");
const waitFor = async (hero: string) => (await runCommand("wait", { session: "s1", timeout: 0 }, { cwd: hero })).inbound as Record<string, any>[];

test("handoff --text-file <path> --from <label>", async () => {
	const hero = await hooked();
	const drafts = draftsOf(hero);
	writeFileSync(join(drafts, "handoff.md"), `${NOTES}\n\n`);
	const result = await runImpl(handoffFile, hero, { textFile: "handoff.md", from: "fix-x session" }, other);
	assert.equal(result.json.ok, true, result.json.error);
	const [one] = await waitFor(hero);
	assert.deepEqual([one?.kind, one?.label, one?.text], ["handoff", "fix-x session", NOTES], "the file's notes, as they are, without their trailing line breaks");
	assert.doesNotMatch(log(hero) + JSON.stringify(result.json), /handoff\.md|drafts/, "the path reaches neither the log nor the answer");
	assert.equal(readFileSync(join(drafts, "handoff.md"), "utf8"), `${NOTES}\n\n`, "the file is only read");
});

test("handoff --text-file still redacts secrets, and reads stdin with -", async () => {
	const hero = await hooked();
	const pat = `ghp_${"a".repeat(36)}`;
	writeFileSync(join(draftsOf(hero), "handoff.md"), `Pushed with ${pat}\n`);
	assert.equal((await runImpl(handoffFile, hero, { textFile: "handoff.md", from: "secrets" }, other)).json.ok, true);
	assert.equal(log(hero).includes(pat), false, "no secret in the log");
	const stdin = await runImpl(handoffFile, hero, { textFile: "-", from: "piped" }, other, "From stdin.\n");
	assert.equal(stdin.json.ok, true, stdin.json.error);
	const texts = (await waitFor(hero)).map((item) => item.text);
	assert.deepEqual(texts, ["Pushed with <redacted>", "From stdin."]);
});

test("handoff --text-file reads only a regular file in katy's drafts dir: outside it, through a symlink, missing or blank is refused, nothing queued", async () => {
	const hero = await hooked();
	const drafts = draftsOf(hero);
	const before = log(hero);
	const outside = mkdtempSync(join(tmpdir(), "katy-handoff-file-"));
	writeFileSync(join(outside, "secret.txt"), "a secret\n");
	symlinkSync(join(outside, "secret.txt"), join(drafts, "link.md"));
	writeFileSync(join(drafts, "blank.md"), "\n\n");
	const refused = async (textFile: string, why: RegExp, stdin?: string) => {
		const run = await runImpl(handoffFile, hero, { textFile, from: "side work" }, other, stdin);
		assert.deepEqual([run.failed, run.json.code], [true, "invalid"], textFile);
		assert.match(run.json.error, why, textFile);
		assert.doesNotMatch(run.json.error, /a secret/, "the refusal quotes nothing of the file");
	};
	await refused(join(outside, "secret.txt"), /outside katy's drafts dir/);
	await refused("link.md", /outside katy's drafts dir/);
	await refused("none.md", /ENOENT/);
	await refused("blank.md", /is empty: nothing to hand off/);
	await refused("-", /is empty: nothing to hand off/, "");
	assert.equal(log(hero), before, "nothing queued");
});
