import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { idcc1ea0ec9fd57938f7cdf71c6eb4fe5 as mode } from "./idcc1ea0ec9fd57938f7cdf71c6eb4fe5.ts";
import { i5634fd2ac27a5c3e8732db5c7254f11e as status } from "./i5634fd2ac27a5c3e8732db5c7254f11e.ts";

test("mode <session> <mode>", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1", harness: "codex" });
	assert.equal((await runImpl(status, hero)).json.katy.mode, "chat");
	// Hook mode needs an app: refused, saying how to start brij, and katy stays in chat mode.
	const refused = await runImpl(mode, hero, { session: "s1", mode: "hook" });
	assert.equal(refused.failed, true);
	assert.equal(refused.json.code, "no-app");
	assert.match(refused.json.error, /brij:serve/);
	assert.equal((await runImpl(status, hero)).json.katy.mode, "chat");
	// With brij up: chat to hook, then back.
	startApp(hero);
	const hooked = await runImpl(mode, hero, { session: "s1", mode: "hook" });
	assert.equal(hooked.json.ok, true);
	assert.deepEqual([hooked.json.from, hooked.json.mode, hooked.json.changed], ["chat", "hook", true]);
	assert.equal(hooked.json.apps[0].name, "brij");
	const shown = (await runImpl(status, hero)).json;
	assert.equal(shown.katy.mode, "hook");
	assert.equal(shown.apps[0].name, "brij");
	assert.equal(shown.apps[0].url, "http://127.0.0.1:47123/");
	assert.equal((await runImpl(mode, hero, { session: "s1", mode: "hook" })).json.changed, false);
	const back = await runImpl(mode, hero, { session: "s1", mode: "chat" });
	assert.deepEqual([back.json.from, back.json.mode], ["hook", "chat"]);
	// Leaving says so in brij while it is up.
	const items = (await runCommand("thread", {}, { cwd: hero })).items as { kind: string; from?: string; text?: string; mode?: string }[];
	assert.ok(items.some((item) => item.kind === "message" && item.from === "katy" && /chat mode/.test(item.text ?? "")));
	assert.deepEqual(items.filter((item) => item.kind === "mode").map((item) => item.mode), ["hook", "chat"]);
	assert.equal((await runImpl(mode, hero, { session: "s1", mode: "loud" })).json.code, "invalid");
	assert.equal((await runImpl(mode, hero, { session: "s2", mode: "chat" })).json.code, "taken-over");
});

test("a stale serve.json (its pid gone) is no app", async () => {
	const hero = makeHero();
	const file = startApp(hero);
	writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 12345, port: 47000 }));
	await runImpl(connect, hero, { session: "s1" });
	assert.equal((await runImpl(mode, hero, { session: "s1", mode: "hook" })).json.code, "no-app");
	assert.deepEqual((await runImpl(status, hero)).json.apps, []);
});

test("chat mode has no wait; messages left meanwhile reach the next hook-mode wait, in order, once", async () => {
	const hero = makeHero();
	const cwd = { cwd: hero };
	await runCommand("tell", { text: "while katy was away", pilot: "test-pilot", via: "brij" }, cwd);
	await runCommand("connect", { session: "s1" }, cwd);
	await assert.rejects(runCommand("wait", { session: "s1", timeout: 0 }, cwd), /chat mode/);
	await runCommand("tell", { text: "while katy was in chat mode", pilot: "test-pilot", via: "brij" }, cwd);
	startApp(hero);
	await runCommand("mode", { session: "s1", mode: "hook" }, cwd);
	const { inbound, hint } = await runCommand("wait", { session: "s1", timeout: 0 }, cwd) as { inbound: { text: string }[]; hint: string };
	assert.deepEqual(inbound.map(({ text }) => text), ["while katy was away", "while katy was in chat mode"]);
	// Every wake-up carries the hook-mode rules: answer in the threads, one foreground command at a time, then wait quietly.
	assert.match(hint, /katy:say --reply-to <id>.*one foreground command at a time.*katy:wait on its own in the background and end your turn with no text/);
	assert.doesNotMatch(hint, /katy:propose/, "a proposal is only for a find-work thread, not a general way to answer");
	const empty = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual(empty.inbound, []);
	assert.match(String(empty.hint), /^Nothing from the pilot: .*end your turn with no text/);
});

test("a hooked wait that finds the app gone puts katy back in chat mode and says so", async () => {
	const hero = makeHero();
	const cwd = { cwd: hero };
	const file = startApp(hero);
	await runCommand("connect", { session: "s1", mode: "hook" }, cwd);
	rmSync(file);
	const { inbound } = await runCommand("wait", { session: "s1", timeout: 5 }, cwd) as { inbound: Record<string, string>[] };
	assert.equal(inbound.length, 1);
	assert.deepEqual([inbound[0]!.kind, inbound[0]!.from, inbound[0]!.mode, inbound[0]!.reason], ["mode", "hook", "chat", "no-app"]);
	assert.match(inbound[0]!.hint!, /tell the pilot/);
	assert.equal(((await runCommand("status", {}, cwd)).katy as { mode: string }).mode, "chat");
});
