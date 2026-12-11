import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { i842a6611452b5c8ea3fea403babfaa03 as impl } from "./i842a6611452b5c8ea3fea403babfaa03.ts";

const PILOT = { pilot: "test-pilot" };

test("find-work --idle <category> <agents>... --pilot <user> [--hint <hint>] [--effort <name>] [--hero-pr <url>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-stone, ben-ash, cleo-cole]\n");
	const { json } = await runImpl(impl, hero, { idle: true, category: "tidy", agents: ["ada-stone", "ben-ash"], ...PILOT });
	assert.equal(json.thread, json.id);
	const [got] = await setup.wait();
	assert.deepEqual([got!.action, got!.agents, got!.agent, got!.category, got!.thread], ["find-work", "ada-stone,ben-ash", undefined, "tidy", json.thread]);
	assert.equal(got!.hint, "Stale docs, Drop-when met, overdue todos, old worktrees", "the category's hint by default");
	const titled = ((await runCommand("thread", {}, { cwd: hero })).threads as { id: string; title: string }[]).find((one) => one.id === json.thread)!;
	assert.equal(titled.title, "Find work for 2 idle agents (main)", "the count, and main mode where no effort is in context");
});

test("find-work --idle: an effort named titles it; each agent must be on the roster and idle; a refusal writes nothing", async () => {
	const { hero, ...setup } = await hookedHero();
	const cwd = { cwd: hero };
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-stone, ben-ash, cleo-cole]\n");
	const asked = await runCommand("find-work", { agents: "ada-stone, ben-ash,cleo-cole", category: "tidy", effort: "brij", ...PILOT }, cwd);
	const titled = ((await runCommand("thread", {}, cwd)).threads as { id: string; title: string }[]).find((one) => one.id === asked.thread)!;
	assert.equal(titled.title, "Find work for 3 idle agents (brij)");
	assert.equal((await setup.wait())[0]!.agents, "ada-stone,ben-ash,cleo-cole", "a comma- or space-split string as the CLI and rpc give it");
	// One agent busy in an outside work tree.
	const repo = tempDir("katy-outside-");
	spawnSync("git", ["-C", repo, "init", "-q", "-b", "work"]);
	spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "x"]);
	await runCommand("agent", { name: "cleo-cole", worktree: repo }, cwd);
	const refused = async (params: Record<string, unknown>) => {
		const r = await runImpl(impl, hero, { idle: true, category: "tidy", ...PILOT, ...params });
		assert.equal(r.failed, true, JSON.stringify(params));
		return r.json.code as string;
	};
	assert.equal(await refused({ agents: ["ada-stone", "cleo-cole"] }), "busy");
	assert.equal(await refused({ agents: ["ada-stone", "zed-moss"] }), "missing", "off the roster");
	assert.equal(await refused({ agents: ["ada-stone", "ada-stone"] }), "invalid", "listed twice");
	assert.equal(await refused({ agents: ["ada-stone", "Not A Name"] }), "invalid");
	assert.equal(await refused({ agents: [] }), "invalid", "none listed");
	assert.equal(await refused({ agents: ["ada-stone"], agent: "ben-ash" }), "invalid", "agent and agents both");
	assert.equal(await refused({ agents: ["ada-stone"], category: "pick" }), "invalid", "main mode: tidy only");
	assert.deepEqual(await setup.wait(), [], "nothing written");
	// The pilot's verdict on katy's proposal carries the agents.
	await runCommand("propose", { session: "s1", text: "ada-stone: drop stale docs; ben-ash: old worktrees", thread: asked.thread }, cwd);
	await runCommand("proposal-approve", { thread: asked.thread, ...PILOT }, cwd);
	const [verdict] = await setup.wait();
	assert.deepEqual([verdict!.action, verdict!.agents, verdict!.agent], ["find-work-approve", "ada-stone,ben-ash,cleo-cole", undefined]);
	// The single-agent form is as it was.
	const one = await runCommand("find-work", { agent: "ada-stone", category: "tidy", ...PILOT }, cwd);
	const single = ((await runCommand("thread", {}, cwd)).threads as { id: string; title: string }[]).find((each) => each.id === one.thread)!;
	assert.equal(single.title, "Find work for ada-stone: tidy");
	const [plain] = await setup.wait();
	assert.deepEqual([plain!.agent, plain!.agents], ["ada-stone", undefined]);
});
