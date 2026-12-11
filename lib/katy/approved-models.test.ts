import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { APPROVED_MODELS, approvedModel, knowBossReached, knowBossRepo, knowBossReposIn, remoteOf, unapprovedModel } from "./approved-models.ts";
import { runCommand } from "./commands.ts";
import { findHero } from "./hero.ts";
import { makeHero, tempDir } from "./test-hero.ts";

// Goal katy-approved-model (#95): only an approved model may do work that reaches a KnowBoss repo; a yes to an untested
// setup doesn't lift it; other work goes on as before.

const git = (dir: string, ...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
const withOrigin = (dir: string, url: string) => (git(dir, "remote", "add", "origin", url), dir);
const heroOf = (dir: string) => findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
const KB = "https://github.com/KnowBoss/nosedive-sample.git";

/** Every command katy gates as publishing, in the form that publishes. */
const PUBLISHING: [string, Record<string, unknown>][] = [
	["push", {}],
	["pr", { ensure: true }],
	["pr", { attach: "7" }],
	["pr", { upload: "shot.png" }],
	["effort", { new: "next" }],
	["effort", { retire: "next" }],
	["effort", { name: "next" }],
	["effort-switch", { to: "main", pilot: "test-pilot" }],
	["hire", { pilot: "test-pilot" }],
	["fire", { name: "ada-stone", pilot: "test-pilot" }],
	["state", { step: "compact" }],
];

const code = async (name: string, params: Record<string, unknown>, cwd: string) => (await runCommand(name, params, { cwd }).catch((e) => e)).code as string | undefined;

test("the vendored list is Opus 5.5, today, matched loosely; no model is not approved", () => {
	assert.deepEqual(APPROVED_MODELS, ["Opus 5.5"]);
	for (const name of ["claude-opus-5-5", "Opus 5.5", "anthropic/claude-opus-5-5", "claude-opus-5-5[1m]"]) assert.equal(approvedModel(name), true, name);
	for (const name of ["claude-sonnet-5", "claude-opus-5-6", "gpt-5.5", "", null]) assert.equal(approvedModel(name), false, String(name));
});

test("a KnowBoss repo is one on github.com/KnowBoss, in any form git takes; a brief names one by its slug", () => {
	for (const url of [KB, "git@github.com:KnowBoss/nosedive-sample.git", "ssh://git@github.com/knowboss/nosedive-sample", "https://x@github.com/KnowBoss/nosedive-sample"]) {
		assert.equal(knowBossRepo(url)?.toLowerCase(), "github.com/knowboss/nosedive-sample", url);
	}
	for (const url of ["https://github.com/someone/nosedive-sample.git", "https://ghe.example.com/KnowBoss/x.git", "ssh://org@vs-ssh.visualstudio.com/v3/org/KnowBoss/x", "/tmp/mirror.git", "", null]) {
		assert.equal(knowBossRepo(url), null, String(url));
	}
	assert.deepEqual(knowBossReposIn("Build KnowBoss/nosedive-katy#95, then https://github.com/KnowBoss/nosedive-core.git."), ["github.com/KnowBoss/nosedive-katy", "github.com/KnowBoss/nosedive-core"]);
	assert.deepEqual(knowBossReposIn("Fix the hero's docs."), []);
});

test("a work tree on a local mirror reaches what it mirrors: the repo doc its id names, else the mirror's own origin", () => {
	const hero = makeHero();
	const cache = tempDir("katy-cache-");
	const id = "01a26650-0000-7000-8000-00000000abcd";
	// A repo doc for the mirror's id, its remote on KnowBoss.
	mkdirSync(join(hero, ".nosedive", "repos"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "repos", `${id}.md`), `---\nkind: repo\nid: ${id}\nname: sample\ngist: "A sample"\nmeta:\n  remotes:\n    origin: ${KB}\n---\n`);
	git(cache, "init", "-q", "--bare", `${id}.git`);
	const dock = withOrigin(makeHero(), join(cache, `${id}.git`));
	assert.equal(remoteOf(heroOf(hero), dock), KB);
	assert.deepEqual(knowBossReached({ hero: heroOf(hero), worktree: dock }), ["github.com/KnowBoss/nosedive-sample"]);
	// No repo doc names it: the mirror's own origin.
	git(cache, "init", "-q", "--bare", "plain.git");
	git(join(cache, "plain.git"), "remote", "add", "origin", KB);
	const other = withOrigin(makeHero(), join(cache, "plain.git"));
	assert.deepEqual(knowBossReached({ hero: heroOf(hero), worktree: other }), ["github.com/KnowBoss/nosedive-sample"]);
	// No origin at all, or one elsewhere: nothing reached.
	assert.deepEqual(knowBossReached({ hero: heroOf(hero) }), []);
	assert.deepEqual(knowBossReached({ hero: heroOf(hero), worktree: withOrigin(makeHero(), "https://github.com/someone/x.git") }), []);
});

test("the refusal names the model, where it came from, and the approved list; none for an approved model or no KnowBoss repo", () => {
	const said = unapprovedModel("katy:push", "claude-sonnet-5", "observed", ["github.com/KnowBoss/x"])!;
	assert.match(said, /katy:push reaches github\.com\/KnowBoss\/x/);
	assert.match(said, /working model is claude-sonnet-5 \(observed\)/);
	assert.match(said, /approved models are Opus 5\.5 \(lib\/katy\/approved-models\.ts\)/);
	assert.match(said, /katy:setup --confirm\) doesn't lift this/);
	assert.match(unapprovedModel("katy:push", "", "self-reported", ["github.com/KnowBoss/x"])!, /working model is unknown/);
	assert.equal(unapprovedModel("katy:push", "claude-opus-5-5", "self-reported", ["github.com/KnowBoss/x"]), null);
	assert.equal(unapprovedModel("katy:push", "claude-sonnet-5", "observed", []), null);
});

test("in a KnowBoss hero an unapproved model is refused every publishing command, before and after the pilot's yes, whoever asks", async () => {
	const hero = withOrigin(makeHero(), KB);
	const cwd = { cwd: hero };
	const connected = await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, cwd);
	const setup = connected.setup as { approved: boolean; approvedModels: string[]; pending: boolean };
	assert.deepEqual([setup.approved, setup.approvedModels, setup.pending], [false, ["Opus 5.5"], true]);
	const refused = await runCommand("push", {}, cwd).catch((e) => e);
	assert.deepEqual([refused.code, refused.status], ["unapproved-model", 423], "the stricter gate answers first");
	assert.match(refused.message, /gpt-5\.5 \(self-reported\).*Opus 5\.5/);

	// The pilot's yes lifts the untested-setup ask, never this.
	const yes = await runCommand("setup", { session: "s1", confirm: true }, cwd);
	assert.equal(yes.recorded, true);
	for (const [name, params] of PUBLISHING) assert.equal(await code(name, params, hero), "unapproved-model", `${name} ${JSON.stringify(params)}`);
	for (const writer of [{ rpc: { app: "brij" } }, { token: "bogus" }, { session: "s1" }]) {
		assert.equal((await runCommand("hire", { pilot: "test-pilot" }, { cwd: hero, writer }).catch((e) => e)).code, "unapproved-model", JSON.stringify(writer));
	}
	assert.equal(await code("agent", { name: "ada-stone", worktree: makeHero() }, hero), undefined, "a work tree outside KnowBoss is not the hero's work");
	assert.equal((await runCommand("status", {}, cwd)).ok, true, "reads stay allowed");
	assert.notEqual(await code("push", { "dry-run": true }, hero), "unapproved-model", "a dry run isn't gated");

	// A tested harness on an unapproved model, said yes to: still refused. No model said at all: refused too.
	await runCommand("connect", { session: "s2", harness: "claude-code", model: "claude-sonnet-5", "take-over": true }, cwd);
	await runCommand("setup", { session: "s2", confirm: true }, cwd);
	assert.equal(await code("push", {}, hero), "unapproved-model");
	await runCommand("connect", { session: "s3", harness: "claude-code", "take-over": true }, cwd);
	assert.match((await runCommand("push", {}, cwd).catch((e) => e)).message, /working model is unknown/);
});

test("an approved model goes on in KnowBoss repos; an unapproved one goes on outside them", async () => {
	const kbHero = withOrigin(makeHero(), KB);
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: kbHero });
	assert.equal((await runCommand("agent", { name: "ada-stone", worktree: withOrigin(makeHero(), KB) }, { cwd: kbHero })).agent, "ada-stone");

	for (const origin of [null, "https://github.com/someone/elsewhere.git", "ssh://org@vs-ssh.visualstudio.com/v3/org/Proj/repo"]) {
		const hero = makeHero();
		if (origin) withOrigin(hero, origin);
		const cwd = { cwd: hero };
		await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, cwd);
		assert.equal(await code("hire", { pilot: "test-pilot" }, hero), "untested-setup", "the untested-setup ask stands, as before");
		await runCommand("setup", { session: "s1", confirm: true }, cwd);
		assert.equal((await runCommand("agent", { name: "ada-stone", worktree: makeHero() }, cwd)).agent, "ada-stone");
		// But a work tree on a KnowBoss repo is KnowBoss work, wherever the hero lives.
		await runCommand("agent", { name: "ada-stone", done: true }, cwd);
		const kb = await runCommand("agent", { name: "ada-stone", worktree: withOrigin(makeHero(), KB) }, cwd).catch((e) => e);
		assert.equal(kb.code, "unapproved-model");
		assert.match(kb.message, /katy:agent reaches github\.com\/KnowBoss\/nosedive-sample/);
		for (const [name, params] of PUBLISHING) assert.notEqual(await code(name, params, hero), "unapproved-model", `${origin}: ${name}`);
	}
});

test("judged by the observed model: claimed Opus 5.5, seen on another, refused even after a yes", async () => {
	const hero = withOrigin(makeHero(), KB);
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const transcript = join(hero, "s1.jsonl");
	writeFileSync(transcript, `${JSON.stringify({ type: "user", uuid: "u1", message: { role: "user", content: "go" } })}\n${JSON.stringify({ type: "assistant", uuid: "a1", message: { role: "assistant", model: "claude-sonnet-5", content: [{ type: "text", text: "ok" }] } })}\n`);
	await runCommand("hook", { step: "stop", input: JSON.stringify({ session_id: "s1", transcript_path: transcript, hook_event_name: "Stop", stop_hook_active: false }) }, env);
	await runCommand("setup", { session: "s1", confirm: true }, env);
	const refused = await runCommand("push", {}, env).catch((e) => e);
	assert.equal(refused.code, "unapproved-model");
	assert.match(refused.message, /claude-sonnet-5 \(observed\)/);
});

test("katy's Agent hook: denied for a KnowBoss hero, a brief naming a KnowBoss repo, or a name placed in a KnowBoss work tree", async () => {
	const start = (hero: string, prompt: string, tool: string) => runCommand("hook", { step: "agent-start", input: JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: "work", prompt, subagent_type: "general-purpose" } }) }, { cwd: hero });

	const kbHero = withOrigin(makeHero(), KB);
	await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, { cwd: kbHero });
	await runCommand("setup", { session: "s1", confirm: true }, { cwd: kbHero });
	const denied = await start(kbHero, "Fix the docs.", "t1");
	assert.equal(denied.why, "unapproved-model");
	assert.match(String(denied.printed), /"permissionDecision":"deny".*only an approved model may do work in KnowBoss repos/);

	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, { cwd: hero });
	await runCommand("setup", { session: "s1", confirm: true }, { cwd: hero });
	assert.equal((await start(hero, "Build KnowBoss/nosedive-katy#95.", "t2")).why, "unapproved-model");
	const free = await start(hero, "Tidy the hero's notes.", "t4");
	assert.deepEqual([free.why, free.agent], [undefined, "ada-stone"], "other work goes on");
	await runCommand("agent", { name: "ada-stone", done: true }, { cwd: hero });
	// Placed first in a KnowBoss work tree: katy:agent refuses that already; a work tree placed before the model changed is judged at the call.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	await runCommand("agent", { name: "ada-stone", worktree: withOrigin(makeHero(), KB) }, { cwd: hero });
	await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, { cwd: hero });
	await runCommand("setup", { session: "s1", confirm: true }, { cwd: hero });
	assert.equal((await start(hero, "You are ada-stone. Fix it.", "t3")).why, "unapproved-model");
});
