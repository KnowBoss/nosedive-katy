import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import { started } from "../lib/katy/roster.ts";
import { makeHero, runHook } from "../lib/katy/test-hero.ts";
import { i7f627194e8615bbabdf9ee13e5a3ae00 as agentStart } from "./i7f627194e8615bbabdf9ee13e5a3ae00.ts";
import { i98939627a9d3510eaa05d3958a7e159c as agentBrief } from "./i98939627a9d3510eaa05d3958a7e159c.ts";
import { i4a58b1c47088512db0c025dde9c75953 as agentStop } from "./i4a58b1c47088512db0c025dde9c75953.ts";

const pre = (tool: string, type = "general-purpose") => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt: "Do it.", subagent_type: type } });
const sub = (event: string, agent: string, type = "general-purpose", session = "s1") => JSON.stringify({ session_id: session, hook_event_name: event, agent_id: agent, agent_type: type });
const brief = async (hero: string, input: string) => {
	const lines = await runHook(agentBrief, hero, input);
	return lines.length ? JSON.parse(lines.join("\n")).hookSpecificOutput : null;
};

test("hook agent-brief", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	await runHook(agentStart, hero, pre("t1"));
	await runHook(agentStart, hero, pre("t2", "Explore"));
	await runHook(agentStart, hero, pre("t3"));

	assert.equal(await brief(hero, sub("SubagentStart", "a1", "general-purpose", "s2")), null, "another session: nothing");
	// The oldest unbound hold of the subagent's type, told to the subagent before its first prompt.
	const first = await brief(hero, sub("SubagentStart", "a1"));
	assert.equal(first.hookEventName, "SubagentStart");
	assert.match(first.additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.match(first.additionalContext, /KATY_SESSION=s1 npx -y nosedive@dev katy:agent ada-voss --worktree/);
	assert.match((await brief(hero, sub("SubagentStart", "a2"))).additionalContext, /^You are iris-quill/, "the Explore hold waits for an Explore subagent");
	assert.match((await brief(hero, sub("SubagentStart", "a3", "Explore"))).additionalContext, /^You are milo-hart/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.agentId]), [["ada-voss", "a1"], ["milo-hart", "a3"], ["iris-quill", "a2"]]);
	assert.match((await brief(hero, sub("SubagentStart", "a1"))).additionalContext, /^You are ada-voss/, "started again while held: the same name");
	assert.equal(await brief(hero, sub("SubagentStart", "nested")), null, "no hold left (a subagent's own subagent): nothing");

	// Resumed after its stop released the name: the same name back while it is idle.
	await runHook(agentStop, hero, sub("SubagentStop", "a1"));
	assert.ok(!started(h).some((r) => r.agent === "ada-voss"));
	assert.match((await brief(hero, sub("SubagentStart", "a1"))).additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.equal(started(h).find((r) => r.agent === "ada-voss")?.agentId, "a1");
});
