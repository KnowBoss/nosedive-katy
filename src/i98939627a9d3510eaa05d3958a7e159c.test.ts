import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pendingApprovals } from "../lib/katy/approvals.ts";
import { asker } from "../lib/katy/asker.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero, heroChannel } from "../lib/katy/hero.ts";
import type { KatyChannel } from "../lib/katy/channel.ts";
import { agentBrief as briefHook, agentHookInput, agentStop as stopHook, elsewhereBriefText, placeFromBrief, unnamedBriefText, worktreeIn } from "../lib/katy/hooks.ts";
import { COMMAND_RULES } from "../lib/katy/playbook.ts";
import { assign, assignments, reconciled, restedFirst, REUSE_COOLDOWN, rosterView, started, startedFile, unhold, type StartedRecord } from "../lib/katy/roster.ts";
import { cardApp, makeHero, rosterHero, runHook, tempDir } from "../lib/katy/test-hero.ts";
import { i7f627194e8615bbabdf9ee13e5a3ae00 as agentStart } from "./i7f627194e8615bbabdf9ee13e5a3ae00.ts";
import { i98939627a9d3510eaa05d3958a7e159c as agentBrief } from "./i98939627a9d3510eaa05d3958a7e159c.ts";
import { i4a58b1c47088512db0c025dde9c75953 as agentStop } from "./i4a58b1c47088512db0c025dde9c75953.ts";
import { id52da67c0f695f6eb9c2b9cf7d231efb as permission } from "./id52da67c0f695f6eb9c2b9cf7d231efb.ts";

const pre = (tool: string, type = "general-purpose") => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt: "Do it.", subagent_type: type } });
const sub = (event: string, agent: string, type = "general-purpose", session = "s1") => JSON.stringify({ session_id: session, hook_event_name: event, agent_id: agent, agent_type: type });
const brief = async (hero: string, input: string) => {
	const lines = await runHook(agentBrief, hero, input);
	return lines.length ? JSON.parse(lines.join("\n")).hookSpecificOutput : null;
};

test("hook agent-brief", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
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
	assert.equal((await brief(hero, sub("SubagentStart", "nested"))).additionalContext, unnamedBriefText(), "no hold left (a subagent's own subagent): no name, only the command rules");

	// Resumed after its stop released the name: the same name back while it is idle.
	await runHook(agentStop, hero, sub("SubagentStop", "a1"));
	assert.ok(!started(h).some((r) => r.agent === "ada-voss"));
	assert.match((await brief(hero, sub("SubagentStart", "a1"))).additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.equal(started(h).find((r) => r.agent === "ada-voss")?.agentId, "a1");
});

test("hook agent-brief: a subagent's own subagent, an internal agent and a resume never take katy's new hold", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	// a1 runs as ada-voss and stops.
	await runHook(agentStart, hero, pre("t1"));
	assert.match((await brief(hero, sub("SubagentStart", "a1"))).additionalContext, /ada-voss/);
	// a1 calls the Agent tool itself (its call carries agent_id): noted, no name held.
	assert.deepEqual(await runHook(agentStart, hero, JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "n1", agent_id: "a1", tool_input: { description: "inner", prompt: "x", subagent_type: "general-purpose" } })), []);
	// Then katy starts another: milo-hart held.
	await runHook(agentStart, hero, pre("t2"));
	// a1's own subagent starts first: it takes the noted call, not milo-hart.
	assert.equal((await brief(hero, sub("SubagentStart", "inner"))).additionalContext, unnamedBriefText());
	// Claude Code's internal agents (empty type) take nothing.
	assert.equal(await brief(hero, JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStart", agent_id: "internal", agent_type: "" })), null);
	await runHook(agentStop, hero, sub("SubagentStop", "a1"));
	// a1 resumed while milo-hart's hold waits: a1 gets ada-voss back, milo-hart stays for the new one.
	assert.match((await brief(hero, sub("SubagentStart", "a1"))).additionalContext, /^You are ada-voss/);
	assert.match((await brief(hero, sub("SubagentStart", "a2"))).additionalContext, /^You are milo-hart, a katy subagent \(task t2\)/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.agentId]).sort(), [["ada-voss", "a1"], ["milo-hart", "a2"]]);
});

test("hook agent-brief: a call refused after agent-start (its error result in katy's transcript) takes no subagent, and its name is free", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const transcript = join(hero, "s1.jsonl");
	const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
	const use = (id: string) => line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Agent", input: {} }] } });
	const refused = (id: string) => line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "Permission to use Agent has been denied." }] } });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: transcript });
	// leak-1 holds ada-voss, then a deny rule refuses it: Claude Code writes its error result.
	await runHook(agentStart, hero, withTranscript(pre("leak-1")));
	writeFileSync(transcript, use("leak-1") + refused("leak-1"));
	// The next call: ada-voss is free again.
	await runHook(agentStart, hero, withTranscript(pre("swap-1")));
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool]), [["ada-voss", "swap-1"]]);
	// And a refusal seen only at SubagentStart: its hold takes nobody, the started one gets its own name and task.
	await runHook(agentStart, hero, withTranscript(pre("leak-2")));
	writeFileSync(transcript, use("leak-1") + refused("leak-1") + use("swap-1") + use("leak-2") + refused("leak-2"));
	const told = await brief(hero, withTranscript(sub("SubagentStart", "a1")));
	assert.match(told.additionalContext, /^You are ada-voss, a katy subagent \(task swap-1\)/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool, r.agentId]), [["ada-voss", "swap-1", "a1"]]);
});

test("hook agent-brief: a background launch's own result (no is_error) comes before SubagentStart and keeps its hold, sequential or parallel", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const transcript = join(hero, "s1.jsonl");
	const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
	const use = (id: string) => line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Agent", input: { run_in_background: true } }] } });
	const launched = (id: string) => line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: "Async agent launched successfully." }] }] } });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: transcript });
	// Sequential: launched, then started.
	await runHook(agentStart, hero, withTranscript(pre("bg-1")));
	writeFileSync(transcript, use("bg-1") + launched("bg-1"));
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "a1")))).additionalContext, /^You are ada-voss, a katy subagent \(task bg-1\)/);
	// Parallel: both calls held and launched before either starts; each keeps its own name.
	await runHook(agentStart, hero, withTranscript(pre("bg-2")));
	await runHook(agentStart, hero, withTranscript(pre("bg-3")));
	writeFileSync(transcript, use("bg-1") + launched("bg-1") + use("bg-2") + use("bg-3") + launched("bg-2") + launched("bg-3"));
	const a2 = (await brief(hero, withTranscript(sub("SubagentStart", "a2")))).additionalContext;
	const a3 = (await brief(hero, withTranscript(sub("SubagentStart", "a3")))).additionalContext;
	assert.match(a2, /^You are milo-hart/);
	assert.match(a3, /^You are iris-quill/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool, r.agentId]), [["ada-voss", "bg-1", "a1"], ["milo-hart", "bg-2", "a2"], ["iris-quill", "bg-3", "a3"]]);
});

test("hook agent-brief: parallel starts whose SubagentStart comes out of call order each get their own name and brief, by their launch result", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const transcript = join(hero, "s1.jsonl");
	const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
	const named = (tool: string, name: string) => JSON.stringify({ session_id: "s1", transcript_path: transcript, hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `${name}: ${tool} work`, prompt: `You are ${name}. Do ${tool}.`, subagent_type: "general-purpose", run_in_background: true } });
	const use = (ids: string[]) => line({ type: "assistant", message: { role: "assistant", content: ids.map((id) => ({ type: "tool_use", id, name: "Agent", input: {} })) } });
	// Claude Code's background launch result: the call's tool_use_id, and in toolUseResult the subagent's agentId.
	const launched = (tool: string, agent: string, name: string) => line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: [{ type: "text", text: `Async agent launched successfully.\nagentId: ${agent}` }] }] }, toolUseResult: { isAsync: true, status: "async_launched", agentId: agent, description: `${name}: ${tool} work` } });
	const start = (agent: string) => brief(hero, JSON.stringify({ session_id: "s1", transcript_path: transcript, hook_event_name: "SubagentStart", agent_id: agent, agent_type: "general-purpose" }));
	// One message, three Agent calls: each PreToolUse holds its brief's name, in call order.
	await runHook(agentStart, hero, named("p-1", "ada-voss"));
	await runHook(agentStart, hero, named("p-2", "milo-hart"));
	await runHook(agentStart, hero, named("p-3", "iris-quill"));
	writeFileSync(transcript, use(["p-1", "p-2", "p-3"]) + launched("p-1", "x1", "ada-voss") + launched("p-2", "x2", "milo-hart") + launched("p-3", "x3", "iris-quill"));
	// Their SubagentStarts arrive in another order (and no meta file yet: Claude Code writes it after the hook).
	const third = await start("x3");
	const first = await start("x1");
	const second = await start("x2");
	assert.match(third.additionalContext, /^You are iris-quill, a katy subagent \(iris-quill: p-3 work\)/);
	assert.match(first.additionalContext, /^You are ada-voss, a katy subagent \(ada-voss: p-1 work\)/);
	assert.match(second.additionalContext, /^You are milo-hart, a katy subagent \(milo-hart: p-2 work\)/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool, r.agentId]), [["ada-voss", "p-1", "x1"], ["milo-hart", "p-2", "x2"], ["iris-quill", "p-3", "x3"]]);
});

test("hook agent-brief: a subagent whose launch the transcript doesn't show yet never takes a hold another subagent's launch claims", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const transcript = join(hero, "s1.jsonl");
	const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
	const launched = (tool: string, agent: string) => line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: [{ type: "text", text: "Async agent launched successfully." }] }] }, toolUseResult: { isAsync: true, status: "async_launched", agentId: agent, description: `task ${tool}` } });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: transcript });
	await runHook(agentStart, hero, withTranscript(pre("q-1")));
	await runHook(agentStart, hero, withTranscript(pre("q-2")));
	await runHook(agentStart, hero, withTranscript(pre("q-3")));
	// Only q-1's launch is in the transcript, and it names y1: y3 starts first and falls back to call order, past q-1.
	writeFileSync(transcript, launched("q-1", "y1"));
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "y3")))).additionalContext, /^You are milo-hart, a katy subagent \(task q-2\)/);
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "y1")))).additionalContext, /^You are ada-voss, a katy subagent \(task q-1\)/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool, r.agentId]), [["ada-voss", "q-1", "y1"], ["milo-hart", "q-2", "y3"], ["iris-quill", "q-3", null]]);
});

test("hook agent-brief: an unheld background call never takes a pending foreground call's hold of the same type", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const transcript = join(hero, "s1.jsonl");
	const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
	const use = (ids: string[]) => line({ type: "assistant", message: { role: "assistant", content: ids.map((id) => ({ type: "tool_use", id, name: "Agent", input: {} })) } });
	const launched = (tool: string, agent: string) => line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: [{ type: "text", text: "Async agent launched successfully." }] }] }, toolUseResult: { isAsync: true, status: "async_launched", agentId: agent, description: `task ${tool}` } });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: transcript });
	// One message: a foreground call katy holds, and a background call of the same type that held nothing (let through
	// unnamed under a soft limit, or agent-start not loaded). Only the background launch's result is in the transcript.
	await runHook(agentStart, hero, withTranscript(pre("fg-1")));
	writeFileSync(transcript, use(["fg-1", "bg-1"]) + launched("bg-1", "b1"));
	// The background subagent starts first: its own call is known and held nothing, so fg-1's hold isn't its.
	assert.doesNotMatch((await brief(hero, withTranscript(sub("SubagentStart", "b1")))).additionalContext, /^You are ada-voss/);
	assert.equal(started(h).find((r) => r.tool === "fg-1")?.agentId, null, "the foreground hold stays unbound");
	// The foreground subagent (no launch result yet) then takes its own hold.
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "f1")))).additionalContext, /^You are ada-voss, a katy subagent \(task fg-1\)/);
	assert.equal(started(h).find((r) => r.tool === "fg-1")?.agentId, "f1");
});

/** Claude Code's own record of a subagent, beside its transcript: `<session>/subagents/agent-<id>.meta.json`. */
const writeMeta = (hero: string, agent: string, meta: Record<string, unknown>) => {
	const dir = join(hero, "s1", "subagents");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `agent-${agent}.meta.json`), JSON.stringify(meta));
	return { transcript: join(dir, `agent-${agent}.jsonl`), meta: join(dir, `agent-${agent}.meta.json`) };
};

test("hook agent-brief: katy's own subagent whose launch held no name (no agent-start, or another type) still takes an idle roster name (#120)", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(hero, "s1.jsonl") });
	// PreToolUse never ran (its hook wasn't loaded yet): only SubagentStart, and Claude Code's meta file for the launch.
	writeMeta(hero, "a1", { agentType: "general-purpose", description: "build the signed plan", toolUseId: "t1", spawnDepth: 1 });
	const told = await brief(hero, withTranscript(sub("SubagentStart", "a1")));
	assert.match(told?.additionalContext ?? "", /^You are ada-voss, a katy subagent \(build the signed plan\)/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool, r.agentId]), [["ada-voss", "t1", "a1"]]);
	assert.deepEqual(rosterView(h).roster.filter((r) => r.busy).map((r) => r.name), ["ada-voss"], "the pilot's roster shows it busy");
	// A description opening with a roster name ("<name>: <task>") gets that name.
	writeMeta(hero, "a2", { agentType: "general-purpose", description: "iris-quill: port it", toolUseId: "t2", spawnDepth: 1 });
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "a2"))))?.additionalContext ?? "", /^You are iris-quill/);
	// SubagentStop frees it again.
	await runHook(agentStop, hero, JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: "a1", agent_transcript_path: join(hero, "s1", "subagents", "agent-a1.jsonl") }));
	assert.deepEqual(started(h).map((r) => r.agent), ["iris-quill"]);

	// A hold made for another type than the subagent starts as: the hold of its own Agent call (by tool id), not a second name.
	// ada-voss was released just now, so it rests (#179): the call holds milo-hart.
	await runHook(agentStart, hero, withTranscript(pre("t3")));
	writeMeta(hero, "a3", { agentType: "claude", description: "task t3", toolUseId: "t3", spawnDepth: 1 });
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "a3", "claude"))))?.additionalContext ?? "", /^You are milo-hart, a katy subagent \(task t3\)/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.agentId]), [["iris-quill", "a2"], ["milo-hart", "a3"]]);

	// A subagent's own subagent (spawnDepth 2) takes no name.
	writeMeta(hero, "inner", { agentType: "general-purpose", description: "inner", toolUseId: "n1", spawnDepth: 2 });
	assert.equal((await brief(hero, withTranscript(sub("SubagentStart", "inner")))).additionalContext, unnamedBriefText(), "no name, only the command rules");
	// The last idle name, then the roster is full: no name to take, and the roster says so.
	assert.equal(rosterView(h).full, false);
	writeMeta(hero, "a4", { agentType: "general-purpose", description: "four", toolUseId: "t4", spawnDepth: 1 });
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "a4"))))?.additionalContext ?? "", /^You are ada-voss/, "a resting name still goes when no other is idle");
	writeMeta(hero, "a5", { agentType: "general-purpose", description: "five", toolUseId: "t5", spawnDepth: 1 });
	assert.equal((await brief(hero, withTranscript(sub("SubagentStart", "a5")))).additionalContext, unnamedBriefText(), "no name, only the command rules");
	assert.equal(rosterView(h).full, true);
});

test("hook agent-brief: a brief's `Your worktree: <path>` gives the subagent's name that worktree when it starts (#120)", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	const call = JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "t1", tool_input: { description: "fix it", prompt: `You are ada-voss. Fix the bug.\n\nYour worktree: ${h.a}\nBranch: a.\n`, subagent_type: "general-purpose" } });
	await runHook(agentStart, h.dir, call);
	assert.match((await brief(h.dir, sub("SubagentStart", "a1")))?.additionalContext ?? "", /^You are ada-voss/);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a);
	// A brief naming a path that isn't a work tree: the name stays held, with no worktree, and nothing fails.
	await runHook(agentStart, h.dir, JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "t2", tool_input: { description: "milo-hart: other", prompt: "Your worktree: /nowhere/at/all.", subagent_type: "general-purpose" } }));
	assert.match((await brief(h.dir, sub("SubagentStart", "a2")))?.additionalContext ?? "", /^You are milo-hart/);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "milo-hart")?.worktree, null);
});

test("hook agent-brief: a reviewer's brief naming another agent's `Worktree:` gives the reviewer no worktree, even one naming the reviewer; only `Your worktree:` places; a path with spaces is the rest of the line", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	const call = (tool: string, description: string, prompt: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description, prompt, subagent_type: "general-purpose" } });
	// The reviewer's brief names the worktree of the agent whose work it reviews, not its own.
	await runHook(agentStart, h.dir, call("t1", "review the fix", `Review ada-voss's fix.\n\nWorktree: ${h.b}\n`));
	assert.match((await brief(h.dir, sub("SubagentStart", "r1")))?.additionalContext ?? "", /^You are ada-voss/);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree, null, "the reviewer isn't placed in it");
	assert.equal(started(hero)[0]?.worktree, undefined);
	// A reviewer its brief names, sent to re-check another agent's fix there: still not placed.
	await runHook(agentStart, h.dir, call("t3", "re-check the fix", `You are milo-hart, re-check ada-voss's fix.\nWorktree: ${h.b}\n`));
	assert.match((await brief(h.dir, sub("SubagentStart", "r2")))?.additionalContext ?? "", /^You are milo-hart/);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "milo-hart")?.worktree, null, "the named reviewer isn't placed in it");
	await stopHook(hero, {} as KatyChannel, agentHookInput(sub("SubagentStop", "r2")));
	// A worktree whose path has a space, for the agent the description names.
	const spaced = join(h.dir, ".nosedive", "local", "feats", "with space");
	h.git(h.dir, "worktree", "add", "-q", "-b", "c", spaced);
	await runHook(agentStart, h.dir, call("t2", "milo-hart: port it", `Port it.\nYour worktree: ${spaced}\n`));
	assert.match((await brief(h.dir, sub("SubagentStart", "m1")))?.additionalContext ?? "", /^You are milo-hart/);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "milo-hart")?.worktree?.path, spaced);
	// Read as the line says: what is in backticks, else the whole rest of it; only an explicit `Your worktree:` line.
	assert.equal(worktreeIn("Your worktree: /a b/c."), "/a b/c");
	assert.equal(worktreeIn("You are ada-voss.\n- Your worktree: `/a b/c`, branch x"), "/a b/c");
	assert.equal(worktreeIn(`Your worktree: ${h.a}, branch a.`), `${h.a}, branch a`, "no first-word fallback");
	assert.equal(worktreeIn("You are ada-voss.\nWorktree: /a/b"), null);
	assert.equal(worktreeIn("Your worktree: somewhere"), null);
	// A hero reached through a symlink: its main checkout is still katy's, never an agent's worktree.
	const link = `${h.dir}-link`;
	symlinkSync(h.dir, link);
	const linked = findHero(link, { ...process.env, NOSEDIVE_HERO: "" });
	assert.throws(() => assign(linked, "ada-voss", h.dir), /the hero's main checkout/);
	assert.ok(!assignments(linked).some((a) => a.path === h.dir), "the main checkout isn't listed as a worktree");
	rmSync(link);
});

test("a name its finished subagent held is taken off its worktree too, so the resumed subagent gets the name back and can be placed again", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(h.dir, "s1.jsonl") });
	const call = (tool: string, prompt: string) => withTranscript(JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt, subagent_type: "general-purpose" } }));
	await runHook(agentStart, h.dir, call("t1", `You are ada-voss.\nYour worktree: ${h.a}\n`));
	const files = writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a);
	// It finished with no SubagentStop; the next hook to touch the roster frees its name and its worktree.
	const old = new Date(Date.now() - 60_000);
	utimesSync(files.transcript, old, old);
	writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1, finished: true });
	await runHook(agentStart, h.dir, call("t2", "Do it."));
	assert.deepEqual(started(hero).map((r) => r.agent), ["milo-hart"]);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree, null, "taken off its worktree");
	// Resumed: its name back (no worktree holds it now), and it can be placed again.
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	assert.equal(assign(hero, "ada-voss", h.b).path, h.b);
});

test("a worktree a finished subagent's name was given after it finished stays its when the prune frees the name", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(h.dir, "s1.jsonl") });
	const call = (tool: string, prompt: string) => withTranscript(JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt, subagent_type: "general-purpose" } }));
	await runHook(agentStart, h.dir, call("t1", "You are ada-voss."));
	const files = writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	// It finished with no SubagentStop, and nothing has pruned it yet.
	const old = new Date(Date.now() - 60_000);
	utimesSync(files.transcript, old, old);
	writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1, finished: true });
	await new Promise((done) => setTimeout(done, 20));
	// Then katy gives its name a worktree for the next one, after the finish mark.
	assert.equal(assign(hero, "ada-voss", h.b).path, h.b);
	// The next hook's prune frees the finished hold, and leaves the worktree assigned after it.
	await runHook(agentStart, h.dir, call("t2", "Do it."));
	assert.ok(!started(hero).some((r) => r.agent === "ada-voss"), "the finished hold is gone");
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.b, "still placed");
});

test("placeFromBrief runs assign outside started.json's lock, and undoes the placement when the name is no longer the subagent's", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	await runHook(agentStart, h.dir, pre("t1"));
	await brief(h.dir, sub("SubagentStart", "a1"));
	const lock = `${startedFile(hero)}.lock`;
	// Still bound: placed, and the lock was free while assign ran.
	let locked: boolean | null = null;
	const placed = placeFromBrief(hero, "a1", "ada-voss", h.a, (hr, name, wt) => {
		locked = existsSync(lock);
		return assign(hr, name, wt);
	});
	assert.equal(locked, false, "assign runs outside the lock");
	assert.equal(placed?.path, h.a);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a);
	// Its hold dropped while assign ran (the subagent stopped): the placement just made is undone.
	await runHook(agentStart, h.dir, pre("t2"));
	await brief(h.dir, sub("SubagentStart", "a2"));
	const undone = placeFromBrief(hero, "a2", "milo-hart", h.b, (hr, name, wt) => {
		const made = assign(hr, name, wt);
		unhold(hr, (r) => r.agentId === "a2");
		return made;
	});
	assert.equal(undone, null);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "milo-hart")?.worktree, null, "not left placed");
});

test("hook agent-stop after Claude Code marked the meta file finished: the subagent's name is still found, and its worktree released", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(h.dir, "s1.jsonl") });
	await runHook(agentStart, h.dir, withTranscript(JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "t1", tool_input: { description: "ada-voss: fix it", prompt: `Your worktree: ${h.a}`, subagent_type: "general-purpose" } })));
	const files = writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "ada-voss: fix it", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	await brief(h.dir, withTranscript(sub("SubagentStart", "a1")));
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a);
	const old = new Date(Date.now() - 60_000);
	utimesSync(files.transcript, old, old);
	writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "ada-voss: fix it", toolUseId: "t1", spawnDepth: 1, finished: true });
	const stop = await stopHook(hero, {} as KatyChannel, agentHookInput(JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: "a1", agent_transcript_path: files.transcript })));
	assert.equal(stop.agent, "ada-voss");
	assert.deepEqual(started(hero), []);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree, null);
});

test("a name held for a subagent Claude Code's meta file says finished is free, though no SubagentStop came; a resume gets it back", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(hero, "s1.jsonl") });
	await runHook(agentStart, hero, withTranscript(pre("t1")));
	const files = writeMeta(hero, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	assert.deepEqual(started(h).map((r) => r.agent), ["ada-voss"], "running: busy");
	// It finished (its stop hook wasn't loaded in that session): Claude Code marks its meta file, after its last write.
	const past = new Date(Date.now() - 60_000);
	utimesSync(files.transcript, past, past);
	writeMeta(hero, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1, finished: true });
	assert.deepEqual(started(h), [], "finished: idle on the roster");
	assert.equal(rosterView(h).roster.find((r) => r.name === "ada-voss")?.busy, false);
	// Resumed (SendMessage): its SubagentStart comes before its transcript is written, the meta file still says finished
	// from the first run. The same name back, and it stays busy: the mark is older than this hold.
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.agentId]), [["ada-voss", "a1"]], "resumed, transcript not written yet: busy");
	writeFileSync(files.transcript, "{}\n{}\n");
	assert.deepEqual(started(h).map((r) => [r.agent, r.agentId]), [["ada-voss", "a1"]]);
	// It finishes again: marked after this hold began, after its last write. Idle.
	utimesSync(files.transcript, past, past);
	writeMeta(hero, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1, finished: true });
	assert.deepEqual(started(h), [], "finished again: idle");
});

/** A roster hero katy's session s1 is connected to, with its `withTranscript` and an Agent call `call(tool, prompt, description)`. */
async function hookHero(names: string) {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), `katy:\n  subagents: [${names}]\n`);
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(h.dir, "s1.jsonl") });
	const call = (tool: string, prompt: string, description = `task ${tool}`) => withTranscript(JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description, prompt, subagent_type: "general-purpose" } }));
	return { h, hero, withTranscript, call };
}

/** a1 runs as the name its call holds, then finishes with no SubagentStop: its meta file marked after its last write. */
async function runAndFinish(dir: string, withTranscript: (input: string) => string, description: string) {
	const files = writeMeta(dir, "a1", { agentType: "general-purpose", description, toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	const told = (await brief(dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "";
	const old = new Date(Date.now() - 60_000);
	utimesSync(files.transcript, old, old);
	writeMeta(dir, "a1", { agentType: "general-purpose", description, toolUseId: "t1", spawnDepth: 1, finished: true });
	return { files, told };
}

test("hook agent-stop whose own prune freed the hold releases nothing by name: a hold the name has again is kept (#167)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", "You are ada-voss."));
	const { files, told } = await runAndFinish(h.dir, withTranscript, "task t1");
	assert.match(told, /^You are ada-voss/);
	// Between the stop's prune and its release, another subagent takes the freed name: here, its hold is already there.
	const file = startedFile(hero);
	const value = JSON.parse(readFileSync(file, "utf8")) as { started: Record<string, unknown>[] };
	value.started.push({ agent: "ada-voss", session: "s1", tool: "t2", agentId: "a2", description: "task t2", type: "general-purpose", since: new Date().toISOString() });
	writeFileSync(file, JSON.stringify(value));
	const stop = await stopHook(hero, {} as KatyChannel, agentHookInput(JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: "a1", agent_transcript_path: files.transcript })));
	assert.deepEqual([stop.agent, stop.why], ["ada-voss", "pruned"], "a1's name is still found");
	assert.deepEqual(started(hero).map((r) => [r.agent, r.agentId]), [["ada-voss", "a2"]], "a2's hold of the name is its own");
});

test("in Stop, a subagent whose hold its own stop's prune freed still reports and steps the wind-down, and releases nothing by name", async () => {
	const stopIn = async (parallel: boolean) => {
		const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
		await runHook(agentStart, h.dir, call("t1", "You are ada-voss."));
		const { files } = await runAndFinish(h.dir, withTranscript, "task t1");
		if (parallel) {
			const file = startedFile(hero);
			const value = JSON.parse(readFileSync(file, "utf8")) as { started: Record<string, unknown>[] };
			value.started.push({ agent: "ada-voss", session: "s1", tool: "t2", agentId: "a2", description: "task t2", type: "general-purpose", since: new Date().toISOString() });
			writeFileSync(file, JSON.stringify(value));
		}
		const channel = heroChannel(hero);
		await channel.setPresence("stop", { user: "test-pilot", via: "brij" });
		const stop = await stopHook(hero, channel, agentHookInput(JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: "a1", agent_transcript_path: files.transcript, last_assistant_message: "Committed at abc1234." })), { windDown: true });
		const presence = (await runCommand("presence", {}, { cwd: h.dir })).presence as Record<string, any>;
		return { hero, stop, presence };
	};
	// Nothing else runs: the report is recorded, then the step posts Safe to switch.
	const alone = await stopIn(false);
	assert.deepEqual([alone.stop.agent, alone.stop.why, alone.stop.released], ["ada-voss", "pruned", null]);
	assert.ok(alone.stop.reported && alone.stop.safe, JSON.stringify(alone.stop));
	assert.deepEqual([alone.presence.windDown.state, alone.presence.windDown.reported], ["safe", ["ada-voss"]]);
	// Another subagent took the freed name meanwhile: the report is recorded, its hold is kept, so not safe yet.
	const taken = await stopIn(true);
	assert.deepEqual([taken.stop.agent, taken.stop.why, taken.stop.released], ["ada-voss", "pruned", null]);
	assert.ok(taken.stop.reported, JSON.stringify(taken.stop));
	assert.equal(taken.stop.safe, undefined, "a2 still runs as ada-voss");
	assert.deepEqual(started(taken.hero).map((r) => [r.agent, r.agentId]), [["ada-voss", "a2"]], "a2's hold of the name is its own");
	assert.deepEqual([taken.presence.windDown.state, taken.presence.windDown.reported], ["winding-down", ["ada-voss"]]);
});

for (const windDown of [false, true]) test(`hook agent-stop${windDown ? " in Stop" : ""} releases by agent id: a name a new call takes between its two locks keeps its hold and worktree (#171)`, async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", `You are ada-voss.\nYour worktree: ${h.a}\n`));
	const files = writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a);
	const channel = windDown ? heroChannel(hero) : ({} as KatyChannel);
	if (windDown) await channel.setPresence("stop", { user: "test-pilot", via: "brij" });
	const stop = await stopHook(hero, channel, agentHookInput(JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: "a1", agent_transcript_path: files.transcript, last_assistant_message: "Done." })), { windDown, beforeRelease: async () => {
		// After the stop's first lock found a1's hold: Claude Code marks a1 finished, a parallel hook's prune frees the
		// name (and h.a), an agent-start gives it to a new call, and katy places that one in h.b.
		const old = new Date(Date.now() - 60_000);
		utimesSync(files.transcript, old, old);
		writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1, finished: true });
		unhold(hero, () => false);
		assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree, null, "the prune took the name off h.a");
		if (!windDown) await runHook(agentStart, h.dir, call("t2", "You are ada-voss."));
		else {
			// In Stop agent-start holds no new name; a subagent already launched does (agent-brief), as here.
			const file = startedFile(hero);
			const value = JSON.parse(readFileSync(file, "utf8")) as { started: Record<string, unknown>[] };
			value.started.push({ agent: "ada-voss", session: "s1", tool: "t2", agentId: "a2", description: "task t2", type: "general-purpose", since: new Date().toISOString() });
			writeFileSync(file, JSON.stringify(value));
		}
		assert.deepEqual(started(hero).map((r) => [r.agent, r.tool]), [["ada-voss", "t2"]], "the new call holds the name");
		await new Promise((done) => setTimeout(done, 20));
		assign(hero, "ada-voss", h.b);
	} });
	assert.deepEqual([stop.agent, stop.released, stop.why], ["ada-voss", null, "pruned"]);
	assert.deepEqual(started(hero).map((r) => [r.agent, r.tool]), [["ada-voss", "t2"]], "the new call's hold is kept");
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.b, "and its worktree");
	if (windDown) {
		assert.ok(stop.reported, JSON.stringify(stop));
		assert.equal(stop.safe, undefined, "the new call still runs as ada-voss");
	}
});

test("hook agent-stop with its hold still there drops the hold with its agent id, not another of the same name, and frees its worktree (#171)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", `You are ada-voss.\nYour worktree: ${h.a}\n`));
	const files = writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	await brief(h.dir, withTranscript(sub("SubagentStart", "a1")));
	await runHook(agentStart, h.dir, call("t2", "You are milo-hart."));
	// Another subagent's hold of the same name, first in the file, where a match by name would find it before a1's.
	const file = startedFile(hero);
	const value = JSON.parse(readFileSync(file, "utf8")) as { started: Record<string, unknown>[] };
	value.started.unshift({ agent: "ada-voss", session: "s1", tool: "t9", agentId: "a9", description: "task t9", type: "general-purpose", since: new Date().toISOString() });
	writeFileSync(file, JSON.stringify(value));
	const stop = await stopHook(hero, {} as KatyChannel, agentHookInput(JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: "a1", agent_transcript_path: files.transcript })));
	assert.deepEqual([stop.agent, stop.released, stop.why], ["ada-voss", h.a, undefined]);
	assert.deepEqual(started(hero).map((r) => [r.agent, r.agentId]).sort(), [["ada-voss", "a9"], ["milo-hart", null]], "only a1's hold is dropped");
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree, null);
});

test("a freed name given a worktree after its finish mark stays placed: a resume doesn't bind it (#167)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", "You are ada-voss."));
	assert.match((await runAndFinish(h.dir, withTranscript, "task t1")).told, /^You are ada-voss/);
	await new Promise((done) => setTimeout(done, 20));
	// Katy gives the name its next work after the finish mark, before anything prunes the finished hold.
	assert.equal(assign(hero, "ada-voss", h.b).path, h.b);
	// a1 resumed: this call's prune frees ada-voss, but the name works in h.b, so a1 doesn't get it back.
	assert.equal((await brief(h.dir, withTranscript(sub("SubagentStart", "a1")))).additionalContext, elsewhereBriefText("ada-voss"), "no name, told its earlier name works elsewhere");
	assert.ok(!started(hero).some((r) => r.agent === "ada-voss"), "not bound to the resume");
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.b, "still placed");
	// Its cards agree with its brief: placed before its release, the name isn't a1's (#204).
	assert.equal(asker(hero, { connected: false } as never, { cwd: h.dir, session: "s1", agentId: "a1" }).agent, null);
});

test("katy:agent on the worktree a name already has refreshes its time once its subagent finished, so the prune leaves it placed (#167)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", `You are ada-voss.\nYour worktree: ${h.a}\n`));
	const files = writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	const since = assignments(hero).find((a) => a.agent === "ada-voss")!.since!;
	await new Promise((done) => setTimeout(done, 20));
	assign(hero, "ada-voss", h.a);
	assert.equal(assignments(hero).find((a) => a.agent === "ada-voss")!.since, since, "while its subagent runs: kept");
	const old = new Date(Date.now() - 60_000);
	utimesSync(files.transcript, old, old);
	writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1, finished: true });
	await new Promise((done) => setTimeout(done, 20));
	// Finished: katy gives the name the same worktree for its next work.
	assign(hero, "ada-voss", h.a);
	assert.ok(Date.parse(assignments(hero).find((a) => a.agent === "ada-voss")!.since!) > Date.parse(since), "refreshed");
	await runHook(agentStart, h.dir, call("t2", "Do it."));
	assert.ok(!started(hero).some((r) => r.agent === "ada-voss"), "the finished hold is gone");
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a, "still placed");
});

test("hook agent-brief: an unheld subagent whose description names a name katy placed first takes that name, as agent-start does (#167)", async () => {
	const { h, hero, withTranscript } = await hookHero("ada-voss, milo-hart");
	// katy:agent first, then the launch, with no agent-start loaded.
	assign(hero, "milo-hart", h.a);
	writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "milo-hart: port it", toolUseId: "t1", spawnDepth: 1 });
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are milo-hart/);
	assert.deepEqual(started(hero).map((r) => [r.agent, r.agentId]), [["milo-hart", "a1"]]);
	// One naming no one takes the first idle name, never a placed one.
	writeMeta(h.dir, "a2", { agentType: "general-purpose", description: "other", toolUseId: "t2", spawnDepth: 1 });
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a2"))))?.additionalContext ?? "", /^You are ada-voss/);
});

test("hook agent-brief: every subagent of katy's session gets the command rules, named or not; others get nothing", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	for (const rule of [
		"one plain command per tool call, never a compound command: no `;`, `&&`, `||`, pipes (`| tail`, `| head`), commands split over several lines, `$(…)` or backtick substitution, or a trailing `&`; no `cd`, `VAR=…;` prefixes or shell functions",
		"literal paths",
		"no shell variables and no stray `NAME=` assignments",
		"push only with an explicit refspec (`git -C <path> push origin HEAD:refs/heads/<branch>`), never a bare `git push`",
		"no wrapper (such as `timeout`) between an env prefix and the command",
		"no `git stash` in a worktree that shares its repository with others",
		"A guarded command (push, land, merge, delete, kill, …) may raise a permission prompt that waits on the pilot",
	])
		assert.ok(COMMAND_RULES.includes(rule), rule);
	assert.ok(COMMAND_RULES.startsWith("Command rules: one plain command per tool call, never a compound command:"), COMMAND_RULES);

	// A named subagent: its name first, the command rules in its note.
	await runHook(agentStart, hero, pre("t1"));
	const named = (await brief(hero, sub("SubagentStart", "a1"))).additionalContext as string;
	assert.match(named, /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.ok(named.includes(` ${COMMAND_RULES}`), named);
	// No hold for it (a subagent's own, or one unnamed under a soft limit): the command rules alone, no name.
	const unnamed = (await brief(hero, sub("SubagentStart", "a2"))).additionalContext as string;
	assert.equal(unnamed, `You are a subagent in a katy session's tree, with no roster name. ${COMMAND_RULES}`);
	assert.ok(!unnamed.includes("ada-voss"));
	// Not katy's session, an internal agent, no agent id: nothing.
	assert.equal(await brief(hero, sub("SubagentStart", "a3", "general-purpose", "s2")), null);
	assert.equal(await brief(hero, sub("SubagentStart", "a4", "")), null);
	assert.equal(await brief(hero, JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStart", agent_type: "general-purpose" })), null);
});

test("hook agent-brief: a resumed subagent whose earlier name another subagent holds is told so, with its own why, and takes no name", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", "You are ada-voss."));
	assert.match((await runAndFinish(h.dir, withTranscript, "task t1")).told, /^You are ada-voss/);
	// a1 stopped and its name went to a2.
	await runHook(agentStop, h.dir, withTranscript(sub("SubagentStop", "a1")));
	await runHook(agentStart, h.dir, call("t2", "You are ada-voss."));
	writeMeta(h.dir, "a2", { agentType: "general-purpose", description: "task t2", toolUseId: "t2", spawnDepth: 1 });
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a2"))))?.additionalContext ?? "", /^You are ada-voss/);
	// a1 resumed: ada-voss is a2's now.
	const channel = { claim: async () => ({ session: "s1" }) } as unknown as KatyChannel;
	const resumed = await briefHook(hero, channel, agentHookInput(withTranscript(sub("SubagentStart", "a1"))));
	assert.deepEqual([resumed.agent, resumed.why], [null, "name-elsewhere"]);
	const told = JSON.parse(resumed.printed!).hookSpecificOutput.additionalContext as string;
	assert.equal(told, elsewhereBriefText("ada-voss"));
	assert.ok(told.includes("Your earlier name ada-voss now works elsewhere: don't run katy:agent under it, and never --done it."), told);
	assert.ok(told.includes(COMMAND_RULES), told);
	assert.notEqual(told, unnamedBriefText());
	assert.deepEqual(started(hero).filter((r) => r.agent === "ada-voss").map((r) => r.agentId), ["a2"], "the name stays a2's");
});

/** A roster hero (hookHero) with brij up to show cards, and `askedBy(agentId)`: who a card says asks for a1's command run from the hero checkout. */
async function cardHero(names: string) {
	const hooked = await hookHero(names);
	const { h, hero } = hooked;
	const userDir = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = tempDir("katy-user-claude-");
	const app = cardApp(h.dir, "brij");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: h.dir });
	const askedBy = async (agentId: string) => {
		// The command rules' way: `git -C <worktree>` from the hero checkout, so the cwd names no worktree.
		const pending = runHook(permission, h.dir, JSON.stringify({ session_id: "s1", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: `git -C ${h.a} push origin HEAD:refs/heads/a` }, cwd: h.dir, agent_id: agentId, agent_type: "general-purpose" }));
		for (let i = 0; i < 200 && !pendingApprovals(heroChannel(hero).dir).length; i++) await new Promise((ok) => setTimeout(ok, 25));
		const [card] = pendingApprovals(heroChannel(hero).dir);
		assert.ok(card, "a card");
		await runCommand("approval-decide", { approval: card.id, outcome: "allow", pilot: "test-pilot", via: "brij" }, { cwd: h.dir, writer: { rpc: { app: "brij" } }, approvalSigner: app } as never);
		await pending;
		return [card.askerShort, card.askerKind];
	};
	const restore = () => {
		if (userDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
		else process.env.CLAUDE_CONFIG_DIR = userDir;
	};
	return { ...hooked, askedBy, restore };
}

test("a subagent resumed after its stop, its name placed again by katy:agent, keeps its name on its cards and in its brief (#204)", async (t) => {
	const { h, hero, withTranscript, call, askedBy, restore } = await cardHero("ada-voss, milo-hart");
	t.after(restore);
	await runHook(agentStart, h.dir, call("t1", "You are ada-voss."));
	const files = writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	assert.deepEqual(await askedBy("a1"), ["ada-voss", "agent"], "its first run's card names it");
	// It finishes: its stop releases the name.
	await runHook(agentStop, h.dir, withTranscript(sub("SubagentStop", "a1")));
	assert.deepEqual(started(hero), []);
	// Katy places the name again (katy:agent ada-voss --worktree) and resumes a1 with SendMessage.
	await new Promise((done) => setTimeout(done, 20));
	assign(hero, "ada-voss", h.a);
	// No SubagentStart came for the resume (yet): its card still names it.
	assert.deepEqual(await askedBy("a1"), ["ada-voss", "agent"], "the resumed run's card names it, with no SubagentStart");
	// SubagentStart for the resume: the placement is its own, so it is told its name and bound to it again.
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss/);
	assert.deepEqual(started(hero).map((r) => [r.agent, r.agentId]), [["ada-voss", "a1"]]);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a, "still placed");
	assert.deepEqual(await askedBy("a1"), ["ada-voss", "agent"]);
});

test("a resumed subagent whose name another subagent took since its stop gets no name on its cards or in its brief (#204)", async (t) => {
	const { h, hero, withTranscript, call, askedBy, restore } = await cardHero("ada-voss, milo-hart");
	t.after(restore);
	await runHook(agentStart, h.dir, call("t1", "You are ada-voss."));
	const files = writeMeta(h.dir, "a1", { agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	await brief(h.dir, withTranscript(sub("SubagentStart", "a1")));
	await runHook(agentStop, h.dir, withTranscript(sub("SubagentStop", "a1")));
	// A new call holds the name, not yet started: a1's cards don't take it.
	await runHook(agentStart, h.dir, call("t2", "You are ada-voss."));
	assert.deepEqual(await askedBy("a1"), ["a subagent of KATY", "subagent"], "a new call holds it");
	// a2 runs as ada-voss, placed in h.a.
	writeMeta(h.dir, "a2", { agentType: "general-purpose", description: "task t2", toolUseId: "t2", spawnDepth: 1 });
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a2"))))?.additionalContext ?? "", /^You are ada-voss/);
	assign(hero, "ada-voss", h.a);
	assert.deepEqual(await askedBy("a1"), ["a subagent of KATY", "subagent"], "a2 holds it");
	assert.equal((await brief(h.dir, withTranscript(sub("SubagentStart", "a1")))).additionalContext, elsewhereBriefText("ada-voss"), "a running subagent holds it: still elsewhere");
	// a2 stops too: the name is idle, but it was a2's last, so neither a1's card nor its brief takes it.
	await runHook(agentStop, h.dir, withTranscript(sub("SubagentStop", "a2")));
	assert.deepEqual(await askedBy("a1"), ["a subagent of KATY", "subagent"], "a later subagent had it, idle now");
	assert.equal((await brief(h.dir, withTranscript(sub("SubagentStart", "a1")))).additionalContext, elsewhereBriefText("ada-voss"), "the brief agrees with the card");
	// Nor once katy places the name again.
	await new Promise((done) => setTimeout(done, 20));
	assign(hero, "ada-voss", h.b);
	assert.deepEqual(await askedBy("a1"), ["a subagent of KATY", "subagent"], "a later subagent had it");
	assert.equal((await brief(h.dir, withTranscript(sub("SubagentStart", "a1")))).additionalContext, elsewhereBriefText("ada-voss"));
	assert.deepEqual(started(hero), []);
});

/** A katy session with `names` on its roster, its PreToolUse and SubagentStart inputs carrying its transcript's path. */
const parallelHero = async (names: string[]) => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), `katy:\n  subagents: [${names.join(", ")}]\n`);
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const transcript = join(hero, "s1.jsonl");
	const call = (tool: string, name?: string) => JSON.stringify({ session_id: "s1", transcript_path: transcript, hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt: name ? `You are ${name}. Do ${tool}.` : `Do ${tool}.`, subagent_type: "general-purpose" } });
	const start = (agent: string) => brief(hero, JSON.stringify({ session_id: "s1", transcript_path: transcript, hook_event_name: "SubagentStart", agent_id: agent, agent_type: "general-purpose" }));
	const finish = (agent: string) => runHook(agentStop, hero, JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: agent, agent_transcript_path: join(hero, "s1", "subagents", `agent-${agent}.jsonl`) }));
	const launched = (tool: string, agent: string) => `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tool, content: [{ type: "text", text: "Async agent launched successfully." }] }] }, toolUseResult: { isAsync: true, status: "async_launched", agentId: agent, description: `task ${tool}` } })}\n`;
	const own = (agent: string, tool: string) => writeMeta(hero, agent, { agentType: "general-purpose", description: `task ${tool}`, toolUseId: tool, spawnDepth: 1 });
	return { hero, h, transcript, call, start, finish, launched, own, bound: () => started(h).map((r) => [r.agent, r.tool, r.agentId]) };
};

test("hook agent-brief: parallel starts out of call order with nothing to tell them apart are guesses, told so, and set right once Claude Code's meta files say (#179)", async () => {
	// One message, two Agent calls briefed as ada-voss and milo-hart; a2 (call t2) starts before a1 (call t1), no meta file.
	const p = await parallelHero(["ada-voss", "milo-hart", "iris-quill"]);
	await runHook(agentStart, p.hero, p.call("t1", "ada-voss"));
	await runHook(agentStart, p.hero, p.call("t2", "milo-hart"));
	const second = await p.start("a2");
	assert.match(second.additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/, "call order: a guess");
	assert.match(second.additionalContext, /Katy started other subagents with you at once \(milo-hart\), and this hook can't yet tell which is which: if your brief names you as one of them \("You are <name>"\), that name and its task are yours, so run katy:agent under it, not ada-voss/);
	const first = await p.start("a1");
	assert.match(first.additionalContext, /^You are milo-hart, a katy subagent \(task t2\)/);
	assert.match(first.additionalContext, /Katy started other subagents with you at once \(ada-voss\)/, "the last hold left, but a2 took the other by a guess: it could be that one");
	assert.deepEqual(p.bound(), [["ada-voss", "t1", "a2"], ["milo-hart", "t2", "a1"]]);
	// Claude Code writes the meta files: the roster sets each subagent on its own call's hold, name and task.
	p.own("a1", "t1");
	p.own("a2", "t2");
	assert.deepEqual(p.bound(), [["ada-voss", "t1", "a1"], ["milo-hart", "t2", "a2"]]);
	assert.ok(started(p.h).every((r) => !r.guess), "set right by their meta files: guesses no more");
	assert.match((await p.start("a1")).additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/, "started again: its own name");
	// Out of order: a2 finishes first, and its stop releases milo-hart, not ada-voss.
	await p.finish("a2");
	assert.deepEqual(p.bound(), [["ada-voss", "t1", "a1"]]);
	await p.finish("a1");
	assert.deepEqual(p.bound(), []);
	// Each resumed gets its own name back, with its own call and task.
	assert.match((await p.start("a2")).additionalContext, /^You are milo-hart, a katy subagent \(task t2\)/);
	assert.match((await p.start("a1")).additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.deepEqual(p.bound(), [["milo-hart", "t2", "a2"], ["ada-voss", "t1", "a1"]]);
});

test("hook agent-brief: a subagent whose own Agent call is known takes its hold back from a guess, which moves on, and its meta file sets it right in turn (#179)", async () => {
	const p = await parallelHero(["ada-voss", "milo-hart", "iris-quill"]);
	await runHook(agentStart, p.hero, p.call("q-1"));
	await runHook(agentStart, p.hero, p.call("q-2"));
	await runHook(agentStart, p.hero, p.call("q-3"));
	// y3 starts with no launch in the transcript yet: a guess, the oldest hold.
	assert.match((await p.start("y3")).additionalContext, /^You are ada-voss, .*Katy started other subagents with you at once \(milo-hart, iris-quill\)/);
	// Then q-1's launch names y1: y1 takes its own hold back, and y3 moves to the next one it could be, still a guess.
	writeFileSync(p.transcript, p.launched("q-1", "y1"));
	const y1 = await p.start("y1");
	assert.match(y1.additionalContext, /^You are ada-voss, a katy subagent \(task q-1\)/);
	assert.doesNotMatch(y1.additionalContext, /Katy started other subagents/);
	assert.deepEqual(p.bound(), [["ada-voss", "q-1", "y1"], ["milo-hart", "q-2", "y3"], ["iris-quill", "q-3", null]]);
	// y3's meta file says q-3: it moves there, and milo-hart waits for q-2's own subagent.
	p.own("y3", "q-3");
	assert.deepEqual(p.bound(), [["ada-voss", "q-1", "y1"], ["milo-hart", "q-2", null], ["iris-quill", "q-3", "y3"]]);
	assert.match((await p.start("y2")).additionalContext, /^You are milo-hart, a katy subagent \(task q-2\)/);
	assert.deepEqual(p.bound(), [["ada-voss", "q-1", "y1"], ["milo-hart", "q-2", "y2"], ["iris-quill", "q-3", "y3"]]);
	// A subagent its own Agent call is known for (no guess) is never moved by another's meta file.
	p.own("y1", "q-1");
	p.own("y2", "q-1");
	assert.deepEqual(p.bound(), [["ada-voss", "q-1", "y1"], ["milo-hart", "q-2", "y2"], ["iris-quill", "q-3", "y3"]]);
});

test("hook agent-start: a name released just now rests before a new subagent takes it, unless none else is idle or a brief asks for it (#179)", async () => {
	const p = await parallelHero(["ada-voss", "milo-hart", "iris-quill", "nora-pike"]);
	for (const tool of ["t1", "t2", "t3"]) await runHook(agentStart, p.hero, p.call(tool));
	writeFileSync(p.transcript, p.launched("t1", "a1") + p.launched("t2", "a2") + p.launched("t3", "a3"));
	// Started out of call order, each on its own call's hold.
	for (const agent of ["a3", "a1", "a2"]) await p.start(agent);
	assert.deepEqual(p.bound(), [["ada-voss", "t1", "a1"], ["milo-hart", "t2", "a2"], ["iris-quill", "t3", "a3"]]);
	// Finished out of order: milo-hart, then ada-voss.
	await p.finish("a2");
	await new Promise((done) => setTimeout(done, 5));
	await p.finish("a1");
	// The next call takes the name never released, not milo-hart, whose report may still be arriving.
	await runHook(agentStart, p.hero, p.call("t4"));
	assert.equal(started(p.h).find((r) => r.tool === "t4")?.agent, "nora-pike");
	// None idle but resting ones: the one released longest ago.
	await runHook(agentStart, p.hero, p.call("t5"));
	assert.equal(started(p.h).find((r) => r.tool === "t5")?.agent, "milo-hart");
	// A brief that asks for a resting name gets it.
	await runHook(agentStart, p.hero, p.call("t6", "ada-voss"));
	assert.equal(started(p.h).find((r) => r.tool === "t6")?.agent, "ada-voss");
});

test("restedFirst: names not released within the cool-down first, in roster order, then resting ones, longest released first", () => {
	const now = Date.parse("2026-12-18T12:00:00Z");
	const at = (ms: number) => new Date(now - ms).toISOString();
	const names = ["ada-voss", "milo-hart", "iris-quill", "nora-pike"];
	assert.deepEqual(restedFirst(names, [], now), names);
	const past = [{ agent: "ada-voss", at: at(10_000) }, { agent: "milo-hart", at: at(60_000) }, { agent: "iris-quill", at: at(REUSE_COOLDOWN + 1) }];
	assert.deepEqual(restedFirst(names, past, now), ["iris-quill", "nora-pike", "milo-hart", "ada-voss"]);
	// Released twice: its last release counts.
	assert.deepEqual(restedFirst(names, [...past, { agent: "iris-quill", at: at(1_000) }], now), ["nora-pike", "milo-hart", "ada-voss", "iris-quill"]);
});

test("reconciled: guessed bindings move to their own call's hold; a confirmed one never moves; nothing to fix leaves the list as it is", () => {
	const hold = (agent: string, tool: string, agentId: string | null, guess = false): StartedRecord => ({ agent, session: "s1", tool, agentId, description: `task ${tool}`, type: "general-purpose", since: "2026-12-18T12:00:00.000Z", transcript: agentId ? `/x/agent-${agentId}.jsonl` : null, ...(guess ? { guess: true as const } : {}) });
	const metas = (map: Record<string, string>) => (r: StartedRecord) => (r.agentId && map[r.agentId] ? { toolUseId: map[r.agentId]!, description: null, agentType: null, spawnDepth: 1, finished: false } : null);
	const pairs = (list: StartedRecord[]) => list.map((r) => [r.agent, r.agentId, Boolean(r.guess)]);
	// Swapped: each moves to its own.
	assert.deepEqual(pairs(reconciled([hold("ada-voss", "t1", "a2", true), hold("milo-hart", "t2", "a1", true)], metas({ a1: "t1", a2: "t2" }))), [["ada-voss", "a1", false], ["milo-hart", "a2", false]]);
	// Only one meta file yet: the other guess takes the hold left behind, still a guess.
	assert.deepEqual(pairs(reconciled([hold("ada-voss", "t1", "a2", true), hold("milo-hart", "t2", "a1", true)], metas({ a1: "t1" }))), [["ada-voss", "a1", false], ["milo-hart", "a2", true]]);
	// A three-way chain, and a hold left waiting.
	assert.deepEqual(pairs(reconciled([hold("ada-voss", "t1", "a3", true), hold("milo-hart", "t2", null), hold("iris-quill", "t3", "a1", true)], metas({ a3: "t3", a1: "t1" }))), [["ada-voss", "a1", false], ["milo-hart", null, false], ["iris-quill", "a3", false]]);
	// A guess its meta file confirms is one no more, and another guess claiming its hold doesn't move it.
	assert.deepEqual(pairs(reconciled([hold("ada-voss", "t1", "a1", true), hold("milo-hart", "t2", "a2", true)], metas({ a1: "t1", a2: "t1" }))), [["ada-voss", "a1", false], ["milo-hart", "a2", true]]);
	// A confirmed occupant stays; a meta file naming no hold changes nothing.
	const fine = [hold("ada-voss", "t1", "a1"), hold("milo-hart", "t2", "a2", true)];
	assert.equal(reconciled(fine, metas({ a2: "t1" })), fine);
	assert.equal(reconciled(fine, metas({ a2: "t9" })), fine);
	assert.equal(reconciled(fine, metas({})), fine);
});