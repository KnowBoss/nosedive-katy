import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import { assignments, started } from "../lib/katy/roster.ts";
import { rosterHero, runHook } from "../lib/katy/test-hero.ts";
import { i7f627194e8615bbabdf9ee13e5a3ae00 as agentStart } from "./i7f627194e8615bbabdf9ee13e5a3ae00.ts";
import { i98939627a9d3510eaa05d3958a7e159c as agentBrief } from "./i98939627a9d3510eaa05d3958a7e159c.ts";
import { i4a58b1c47088512db0c025dde9c75953 as agentStop } from "./i4a58b1c47088512db0c025dde9c75953.ts";

const pre = (tool: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt: "Do it.", subagent_type: "general-purpose" } });
const sub = (event: string, agent: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: "s1", hook_event_name: event, agent_id: agent, agent_type: "general-purpose", ...extra });

test("hook agent-stop", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	await runHook(agentStart, h.dir, pre("t1"));
	await runHook(agentBrief, h.dir, sub("SubagentStart", "a1"));
	// The subagent registers its worktree, as its brief says.
	await runCommand("agent", { name: "ada-voss", worktree: h.a }, { cwd: h.dir });
	assert.equal(assignments(hero).find((a) => a.agent === "ada-voss")?.path, h.a);

	assert.deepEqual(await runHook(agentStop, h.dir, sub("SubagentStop", "someone-else")), [], "an agent katy holds no name for (nested, internal): nothing");
	assert.equal(started(hero).length, 1);
	// Its own stop, even after another session took katy's claim over: prints nothing (output would keep it running),
	// and releases the hold and the worktree.
	await runCommand("connect", { session: "s9", harness: "claude-code", model: "claude-opus-5-5", "take-over": true }, { cwd: h.dir });
	assert.deepEqual(await runHook(agentStop, h.dir, sub("SubagentStop", "a1")), []);
	assert.equal(started(hero).length, 0);
	assert.equal(assignments(hero).find((a) => a.agent === "ada-voss"), undefined);
	assert.deepEqual(await runHook(agentStop, h.dir, sub("SubagentStop", "a1")), [], "again: nothing");

	// Its SubagentStart missed: Claude Code's meta file beside its transcript names the Agent call.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", "take-over": true }, { cwd: h.dir });
	await runHook(agentStart, h.dir, pre("t2"));
	const dir = join(h.dir, "transcripts", "s1", "subagents");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "agent-a2.meta.json"), JSON.stringify({ agentType: "general-purpose", description: "task t2", toolUseId: "t2", spawnDepth: 1 }));
	assert.equal(started(hero).length, 1);
	await runHook(agentStop, h.dir, sub("SubagentStop", "a2", { agent_transcript_path: join(dir, "agent-a2.jsonl") }));
	assert.equal(started(hero).length, 0);
	h.done();
});
