import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PLAYBOOK } from "../lib/katy/playbook.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { if4bc93aafa075cdfbd9ff3ae492c2499 as onboard } from "./if4bc93aafa075cdfbd9ff3ae492c2499.ts";

test("onboard [--session <id>] [--harness <name>]", async () => {
	const hero = makeHero();
	const { json } = await runImpl(onboard, hero, { session: "s1", harness: "claude-code" });
	assert.equal(json.ok, true);
	assert.equal(json.hero.name, "testhero");
	assert.equal(json.you, "not-connected");
	assert.match(json.playbook, /You are katy/);
	assert.deepEqual(json.next[0], "nosedive katy:connect s1 --harness claude-code");
	assert.ok(json.commands.some((c: { command: string }) => c.command === "nosedive katy:wait"));
	assert.ok(!json.commands.some((c: { command: string }) => c.command === "nosedive katy:tell"), "app-side commands are not taught to katy");
});

test("onboard reports the one-file brain and whether an old folder is left to fold", async () => {
	const none = makeHero();
	const path = join(none, ".nosedive", "local", "BRAIN.md");
	assert.deepEqual((await runImpl(onboard, none)).json.brain, { path, exists: false, oldFolder: false });

	const file = makeHero();
	mkdirSync(join(file, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(file, ".nosedive", "local", "BRAIN.md"), "# brain\n");
	assert.deepEqual((await runImpl(onboard, file)).json.brain, { path: join(file, ".nosedive", "local", "BRAIN.md"), exists: true, oldFolder: false });

	const old = makeHero();
	mkdirSync(join(old, ".nosedive", "local", "brain"), { recursive: true });
	assert.deepEqual((await runImpl(onboard, old)).json.brain, { path: join(old, ".nosedive", "local", "BRAIN.md"), exists: false, oldFolder: true });
	assert.equal(existsSync(join(old, ".nosedive", "local", "BRAIN.md")), false, "onboard writes nothing");
});

test("the playbook names BRAIN.md, and the brain/ folder only as the old one to fold", () => {
	assert.ok(PLAYBOOK.includes(".nosedive/local/BRAIN.md"));
	const folder = PLAYBOOK.split("\n").filter((line) => line.includes(".nosedive/local/brain/"));
	assert.ok(folder.length > 0);
	assert.ok(folder.every((line) => /fold|old/i.test(line)));
});
