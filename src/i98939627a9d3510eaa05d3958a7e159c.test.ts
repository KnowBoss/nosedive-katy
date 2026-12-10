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
	assert.equal(await brief(hero, sub("SubagentStart", "nested")), null, "no hold left (a subagent's own subagent): nothing");

	// Resumed after its stop released the name: the same name back while it is idle.
	await runHook(agentStop, hero, sub("SubagentStop", "a1"));
	assert.ok(!started(h).some((r) => r.agent === "ada-voss"));
	assert.match((await brief(hero, sub("SubagentStart", "a1"))).additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.equal(started(h).find((r) => r.agent === "ada-voss")?.agentId, "a1");
});

test("hook agent-brief: a subagent's own subagent, an internal agent and a resume never take katy's new hold", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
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
	assert.equal(await brief(hero, sub("SubagentStart", "inner")), null);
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
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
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
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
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

// Katy's report, 2026-12-10: a new spawn was given "remy-calder" while the resumed remy-calder still worked. A background
// subagent resumed by SendMessage writes its transcript after its stop released its name, and may get no SubagentStart.
test("hook agent-start: a released subagent running again keeps its name; a new spawn takes another, or none", async () => {
	const { mkdirSync, utimesSync } = await import("node:fs");
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const session = join(hero, "s1.jsonl");
	writeFileSync(session, "");
	const subagent = join(hero, "s1", "subagents", "agent-a1.jsonl");
	mkdirSync(join(hero, "s1", "subagents"), { recursive: true });
	writeFileSync(subagent, "{}\n");
	const withT = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: session });
	await runHook(agentStart, hero, withT(pre("t1")));
	await brief(hero, withT(sub("SubagentStart", "a1")));
	await runHook(agentStop, hero, withT(sub("SubagentStop", "a1")));
	assert.equal(started(h).length, 0, "released");
	// Written just as it stopped: still released, so ada-voss is free for the next spawn.
	const t2 = await runHook(agentStart, hero, withT(pre("t2")));
	assert.match(t2.join(""), /this subagent is ada-voss/);
	await runHook(agentStop, hero, withT(JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: "a2", agent_type: "general-purpose", agent_transcript_path: join(hero, "none.jsonl") })));
	// That hold isn't bound (no SubagentStart came); drop it as a refused call would be, leaving a1's past.
	const file = join(h.local, "katy", "started.json");
	const value = JSON.parse((await import("node:fs")).readFileSync(file, "utf8"));
	value.started = [];
	const past = value.past.find((p: { agentId: string }) => p.agentId === "a1");
	past.at = new Date(Date.now() - 60_000).toISOString();
	writeFileSync(file, JSON.stringify(value));
	// a1 resumed by katy's SendMessage: its transcript written after its release, with no SubagentStart.
	utimesSync(subagent, new Date(), new Date());
	const t3 = await runHook(agentStart, hero, withT(pre("t3")));
	assert.match(t3.join(""), /this subagent is milo-hart/, "ada-voss is running again: the new spawn takes another name");
	assert.deepEqual(started(h).map((r) => [r.agent, r.agentId]).sort(), [["ada-voss", "a1"], ["milo-hart", null]], "ada-voss held again, bound to a1");
	// Full: a clear refusal naming ada-voss's task, never a duplicate.
	const full = JSON.parse((await runHook(agentStart, hero, withT(pre("t4")))).join("\n")).hookSpecificOutput;
	assert.equal(full.permissionDecision, "deny");
	assert.match(full.permissionDecisionReason, /^katy: roster full: .*ada-voss \(task t1\)/);
	assert.equal(new Set(started(h).map((r) => r.agent)).size, started(h).length, "no name twice");
	// Its stop releases it again.
	await runHook(agentStop, hero, withT(sub("SubagentStop", "a1")));
	assert.deepEqual(started(h).map((r) => r.agent), ["milo-hart"]);
});

// The check on #64: B1 (a subagent that ran `katy:agent <name> --done` and kept writing was taken for resumed for an hour)
// and N5 (a placed worktree's name; a name released by several subagents).
test("hook agent-stop after --done marks the release, so later writes aren't a resume; revival skips placed names and takes the live one", async () => {
	const { mkdirSync, readFileSync, utimesSync } = await import("node:fs");
	const hero = makeHero();
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const session = join(hero, "s1.jsonl");
	writeFileSync(session, "");
	mkdirSync(join(hero, "s1", "subagents"), { recursive: true });
	const transcriptOf = (id: string) => join(hero, "s1", "subagents", `agent-${id}.jsonl`);
	const withT = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: session });
	const file = join(h.local, "katy", "started.json");
	const edit = (fn: (v: any) => void) => { const v = JSON.parse(readFileSync(file, "utf8")); fn(v); writeFileSync(file, JSON.stringify(v)); };
	const ago = (ms: number) => new Date(Date.now() - ms);

	// B1: a1 runs as ada-voss, says --done a minute ago, keeps writing, then stops.
	writeFileSync(transcriptOf("a1"), "{}\n");
	await runHook(agentStart, hero, withT(pre("t1")));
	await brief(hero, withT(sub("SubagentStart", "a1")));
	await runCommand("agent", { name: "ada-voss", done: true }, { cwd: hero, writer: { session: "s1" } } as any);
	assert.equal(started(h).length, 0, "--done released it");
	edit((v) => { v.past[0].at = ago(60_000).toISOString(); });
	utimesSync(transcriptOf("a1"), new Date(), new Date());
	await runHook(agentStop, hero, withT(sub("SubagentStop", "a1")));
	assert.ok(Date.parse(JSON.parse(readFileSync(file, "utf8")).past[0].at) > Date.now() - 5_000, "its stop moved the release to now");
	assert.match((await runHook(agentStart, hero, withT(pre("t2")))).join(""), /this subagent is ada-voss/, "not revived: its name is free");
	edit((v) => { v.started = []; });

	// N5: two released subagents of ada-voss; the one written last is the one running.
	writeFileSync(transcriptOf("a2"), "{}\n");
	writeFileSync(transcriptOf("a3"), "{}\n");
	edit((v) => { v.past = [{ agentId: "a2", agent: "ada-voss", description: "old", type: "general-purpose", at: ago(600_000).toISOString() }, { agentId: "a3", agent: "ada-voss", description: "new", type: "general-purpose", at: ago(600_000).toISOString() }]; });
	utimesSync(transcriptOf("a2"), new Date(), new Date());
	utimesSync(transcriptOf("a3"), ago(120_000), ago(120_000));
	assert.match((await runHook(agentStart, hero, withT(pre("t3")))).join(""), /this subagent is milo-hart/);
	assert.deepEqual(started(h).filter((r) => r.agent === "ada-voss").map((r) => [r.agentId, r.description]), [["a2", "old"]], "the live one, once");
	edit((v) => { v.started = []; });

	// N5: a name placed on a worktree is that worktree's, never revived for a released subagent.
	const wt = join(hero, "wt");
	const { spawnSync } = await import("node:child_process");
	spawnSync("git", ["-C", hero, "config", "extensions.worktreeConfig", "true"]);
	spawnSync("git", ["-C", hero, "worktree", "add", "-q", "-b", "wt", wt]);
	await runCommand("agent", { name: "ada-voss", worktree: wt }, { cwd: hero, writer: { session: "s1" } } as any);
	utimesSync(transcriptOf("a2"), new Date(), new Date());
	await runHook(agentStart, hero, withT(pre("t4")));
	assert.ok(!started(h).some((r) => r.agent === "ada-voss"), "placed: not revived");
});
