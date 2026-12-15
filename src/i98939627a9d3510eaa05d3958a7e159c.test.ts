import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero, heroChannel } from "../lib/katy/hero.ts";
import type { KatyChannel } from "../lib/katy/channel.ts";
import { agentBrief as briefHook, agentHookInput, agentStop as stopHook, placeFromBrief, worktreeIn } from "../lib/katy/hooks.ts";
import { assign, assignments, rosterView, started, startedFile, unhold } from "../lib/katy/roster.ts";
import { makeHero, rosterHero, runHook } from "../lib/katy/test-hero.ts";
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
	writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	await runHook(agentStart, hero, pre("t1"));
	await runHook(agentStart, hero, pre("t2", "Explore"));

	assert.equal(await brief(hero, sub("SubagentStart", "a1", "general-purpose", "s2")), null, "another session: nothing");
	// The one unbound hold of the subagent's type, told to the subagent before its first prompt.
	const first = await brief(hero, sub("SubagentStart", "a1"));
	assert.equal(first.hookEventName, "SubagentStart");
	assert.match(first.additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.match(first.additionalContext, /KATY_SESSION=s1 npx -y nosedive@dev katy:agent ada-voss --worktree/);
	await runHook(agentStart, hero, pre("t3"));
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
	// Each started in either order, its meta file naming its own call (#179).
	writeMeta(hero, "a2", { agentType: "general-purpose", description: "task bg-2", toolUseId: "bg-2", spawnDepth: 1 });
	writeMeta(hero, "a3", { agentType: "general-purpose", description: "task bg-3", toolUseId: "bg-3", spawnDepth: 1 });
	const a3 = (await brief(hero, withTranscript(sub("SubagentStart", "a3")))).additionalContext;
	const a2 = (await brief(hero, withTranscript(sub("SubagentStart", "a2")))).additionalContext;
	assert.match(a2, /^You are milo-hart/);
	assert.match(a3, /^You are iris-quill/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool, r.agentId]), [["ada-voss", "bg-1", "a1"], ["milo-hart", "bg-2", "a2"], ["iris-quill", "bg-3", "a3"]]);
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
	await runHook(agentStart, hero, withTranscript(pre("t3")));
	writeMeta(hero, "a3", { agentType: "claude", description: "task t3", toolUseId: "t3", spawnDepth: 1 });
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "a3", "claude"))))?.additionalContext ?? "", /^You are ada-voss, a katy subagent \(task t3\)/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.agentId]), [["iris-quill", "a2"], ["ada-voss", "a3"]]);

	// A subagent's own subagent (spawnDepth 2) takes nothing.
	writeMeta(hero, "inner", { agentType: "general-purpose", description: "inner", toolUseId: "n1", spawnDepth: 2 });
	assert.equal(await brief(hero, withTranscript(sub("SubagentStart", "inner"))), null);
	// The last idle name, then the roster is full: nothing to take, and the roster says so.
	assert.equal(rosterView(h).full, false);
	writeMeta(hero, "a4", { agentType: "general-purpose", description: "four", toolUseId: "t4", spawnDepth: 1 });
	assert.match((await brief(hero, withTranscript(sub("SubagentStart", "a4"))))?.additionalContext ?? "", /^You are milo-hart/);
	writeMeta(hero, "a5", { agentType: "general-purpose", description: "five", toolUseId: "t5", spawnDepth: 1 });
	assert.equal(await brief(hero, withTranscript(sub("SubagentStart", "a5"))), null);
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
	assert.equal(await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))), null);
	assert.ok(!started(hero).some((r) => r.agent === "ada-voss"), "not bound to the resume");
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.b, "still placed");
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

/** agent-brief run in this process for katy's session s1. */
const briefNow = (hero: ReturnType<typeof findHero>, input: string) => briefHook(hero, { claim: async () => ({ session: "s1" }) } as unknown as KatyChannel, agentHookInput(input));
const bindings = (hero: ReturnType<typeof findHero>) => started(hero).map((r) => [r.agent, r.tool, r.agentId, r.description]);
/** Claude Code's meta file for subagent `agent` naming its call `tool` (written after SubagentStart's hooks), and its transcript. */
const metaFor = (dir: string, agent: string, tool: string) => {
	const files = writeMeta(dir, agent, { agentType: "general-purpose", description: `task ${tool}`, toolUseId: tool, spawnDepth: 1 });
	writeFileSync(files.transcript, "{}\n");
	return files;
};
const stopInput = (dir: string, agent: string) => JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: agent, agent_transcript_path: join(dir, "s1", "subagents", `agent-${agent}.jsonl`) });

test("hook agent-brief: parallel launches whose SubagentStarts come in reverse order guess no name; a later pass binds each to its own call, and a resume gets it back (#179)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart, iris-quill");
	await runHook(agentStart, h.dir, call("t1", "Do it."));
	await runHook(agentStart, h.dir, call("t2", "Do it."));
	// a2 (call t2) starts first, then a1 (call t1); Claude Code writes neither meta file until their hooks are done.
	const a2 = await briefNow(hero, withTranscript(sub("SubagentStart", "a2")));
	assert.equal(a2.agent, null);
	assert.equal(a2.why, "ambiguous");
	assert.match(JSON.parse(a2.printed!).hookSpecificOutput.additionalContext, /no roster name for now/);
	assert.doesNotMatch(a2.printed!, /ada-voss|milo-hart/);
	assert.equal((await briefNow(hero, withTranscript(sub("SubagentStart", "a1")))).why, "ambiguous");
	assert.deepEqual(bindings(hero), [["ada-voss", "t1", null, "task t1"], ["milo-hart", "t2", null, "task t2"]], "both holds wait for their own subagent");
	// The meta files appear; the next pass (here a third launch's agent-start) binds each subagent to its own call.
	metaFor(h.dir, "a1", "t1");
	metaFor(h.dir, "a2", "t2");
	await runHook(agentStart, h.dir, call("t3", "Do it."));
	assert.deepEqual(bindings(hero).slice(0, 2), [["ada-voss", "t1", "a1", "task t1"], ["milo-hart", "t2", "a2", "task t2"]]);
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss, a katy subagent \(task t1\)/, "a replayed start is told its own name");
	// Stopped, then resumed (SendMessage): its own name, description and call back.
	await runHook(agentStop, h.dir, stopInput(h.dir, "a1"));
	assert.ok(!started(hero).some((r) => r.agentId === "a1"));
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.deepEqual(started(hero).find((r) => r.agentId === "a1")?.tool, "t1");
});

test("hook agent-brief: an earlier parallel subagent whose meta file is written by the next SubagentStart is bound first, so the next takes the one hold left at once (#179)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", "Do it."));
	await runHook(agentStart, h.dir, call("t2", "Do it."));
	assert.equal((await briefNow(hero, withTranscript(sub("SubagentStart", "a2")))).why, "ambiguous");
	// Claude Code writes a2's meta file once a2's hooks are done, before a1's SubagentStart.
	metaFor(h.dir, "a2", "t2");
	const a1 = await briefNow(hero, withTranscript(sub("SubagentStart", "a1")));
	assert.match(JSON.parse(a1.printed!).hookSpecificOutput.additionalContext, /^You are ada-voss, a katy subagent \(task t1\)/);
	assert.deepEqual(bindings(hero), [["ada-voss", "t1", "a1", "task t1"], ["milo-hart", "t2", "a2", "task t2"]]);
});

test("unbound holds outlive their 10 minutes while a waiting subagent of their type runs, and katy:agent's pass binds them (#179)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", "Do it."));
	await runHook(agentStart, h.dir, call("t2", "Do it."));
	await briefNow(hero, withTranscript(sub("SubagentStart", "a2")));
	await briefNow(hero, withTranscript(sub("SubagentStart", "a1")));
	// Both run (their transcripts written now), their meta files not read yet, and no hook ran for 11 minutes.
	const dir = join(h.dir, "s1", "subagents");
	mkdirSync(dir, { recursive: true });
	for (const a of ["a1", "a2"]) writeFileSync(join(dir, `agent-${a}.jsonl`), "{}\n");
	const aged = new Date(Date.now() - 11 * 60_000).toISOString();
	const file = JSON.parse(readFileSync(startedFile(hero), "utf8"));
	writeFileSync(startedFile(hero), JSON.stringify({ ...file, started: file.started.map((r: object) => ({ ...r, since: aged })), waiting: file.waiting.map((w: object) => ({ ...w, since: aged })) }));
	assert.deepEqual(bindings(hero), [["ada-voss", "t1", null, "task t1"], ["milo-hart", "t2", null, "task t2"]], "kept for their waiting subagents");
	metaFor(h.dir, "a1", "t1");
	metaFor(h.dir, "a2", "t2");
	// a1 registers its worktree: katy:agent's pass binds both before anything ages out.
	await runCommand("agent", { name: "ada-voss", worktree: h.a }, { cwd: h.dir });
	assert.deepEqual(bindings(hero), [["ada-voss", "t1", "a1", "task t1"], ["milo-hart", "t2", "a2", "task t2"]]);
	assert.deepEqual(JSON.parse(readFileSync(startedFile(hero), "utf8")).waiting, []);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a);
});

test("a subagent bound to another call's hold keeps its told name and worktree, and takes its own call's task; its stop frees only its own worktree, its resume its own call (#179)", async () => {
	const { h, hero, withTranscript } = await hookHero("ada-voss, milo-hart");
	const files = { a1: metaFor(h.dir, "a1", "t1"), a2: metaFor(h.dir, "a2", "t2") };
	// Bound oldest-first by an older katy, before either meta file was written: a2 was told t1's name, a1 t2's, and each
	// placed its told name in its worktree.
	const since = new Date().toISOString();
	const hold = (agent: string, tool: string, agentId: "a1" | "a2") => ({ agent, session: "s1", tool, agentId, description: `task ${tool}`, type: "general-purpose", since, transcript: files[agentId].transcript });
	writeFileSync(startedFile(hero), JSON.stringify({ started: [hold("ada-voss", "t1", "a2"), hold("milo-hart", "t2", "a1")], past: [], nested: [] }));
	assign(hero, "ada-voss", h.a);
	assign(hero, "milo-hart", h.b);
	assert.deepEqual(bindings(hero), [["ada-voss", "t2", "a2", "task t2"], ["milo-hart", "t1", "a1", "task t1"]], "each name now on its subagent's own call");
	// a1 stops: it releases milo-hart and its worktree only; ada-voss keeps a2 and its worktree.
	const stop = await stopHook(hero, {} as KatyChannel, agentHookInput(stopInput(h.dir, "a1")));
	assert.equal(stop.agent, "milo-hart");
	assert.equal(stop.released, h.b);
	assert.deepEqual(bindings(hero), [["ada-voss", "t2", "a2", "task t2"]]);
	assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-voss")?.worktree?.path, h.a);
	// Resumed: the name it was told, with its own call and task.
	assert.match((await brief(h.dir, withTranscript(sub("SubagentStart", "a1"))))?.additionalContext ?? "", /^You are milo-hart, a katy subagent \(task t1\)/);
	assert.deepEqual(bindings(hero), [["ada-voss", "t2", "a2", "task t2"], ["milo-hart", "t1", "a1", "task t1"]]);
});

test("a subagent bound late by a pass gets the worktree its brief gave its call (#179)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart, iris-quill");
	await runHook(agentStart, h.dir, call("t1", `Your worktree: ${h.a}`));
	await runHook(agentStart, h.dir, call("t2", `Your worktree: ${h.b}`));
	await briefNow(hero, withTranscript(sub("SubagentStart", "a2")));
	await briefNow(hero, withTranscript(sub("SubagentStart", "a1")));
	assert.deepEqual(assignments(hero).filter((a) => a.agent), [], "unnamed: placed nowhere yet");
	metaFor(h.dir, "a1", "t1");
	metaFor(h.dir, "a2", "t2");
	await runHook(agentStart, h.dir, call("t3", "Do it."));
	const view = rosterView(hero).roster;
	assert.equal(view.find((r) => r.name === "ada-voss")?.worktree?.path, h.a);
	assert.equal(view.find((r) => r.name === "milo-hart")?.worktree?.path, h.b);
});

test("a waiting subagent whose meta file names a call another subagent holds keeps waiting, the clash marked (#179)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart, iris-quill");
	await runHook(agentStart, h.dir, call("t1", "Do it."));
	await runHook(agentStart, h.dir, call("t2", "Do it."));
	await briefNow(hero, withTranscript(sub("SubagentStart", "a1")));
	await briefNow(hero, withTranscript(sub("SubagentStart", "a9")));
	metaFor(h.dir, "a1", "t1");
	metaFor(h.dir, "a9", "t1");
	await runHook(agentStart, h.dir, call("t3", "Do it."));
	assert.deepEqual(bindings(hero).slice(0, 2), [["ada-voss", "t1", "a1", "task t1"], ["milo-hart", "t2", null, "task t2"]], "t2's hold is no one's guess");
	assert.deepEqual(JSON.parse(readFileSync(startedFile(hero), "utf8")).waiting.map((w: { agentId: string; conflict?: string }) => [w.agentId, w.conflict]), [["a9", "t1"]]);
});

test("hook agent-brief: a single launch is bound at once, before any meta file (#179)", async () => {
	const { h, hero, withTranscript, call } = await hookHero("ada-voss, milo-hart");
	await runHook(agentStart, h.dir, call("t1", "Do it."));
	const a1 = await briefNow(hero, withTranscript(sub("SubagentStart", "a1")));
	assert.equal(a1.agent, "ada-voss");
	assert.deepEqual(bindings(hero), [["ada-voss", "t1", "a1", "task t1"]]);
});
