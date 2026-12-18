import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { heroChannel, findHero } from "../lib/katy/hero.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i78d0b522f4995e52b477e7e5255c6908 as setup } from "./i78d0b522f4995e52b477e7e5255c6908.ts";

const events = async (hero: string) => heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).events();

test("setup <session> [--confirm]", async () => {
	const hero = makeHero();
	const clone = makeHero();
	const cwd = { cwd: hero };
	const connected = await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, cwd);
	assert.deepEqual([connected.model, (connected.setup as { tested: boolean; pending: boolean }).tested, (connected.setup as { pending: boolean }).pending], ["gpt-5.5", false, true]);
	const shown = (await runImpl(setup, hero, { session: "s1" })).json;
	assert.equal(shown.setup.ask, "katy hasn't been tested on codex with gpt-5.5; things may break. Continue?");
	assert.equal(shown.recorded, false, "without --confirm it records nothing");

	// Until the pilot's yes, katy publishes and starts nothing: agent --worktree and push are refused, reads are not.
	const agent = await runCommand("agent", { name: "ada-stone", worktree: clone }, cwd).catch((e) => e);
	assert.deepEqual([agent.code, agent.status], ["untested-setup", 423]);
	assert.match(agent.message, /katy:setup s1 --confirm/);
	assert.equal((await runCommand("push", {}, cwd).catch((e) => e)).code, "untested-setup");
	const bogus = await runCommand("agent", { name: "ada-stone", worktree: clone }, { cwd: hero, writer: { session: "s1", token: "not-a-running-app" } }).catch((e) => e);
	assert.equal(bogus.code, "untested-setup", "a KATY_TOKEN no running app issued proves nothing");
	const viaRpc = await runCommand("agent", { name: "ada-stone", worktree: clone }, { cwd: hero, writer: { session: "s1", rpc: { app: "evil-app" } } }).catch((e) => e);
	assert.equal(viaRpc.code, "untested-setup", "no writer is exempt: a named rpc katy's session started itself proves nothing");
	assert.match(agent.message, /On a tested setup\? reconnect with `katy:connect s1 --harness <harness> --model <id>`/);
	assert.equal((await runCommand("status", {}, cwd)).ok, true, "reads stay allowed");

	const yes = (await runImpl(setup, hero, { session: "s1", confirm: true })).json;
	assert.deepEqual([yes.recorded, yes.setup.pending, yes.setup.confirmed.harness, yes.setup.confirmed.model], [true, false, "codex", "gpt-5.5"]);
	assert.equal((await runImpl(setup, hero, { session: "s1", confirm: true })).json.recorded, false, "once per session");
	assert.equal((await events(hero)).filter((e) => e.kind === "setup").length, 1, "the yes is in the conversation, so the state ref carries it");
	assert.equal((await runCommand("agent", { name: "ada-stone", worktree: clone }, cwd)).agent, "ada-stone");

	// A compaction's reconnect keeps it; another model asks again.
	await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, cwd);
	assert.equal(((await runImpl(setup, hero, { session: "s1" })).json.setup.pending), false);
	await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-6" }, cwd);
	assert.equal(((await runImpl(setup, hero, { session: "s1" })).json.setup.pending), true);
	assert.equal((await runCommand("agent", { name: "ada-stone", done: true }, cwd)).agent, "ada-stone", "a release is no start");

	assert.equal((await runImpl(setup, hero, { session: "s2" })).json.code, "not-connected");
});

test("a tested setup needs no yes; a new session on an untested one asks again", async () => {
	const hero = makeHero();
	const clone = makeHero();
	const cwd = { cwd: hero };
	const tested = await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, cwd);
	assert.deepEqual([(tested.setup as { tested: boolean }).tested, (tested.setup as { pending: boolean }).pending], [true, false]);
	assert.equal((await runCommand("agent", { name: "ada-stone", worktree: clone }, cwd)).agent, "ada-stone");
	assert.equal((await runImpl(setup, hero, { session: "s1", confirm: true })).json.recorded, false, "nothing to say yes to");

	// A claim from before --model (Claude Code, no model): unknown, never a hard ask, nothing refused mid-session.
	await runCommand("connect", { session: "s2", harness: "claude-code", "take-over": true }, cwd);
	const missing = (await runImpl(setup, hero, { session: "s2" })).json.setup;
	assert.deepEqual([missing.status, missing.model, missing.pending, missing.ask], ["unknown", null, false, undefined]);
	await runCommand("agent", { name: "ada-stone", done: true }, cwd);
	assert.equal((await runCommand("agent", { name: "ada-stone", worktree: clone }, { cwd: hero, writer: { session: "s2" } })).agent, "ada-stone");

	// A new session on an untested harness asks again, and the app-side commands wait for the yes too.
	await runCommand("connect", { session: "s3", harness: "codex", model: "gpt-5.5", "take-over": true }, cwd);
	assert.equal((await runCommand("hire", { pilot: "test-pilot" }, { cwd: hero, writer: { session: "s3" } }).catch((e) => e)).code, "untested-setup");
});

test("no writer is exempt: hire, fire and effort-switch through an app's rpc or any token wait for the yes too", async () => {
	const hero = makeHero();
	const cwd = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, cwd);
	for (const writer of [{ token: "bogus" }, { rpc: { app: "brij" } }, { session: "s1", token: "bogus" }, undefined]) {
		for (const [name, params] of [["hire", { pilot: "test-pilot" }], ["fire", { name: "ada-stone", pilot: "test-pilot" }], ["effort-switch", { to: "main", pilot: "test-pilot" }]] as const) {
			const got = await runCommand(name, params, { cwd: hero, ...(writer ? { writer } : {}) }).catch((e) => e);
			assert.equal(got.code, "untested-setup", `${name} by ${JSON.stringify(writer)}`);
		}
	}
});

test("the refusal's advice works: the exact reconnect it names, and a reconnect that leaves out --harness keeps it", async () => {
	const hero = makeHero();
	const clone = makeHero();
	const cwd = { cwd: hero };
	// Typed the wrong model on a tested harness: untested, refused, with the advice.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-6" }, cwd);
	const refused = await runCommand("agent", { name: "ada-stone", worktree: clone }, cwd).catch((e) => e);
	assert.equal(refused.code, "untested-setup");
	const advised = /`katy:connect (\S+) --harness <harness> --model <id>`/.exec(refused.message)!;
	assert.equal(advised[1], "s1");
	// The advised command, filled in.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, cwd);
	assert.equal((await runCommand("agent", { name: "ada-stone", worktree: clone }, cwd)).agent, "ada-stone");
	// And without --harness: the session's harness is kept, so the model alone fixes it.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-6" }, cwd);
	const kept = await runCommand("connect", { session: "s1", model: "claude-opus-5-5" }, cwd);
	assert.deepEqual([kept.harness, (kept.setup as { status: string }).status], ["claude-code", "tested"]);
	// A reconnect that says neither keeps the harness, never the model (katy issue #138): unknown, so the gate shuts.
	const both = await runCommand("connect", { session: "s1" }, cwd);
	assert.deepEqual([both.harness, both.model, (both.modelUnknown as { was: string }).was], ["claude-code", null, "claude-opus-5-5"]);
	assert.equal((await runCommand("agent", { name: "ada-stone", worktree: clone }, cwd).catch((e) => e)).code, "untested-setup");
});

test("the sign-off made after the yes covers it: in the record and its digest", async () => {
	const hero = makeHero();
	const cwd = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "opencode", model: "kimi-k3" }, cwd);
	await runImpl(setup, hero, { session: "s1", confirm: true });
	const signed = await runCommand("rules", { session: "s1" }, cwd);
	const signoff = signed.signoff as { setup: { harness: string; model: string }; digest: string };
	assert.deepEqual([signoff.setup.harness, signoff.setup.model], ["opencode", "kimi-k3"]);
	const { signoffDigest } = await import("../lib/katy/signatures.ts");
	const record = signed.signoff as Parameters<typeof signoffDigest>[0];
	assert.equal(signoffDigest(record), signoff.digest);
	assert.notEqual(signoffDigest({ ...record, setup: null }), signoff.digest, "the digest covers the yes");
	assert.equal(((await runCommand("signoff", { digest: signoff.digest }, cwd)).signoff as { setup?: unknown }).setup !== undefined, true);
});

test("a yes given after the sign-off (a reconnect on another model) signs again, covering it", async () => {
	const hero = makeHero();
	const cwd = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "opencode", model: "kimi-k3" }, cwd);
	await runImpl(setup, hero, { session: "s1", confirm: true });
	const first = (await runCommand("rules", { session: "s1" }, cwd)).signoff as { digest: string; setup: { model: string } };
	assert.equal(first.setup.model, "kimi-k3");
	await runCommand("connect", { session: "s1", harness: "opencode", model: "kimi-k4" }, cwd);
	const yes = (await runImpl(setup, hero, { session: "s1", confirm: true })).json;
	assert.equal(yes.recorded, true);
	assert.notEqual(yes.signoff.digest, first.digest);
	assert.equal(yes.signoff.setup.model, "kimi-k4");
	const { signoffDigest } = await import("../lib/katy/signatures.ts");
	assert.equal(signoffDigest(yes.signoff), yes.signoff.digest);
	assert.equal((await runCommand("signoff", { digest: yes.signoff.digest }, cwd)).ok, true, "the new sign-off is in the conversation");
	assert.equal(((await runCommand("status", {}, cwd)).signoff as { digest: string }).digest, yes.signoff.digest, "and in force");
});
