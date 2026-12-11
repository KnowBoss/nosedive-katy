import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i2403af5273575098bbd96fab8386ab2f as impl } from "./i2403af5273575098bbd96fab8386ab2f.ts";

test("thread-assign <session> <message> --new --title <title> [--feat <feat>]", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "codex" }, env);
	const told = await runCommand("tell", { text: "tidy the kb", pilot: "test-pilot", via: "chat" }, env);
	const r = await runImpl(impl, hero, { session: "s1", message: told.id as string, title: "Kb tidy", feat: "01a25000-0000-7000-8000-00000000dead" });
	assert.deepEqual([r.json.ok, r.json.thread, r.json.title, r.json.effort], [true, told.id, "Kb tidy", null], "a feat no effort reaches: main");
	const thread = ((await runCommand("thread", {}, env)).threads as { id: string; title?: string; feat?: { id: string; name: string | null } }[]).find((one) => one.id === told.id)!;
	assert.deepEqual([thread.title, thread.feat], ["Kb tidy", { id: "01a25000-0000-7000-8000-00000000dead", name: null }]);
	assert.equal(((await runCommand("thread", {}, env)).katy as { thread?: string }).thread, told.id, "the claim's current thread");
});
