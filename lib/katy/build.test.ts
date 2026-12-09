import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildFile, fold, notReady, type BuildEvent } from "./build.ts";
import { runCommand } from "./commands.ts";
import { findHero } from "./hero.ts";
import { PLAYBOOK } from "./playbook.ts";
import { makeHero, tempDir } from "./test-hero.ts";

const sh = (dir: string, ...args: string[]) => {
	const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(res.status, 0, res.stderr);
	return res.stdout.trim();
};
const REF = "refs/nosedive/pilot/dan/state";

test("a build record rides the pilot's state ref: saved on one machine, restored on another, scrubbed of machine-local lines", async () => {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = tempDir("katy-hero-b-");
	assert.equal(spawnSync("git", ["clone", "-q", remote, b]).status, 0);
	for (const dir of [a, b]) {
		sh(dir, "config", "user.email", "pilot@example.com");
		sh(dir, "config", "user.name", "Pilot");
	}
	const home = { a: tempDir("katy-home-a-"), b: tempDir("katy-home-b-") };
	const env = (side: "a" | "b") => ({ ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "dan", NOSEDIVE_USER_DIR: home[side] });
	const on = (dir: string, side: "a" | "b") => async (name: string, params: Record<string, unknown> = {}) => (await runCommand(name, params, { cwd: dir, env: env(side) })) as Record<string, any>;
	const A = on(a, "a");
	const B = on(b, "b");

	const { id } = (await A("build", { step: "start", thing: "a hello action", session: "s1" })).build;
	await A("build", { step: "note", id, what: "decision", text: "call it hello", by: "Dan Stace" });
	await A("build", { step: "note", id, what: "difit", text: "http://localhost:4966/" });
	const saved = await A("state", { step: "save", reason: "test" });
	assert.ok(saved.files.includes(`katy/builds/${id}.jsonl`), JSON.stringify(saved.files));
	const onRef = sh(remote, "show", `${REF}:katy/builds/${id}.jsonl`);
	assert.match(onRef, /call it hello/);
	assert.doesNotMatch(onRef, /localhost/, "a machine-local line never reaches the ref");

	await B("state", { step: "restore" });
	const there = (await B("build", { step: "show", id })).build;
	assert.deepEqual([there.thing, there.decisions[0].by, there.difit], ["a hello action", "Dan Stace", null]);
	assert.deepEqual((await B("build", { step: "list" })).builds.map((one: { id: string }) => one.id), [id]);

	// Removed here once closed and pruned: the next save drops it from the ref, as with a removed worktree's context.
	rmSync(buildFile(findHero(a, env("a")), id));
	await A("state", { step: "save", reason: "test" });
	assert.doesNotMatch(sh(remote, "ls-tree", "-r", "--name-only", REF), /katy\/builds\//);
});

test("fold: keys update items in place, a cut-short line is skipped, and notReady names each gap", () => {
	const at = "2026-12-09T00:00:00.000Z";
	const events: BuildEvent[] = [
		{ at, op: "start", thing: "t", feat: "f" },
		{ at, op: "note", what: "question", text: "which name?" },
		{ at, op: "note", what: "dive", text: "abc123", state: "blocked", by: "ada-stone" },
		{ at, op: "note", what: "pr", text: "u1", state: "draft", proof: "inline" },
	];
	const build = fold("x", events);
	assert.deepEqual(notReady(build), [
		"u1 has no moot or check (`--check <result>`)",
		"question q1 is still open: which name?",
		"dive abc123 is blocked",
		"no summary of what to look at (`build note <id> look <text>`)",
	]);
	const later = fold("x", [...events, { at, op: "note", what: "question", text: "q1", state: "answered", by: "Dan Stace" }, { at, op: "note", what: "pr", text: "u1", state: "closed" }]);
	assert.deepEqual([later.questions[0]!.state, later.questions[0]!.text, later.questions[0]!.by], ["answered", "which name?", "Dan Stace"]);
	assert.ok(notReady(later).includes("no PR yet (`build note <id> pr <url> --state draft`)"), "a closed PR doesn't count");
});

test("a cut-short line in the record is skipped, not fatal", async () => {
	const hero = makeHero();
	const { id } = (await runCommand("build", { step: "start", thing: "t" }, { cwd: hero })).build as { id: string };
	const file = buildFile(findHero(hero), id);
	spawnSync("sh", ["-c", `printf '{"at":"x","op":"no' >> '${file}'`]);
	assert.match(readFileSync(file, "utf8"), /"op":"no$/);
	await runCommand("build", { step: "note", id, what: "log", text: "after" }, { cwd: hero });
	const shown = (await runCommand("build", { step: "show", id }, { cwd: hero })).build as { thing: string; log: { text: string }[] };
	assert.deepEqual([shown.thing, shown.log.map((one) => one.text)], ["t", ["after"]]);
});

test("the playbook teaches katy, build <thing>: shape if needed, subagents only, draft PRs with Proof and a check, one ready report, always-improve", () => {
	assert.match(PLAYBOOK, /\*\*"katy, build <thing>"\*\*/);
	assert.match(PLAYBOOK, /### "katy, build <thing>"/);
	for (const text of [
		/katy:build start/,
		/Shape it first/,
		/only questions that block/,
		/never build yourself/,
		/draft PR with `## Proof`/,
		/or a fresh checker subagent/,
		/without the pilot/,
		/katy:build ready/,
		/ready for you to look at/,
		/the pilot's own rules/,
		/always-improve/i,
		/friction/,
		/After a compaction, `katy:build list`/,
	]) assert.match(PLAYBOOK, text);
});

test("the become-katy skill triggers on katy, build", () => {
	const skill = readFileSync(join(import.meta.dirname, "..", "..", "skills", "become-katy", "SKILL.md"), "utf8");
	assert.match(skill, /"katy, build <thing>"/);
});
