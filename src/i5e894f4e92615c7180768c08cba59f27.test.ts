import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative as relativePath } from "node:path";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i5e894f4e92615c7180768c08cba59f27 as sayFile } from "./i5e894f4e92615c7180768c08cba59f27.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

const LONG = "**Sweep**: three threads wait.\n\n- PR #12's \"proof\" is green\n- `katy:say` needs no 'quoting'\n- $HOME stays literal";

test("say <session> --text-file <path> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]", async () => {
	const { hero } = await hookedHero();
	const dir = mkdtempSync(join(tmpdir(), "katy-say-file-"));
	const file = join(dir, "msg.md");
	writeFileSync(file, `${LONG}\n\n`);
	const said = await runImpl(sayFile, hero, { session: "s1", textFile: file, title: "Sweep" });
	assert.equal(said.json.ok, true, said.json.error);
	const items = (await runImpl(thread, hero)).json.items as { id: string; text?: string }[];
	assert.equal(items.find((item) => item.id === said.json.id)?.text, LONG, "the file's text, as it is, without its trailing line breaks");
	assert.doesNotMatch(JSON.stringify(items), /msg\.md|katy-say-file-/, "the path reaches no item");
	assert.doesNotMatch(JSON.stringify(said.json), /msg\.md/, "nor the answer");
	assert.equal(readFileSync(file, "utf8"), `${LONG}\n\n`, "the file is only read");
	// A relative path is the shell's: read from the process's directory, not the hero's (NOSEDIVE_HERO moves ctx.cwd).
	writeFileSync(join(dir, "rel.md"), "Relative.\n");
	const relative = await runImpl(sayFile, hero, { session: "s1", textFile: relativePath(process.cwd(), join(dir, "rel.md")), thread: said.json.thread });
	assert.equal(relative.json.ok, true, relative.json.error);
	assert.equal(((await runImpl(thread, hero)).json.items as { id: string; text?: string }[]).find((item) => item.id === relative.json.id)?.text, "Relative.");
});

test("say --text-file - reads the text from stdin", async () => {
	const { hero } = await hookedHero();
	const said = await runImpl(sayFile, hero, { session: "s1", textFile: "-" }, undefined, `${LONG}\n`);
	assert.equal(said.json.ok, true, said.json.error);
	assert.equal(((await runImpl(thread, hero)).json.items as { id: string; text?: string }[]).find((item) => item.id === said.json.id)?.text, LONG);
});

test("say --text-file refuses a missing or blank file, and says nothing", async () => {
	const { hero } = await hookedHero();
	const before = ((await runImpl(thread, hero)).json.items as unknown[]).length;
	const dir = mkdtempSync(join(tmpdir(), "katy-say-file-"));
	const missing = await runImpl(sayFile, hero, { session: "s1", textFile: join(dir, "none.md") });
	assert.deepEqual([missing.failed, missing.json.code], [true, "invalid"]);
	assert.match(missing.json.error, /Can't read --text-file .*none\.md \(ENOENT\)/);
	writeFileSync(join(dir, "blank.md"), " \n\n");
	const blank = await runImpl(sayFile, hero, { session: "s1", textFile: join(dir, "blank.md") });
	assert.deepEqual([blank.failed, blank.json.code], [true, "invalid"]);
	assert.match(blank.json.error, /is empty: nothing to say/);
	const stdin = await runImpl(sayFile, hero, { session: "s1", textFile: "-" }, undefined, "");
	assert.deepEqual([stdin.failed, stdin.json.code], [true, "invalid"]);
	assert.equal(((await runImpl(thread, hero)).json.items as unknown[]).length, before, "nothing was said");
});
