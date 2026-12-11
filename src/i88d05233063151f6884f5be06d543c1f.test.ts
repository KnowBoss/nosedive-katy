import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i88d05233063151f6884f5be06d543c1f as impl } from "./i88d05233063151f6884f5be06d543c1f.ts";

test("thread-assign <session> <message> --thread <thread>", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "codex" }, env);
	const first = await runCommand("tell", { text: "release?", pilot: "test-pilot", via: "chat" }, env);
	const second = await runCommand("tell", { text: "and CI?", pilot: "test-pilot", via: "chat" }, env);
	await runImpl((await import("./i2403af5273575098bbd96fab8386ab2f.ts")).i2403af5273575098bbd96fab8386ab2f, hero, { session: "s1", message: first.id as string, title: "Release" });
	const r = await runImpl(impl, hero, { session: "s1", message: second.id as string, thread: first.id as string });
	assert.deepEqual([r.json.ok, r.json.thread, r.json.changed], [true, first.id, true]);
	assert.equal((await runImpl(impl, hero, { session: "s1", message: second.id as string, thread: first.id as string })).json.changed, false);
	assert.equal((await runImpl(impl, hero, { session: "s1", message: "nope", thread: first.id as string })).json.ok, false);
});
