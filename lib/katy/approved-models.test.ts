import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { APPROVED_MODELS, approvedModel, knowBossReached, knowBossRepo, knowBossReposIn, remoteParts, remotesOf, sshHostName, unapprovedModel } from "./approved-models.ts";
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

test("the vendored list is Opus 5.5, Opus 5.6, GPT-6.2 Sol, GPT-6.2 Astra and GPT-6.3 Astra, today, matched loosely; no model is not approved", () => {
	assert.deepEqual(APPROVED_MODELS, ["Opus 5.5", "Opus 5.6", "GPT-6.2 Sol", "GPT-6.2 Astra", "GPT-6.3 Astra"]);
	for (const name of ["claude-opus-5-5", "Opus 5.5", "anthropic/claude-opus-5-5", "claude-opus-5-5[1m]", "claude-opus-5-6", "Opus 5.6", "anthropic/claude-opus-5-6", "claude-opus-5-6[1m]", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.3-astra", "openai/gpt-6.2-sol", "GPT-6.3 Astra"]) assert.equal(approvedModel(name), true, name);
	for (const name of ["claude-sonnet-5", "claude-opus-5", "claude-opus-5-7", "gpt-5.5", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.3-sol", "gpt-6-astra", "gpt-6.2", "", null]) assert.equal(approvedModel(name), false, String(name));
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

test("every remote form git takes for github.com is KnowBoss: a trailing slash, any case, a port, an ssh host alias", () => {
	const none = () => null;
	for (const url of [
		"https://github.com/KnowBoss/nosedive-sample/",
		"https://github.com/KnowBoss/nosedive-sample.git/",
		"HTTPS://GitHub.COM/KnowBoss/nosedive-sample.git",
		"https://www.github.com/KnowBoss/nosedive-sample",
		"git@GITHUB.com:KnowBoss/nosedive-sample.git",
		"git@github.com:KnowBoss/nosedive-sample/",
		"github.com:KnowBoss/nosedive-sample",
		"ssh://git@github.com:22/KnowBoss/nosedive-sample.git",
		"ssh://git@ssh.github.com:443/KnowBoss/nosedive-sample.git",
		"git+ssh://git@github.com/KnowBoss/nosedive-sample",
		"git://github.com/KnowBoss/nosedive-sample.git",
		"https://github.com:443/KnowBoss/nosedive-sample",
	]) assert.equal(knowBossRepo(url, none), "github.com/KnowBoss/nosedive-sample", url);
	// An ssh host alias counts when the ssh config makes it github.com; asked only for an ssh remote on KnowBoss.
	const asked: string[] = [];
	const aliases = (alias: string) => (asked.push(alias), alias === "gh-work" ? "github.com" : alias);
	assert.equal(knowBossRepo("git@gh-work:KnowBoss/nosedive-sample.git", aliases), "github.com/KnowBoss/nosedive-sample");
	assert.equal(knowBossRepo("ssh://git@gh-work:2222/KnowBoss/nosedive-sample", aliases), "github.com/KnowBoss/nosedive-sample");
	assert.equal(knowBossRepo("git@gitlab.com:KnowBoss/nosedive-sample.git", aliases), null);
	assert.equal(knowBossRepo("https://gh-work/KnowBoss/nosedive-sample", aliases), null, "https takes no ssh alias");
	assert.equal(knowBossRepo("git@gh-work:someone/nosedive-sample.git", aliases), null);
	assert.deepEqual(asked, ["gh-work", "gh-work", "gitlab.com"]);
	// Lookalikes stay none.
	for (const url of ["https://github.com/KnowBoss/nosedive-sample/tree/main", "https://github.com/KnowBoss", "C:/KnowBoss/x", "file:///srv/KnowBoss/x.git", "https://github.com.evil.example/KnowBoss/x", "https://github.com/KnowBossy/x"]) {
		assert.equal(knowBossRepo(url, aliases), null, url);
	}
	assert.equal(remoteParts("-oProxyCommand=x:KnowBoss/x"), null, "a host that reads as an ssh option is none");
});

test("sshHostName resolves an alias by the ssh config, without connecting", (t) => {
	if (spawnSync("ssh", ["-V"]).error) return t.skip("no ssh here");
	const dir = tempDir("katy-ssh-");
	const config = join(dir, "config");
	writeFileSync(config, "Host gh-work\n  HostName github.com\n  User git\n");
	assert.equal(sshHostName("gh-work", config), "github.com");
	assert.equal(sshHostName("elsewhere", config), "elsewhere");
	assert.equal(sshHostName("-oProxyCommand=x", config), null);
});

test("a work tree's push URL counts too: a fetch URL elsewhere with a push URL on KnowBoss reaches KnowBoss", () => {
	const hero = makeHero();
	const tree = withOrigin(makeHero(), "https://github.com/someone/fork.git");
	assert.deepEqual(knowBossReached({ hero: heroOf(hero), worktree: tree }), []);
	git(tree, "remote", "set-url", "--push", "origin", "git@github.com:KnowBoss/nosedive-sample.git");
	assert.deepEqual(remotesOf(heroOf(hero), tree), ["https://github.com/someone/fork.git", "git@github.com:KnowBoss/nosedive-sample.git"]);
	assert.deepEqual(knowBossReached({ hero: heroOf(hero), worktree: tree }), ["github.com/KnowBoss/nosedive-sample"]);
	// A trailing slash on the hero's own origin is KnowBoss too, so its commands are gated.
	const slash = withOrigin(makeHero(), "https://github.com/KnowBoss/nosedive-sample/");
	assert.deepEqual(knowBossReached({ hero: heroOf(slash) }), ["github.com/KnowBoss/nosedive-sample"]);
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
	assert.deepEqual(remotesOf(heroOf(hero), dock), [KB]);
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
	assert.match(said, /approved models are Opus 5\.5, Opus 5\.6, GPT-6\.2 Sol, GPT-6\.2 Astra, GPT-6\.3 Astra \(lib\/katy\/approved-models\.ts\)/);
	assert.match(said, /katy:setup --confirm\) doesn't lift this/);
	// The fix it names is a switch of the model the session runs on, never a claim made to katy.
	assert.match(said, /Switch the session to an approved model in the harness itself \(in Claude Code, \/model\)/);
	assert.doesNotMatch(said, /katy:connect|--model <id>|reconnect/);
	const agent = unapprovedModel("this subagent", "haiku", "agent-call", ["github.com/KnowBoss/x"])!;
	assert.match(agent, /The Agent call asks for haiku for it, which isn't approved/);
	assert.match(agent, /Leave out the call's model, so the subagent runs on this session's, or name an approved one/);
	assert.doesNotMatch(agent, /katy:connect|reconnect/);
	assert.match(unapprovedModel("katy:push", "", "self-reported", ["github.com/KnowBoss/x"])!, /working model is unknown/);
	assert.equal(unapprovedModel("katy:push", "claude-opus-5-5", "self-reported", ["github.com/KnowBoss/x"]), null);
	assert.equal(unapprovedModel("katy:push", "claude-opus-5-6", "observed", ["github.com/KnowBoss/x"]), null);
	assert.equal(unapprovedModel("katy:push", "claude-sonnet-5", "observed", []), null);
});

test("in a KnowBoss hero an unapproved model is refused every publishing command, before and after the pilot's yes, whoever asks", async () => {
	const hero = withOrigin(makeHero(), KB);
	const cwd = { cwd: hero };
	const connected = await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, cwd);
	const setup = connected.setup as { approved: boolean; approvedModels: string[]; pending: boolean };
	assert.deepEqual([setup.approved, setup.approvedModels, setup.pending], [false, ["Opus 5.5", "Opus 5.6", "GPT-6.2 Sol", "GPT-6.2 Astra", "GPT-6.3 Astra"], true]);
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

test("a brief names a KnowBoss repo only by a github.com URL or remote, or a slug standing on its own", () => {
	const named = (text: string) => knowBossReposIn(text);
	const X = ["github.com/KnowBoss/nosedive-katy"];
	// Every form that names one: no false negatives.
	for (const text of [
		"KnowBoss/nosedive-katy",
		"Work on KnowBoss/nosedive-katy.",
		"gh pr view 89 -R KnowBoss/nosedive-katy",
		"the repo `KnowBoss/nosedive-katy`",
		"(see KnowBoss/nosedive-katy#89)",
		"\"KnowBoss/nosedive-katy\"",
		"[the PR](https://github.com/KnowBoss/nosedive-katy/pull/89)",
		"https://www.github.com/KnowBoss/nosedive-katy",
		"https://api.github.com/repos/KnowBoss/nosedive-katy/pulls",
		"git clone git@github.com:KnowBoss/nosedive-katy.git",
		"ssh://git@github.com/KnowBoss/nosedive-katy.git",
		"https://x-access-token@github.com/KnowBoss/nosedive-katy",
		"clone it from KnowBoss/nosedive-katy.git.",
	]) assert.deepEqual(named(text), X, text);
	assert.deepEqual(named("knowboss/nosedive-katy and KNOWBOSS/Nosedive-Katy"), X, "the owner and the name case-insensitively, each once");
	assert.deepEqual(named("KnowBoss/a, then github.com/KnowBoss/b and KnowBoss/a again"), ["github.com/KnowBoss/a", "github.com/KnowBoss/b"]);

	// Text that names none: no false positives.
	for (const text of [
		"Edit /home/me/src/KnowBoss/nosedive-katy/README.md",
		"cd ~/KnowBoss/nosedive-katy",
		"https://gitlab.com/KnowBoss/nosedive-katy",
		"https://ghe.example.com/KnowBoss/nosedive-katy",
		"git@gitlab.com:KnowBoss/nosedive-katy.git",
		"https://notgithub.com/KnowBoss/nosedive-katy",
		"https://github.com/someone/KnowBoss/tree/main",
		"https://github.com/orgs/KnowBoss/people",
		"KnowBossy/nosedive-katy, MyKnowBoss/nosedive-katy, not-KnowBoss/x, my.KnowBoss/x, me@KnowBoss/x",
		"The KnowBoss org, its repo nosedive-katy, and KnowBoss/ with no name, or KnowBoss/...",
		"Fix the hero's docs.",
	]) assert.deepEqual(named(text), [], text);
});

test("the Agent hook reads a brief by that rule: a read-only brief naming a KnowBoss repo is denied, a path or another host's URL is not", async () => {
	const start = (hero: string, prompt: string, tool: string) => runCommand("hook", { step: "agent-start", input: JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: "look", prompt, subagent_type: "general-purpose" } }) }, { cwd: hero });
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, { cwd: hero });
	await runCommand("setup", { session: "s1", confirm: true }, { cwd: hero });
	assert.equal((await start(hero, "Read KnowBoss/nosedive-katy#89 and summarise it; change nothing.", "t1")).why, "unapproved-model", "naming one is work there, read or write");
	for (const [prompt, tool] of [["Tidy /home/me/src/KnowBoss/notes.md.", "t2"], ["Compare https://gitlab.com/KnowBoss/x.", "t3"]] as const) {
		const free = await start(hero, prompt, tool);
		assert.equal(free.why, undefined, prompt);
		await runCommand("agent", { name: free.agent as string, done: true }, { cwd: hero });
	}
});

test("katy's Agent hook judges the subagent's own model: an approved session's Agent(model: haiku) for KnowBoss work is denied", async () => {
	const start = (hero: string, prompt: string, tool: string, model?: string) => runCommand("hook", { step: "agent-start", input: JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: "work", prompt, subagent_type: "general-purpose", ...(model ? { model } : {}) } }) }, { cwd: hero });
	const kbHero = withOrigin(makeHero(), KB);
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: kbHero });
	for (const model of ["haiku", "sonnet", "opus", "claude-sonnet-5"]) {
		const denied = await start(kbHero, "Fix the docs.", `t-${model}`, model);
		assert.equal(denied.why, "unapproved-model", model);
		assert.match(String(denied.printed), new RegExp(`"permissionDecision":"deny".*The Agent call asks for ${model} for it`), model);
	}
	// The call naming an approved model, or none (the session's own), goes on.
	for (const [model, tool] of [["claude-opus-5-5", "t-ok"], [undefined, "t-none"]] as const) {
		const ok = await start(kbHero, "Fix the docs.", tool, model);
		assert.equal(ok.why, undefined, String(model));
		await runCommand("agent", { name: ok.agent as string, done: true }, { cwd: kbHero });
	}
	// Work that reaches no KnowBoss repo: a subagent on any model goes on, as before.
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	assert.equal((await start(hero, "Tidy the hero's notes.", "t-free", "haiku")).why, undefined);
	// But a brief naming a KnowBoss repo is KnowBoss work, wherever the hero lives.
	assert.equal((await start(hero, "Read KnowBoss/nosedive-katy#97.", "t-named", "haiku")).why, "unapproved-model");
});

// Reconnects, as the code stands: the gate judges the working model, and a same-session reconnect keeps what the hooks
// observed. (A reconnect without --model also keeps the claimed model: katy issue #138 may change that; these tests pin
// today's behaviour.)

/** A Stop hook for `session` whose transcript's latest reply ran on `model`. */
async function stopOn(hero: string, session: string, model: string) {
	const transcript = join(hero, `${session}.jsonl`);
	writeFileSync(transcript, `${JSON.stringify({ type: "user", uuid: "u1", message: { role: "user", content: "go" } })}\n${JSON.stringify({ type: "assistant", uuid: `a-${model}`, message: { role: "assistant", model, content: [{ type: "text", text: "ok" }] } })}\n`);
	await runCommand("hook", { step: "stop", input: JSON.stringify({ session_id: session, transcript_path: transcript, hook_event_name: "Stop", stop_hook_active: false }) }, { cwd: hero });
}
const MODEL_GATES = ["unapproved-model", "untested-setup"];

test("a same-session reconnect keeps an observed unapproved model: refused whatever --model says, until the transcript shows an approved one", async () => {
	const hero = withOrigin(makeHero(), KB);
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	await stopOn(hero, "s1", "claude-sonnet-5");
	assert.equal(await code("push", {}, hero), "unapproved-model");
	for (const model of [undefined, "claude-opus-5-5", "claude-sonnet-5"]) {
		const again = await runCommand("connect", { session: "s1", harness: "claude-code", ...(model ? { model } : {}) }, env);
		assert.deepEqual([again.reconnected, (again.setup as { approved: boolean }).approved], [true, false], String(model));
		const refused = await runCommand("push", {}, env).catch((e) => e);
		assert.equal(refused.code, "unapproved-model", String(model));
		// No --model: unknown since the reconnect (katy issue #138); a model said after it can't talk past the one observed.
		assert.match(refused.message, model ? /claude-sonnet-5 \(observed\)/ : /working model is unknown \(the session reconnected without --model/, String(model));
	}
	await runCommand("setup", { session: "s1", confirm: true }, env);
	assert.equal(await code("push", {}, hero), "unapproved-model", "the yes doesn't lift it on a reconnect either");
	// The transcript back on an approved model: past both model gates.
	await stopOn(hero, "s1", "claude-opus-5-5");
	assert.ok(!MODEL_GATES.includes(await code("push", {}, hero) ?? ""));
});

test("with nothing observed, a reconnect's --model is the working model: one naming an unapproved model is refused, one leaving it out leaves it unknown, refused too", async () => {
	const hero = withOrigin(makeHero(), KB);
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	assert.ok(!MODEL_GATES.includes(await code("push", {}, hero) ?? ""));
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-sonnet-5" }, env);
	assert.match((await runCommand("push", {}, env).catch((e) => e)).message, /claude-sonnet-5 \(self-reported\)/);
	await runCommand("connect", { session: "s1", harness: "claude-code" }, env);
	assert.match((await runCommand("push", {}, env).catch((e) => e)).message, /working model is unknown \(the session reconnected without --model/, "no --model carries none forward");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	assert.ok(!MODEL_GATES.includes(await code("push", {}, hero) ?? ""));
});

test("another session's take-over starts with nothing observed: judged by its own --model", async () => {
	const hero = withOrigin(makeHero(), KB);
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	await stopOn(hero, "s1", "claude-sonnet-5");
	assert.equal(await code("push", {}, hero), "unapproved-model");
	await runCommand("connect", { session: "s2", harness: "claude-code", model: "claude-opus-5-5", "take-over": true }, env);
	assert.ok(!MODEL_GATES.includes(await code("push", {}, hero) ?? ""), "s1's observation went with s1");
	await stopOn(hero, "s1", "claude-sonnet-5");
	assert.ok(!MODEL_GATES.includes(await code("push", {}, hero) ?? ""), "s1's hooks no longer count");
	await stopOn(hero, "s2", "claude-sonnet-5");
	assert.equal(await code("push", {}, hero), "unapproved-model", "s2's own hooks do");
});
