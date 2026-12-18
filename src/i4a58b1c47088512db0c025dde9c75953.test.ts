import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import type { KatyChannel } from "../lib/katy/channel.ts";
import { agentHookInput, agentStop as stopHook } from "../lib/katy/hooks.ts";
import { assignments, nameOfAgent, rosterView, started, startedFile } from "../lib/katy/roster.ts";
import { rosterHero, runHook } from "../lib/katy/test-hero.ts";
import { i7f627194e8615bbabdf9ee13e5a3ae00 as agentStart } from "./i7f627194e8615bbabdf9ee13e5a3ae00.ts";
import { i98939627a9d3510eaa05d3958a7e159c as agentBrief } from "./i98939627a9d3510eaa05d3958a7e159c.ts";
import { i4a58b1c47088512db0c025dde9c75953 as agentStop } from "./i4a58b1c47088512db0c025dde9c75953.ts";

const pre = (tool: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt: "Do it.", subagent_type: "general-purpose" } });
const sub = (event: string, agent: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: "s1", hook_event_name: event, agent_id: agent, agent_type: "general-purpose", ...extra });
const line = (entry: unknown) => `${JSON.stringify(entry)}\n`;
/** A subagent transcript's own tool call (`id`) and its result (`said`, and Claude Code's `toolUseResult`). */
const launched = (id: string, said: string, result?: Record<string, unknown>) => line({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command: "x", run_in_background: true } }] } }) + line({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: said }] }, ...(result ? { toolUseResult: result } : {}) });

test("hook agent-stop", async () => {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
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

test("hook agent-stop with background work of its own still running: waiting, not idle, until that work ends (#200)", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(h.dir, "s1.jsonl") });
		const dir = join(h.dir, "s1", "subagents");
		mkdirSync(dir, { recursive: true });
		const transcript = join(dir, "agent-a1.jsonl");
		const meta = join(dir, "agent-a1.meta.json");
		writeFileSync(meta, JSON.stringify({ agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 }));
		await runHook(agentStart, h.dir, withTranscript(pre("t1")));
		await runHook(agentBrief, h.dir, withTranscript(sub("SubagentStart", "a1")));
		await runCommand("agent", { name: "ada-voss", worktree: h.a }, { cwd: h.dir });
		// Its own Bash call's launch result names its background job. Another agent's job is in Claude Code's list too, and a
		// handoff quoting that job's launch line only mentions it.
		writeFileSync(transcript, launched("toolu_1", "Command running in background with ID: bvm7k2q9x.") + line({ type: "user", message: { role: "user", content: "From a teammate: Command running in background with ID: bkaty0wait." } }) + line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_elsewhere", content: "Command running in background with ID: bkaty0wait." }] } }));
		const tasks = [
			{ id: "bvm7k2q9x", type: "local_bash", status: "running", description: "VM booting" },
			{ id: "bkaty0wait", type: "local_bash", status: "running", description: "katy's own wait" },
		];
		const stop = (extra: Record<string, unknown>) => sub("SubagentStop", "a1", { agent_transcript_path: transcript, ...extra });
		const entry = () => rosterView(hero).roster.find((r) => r.name === "ada-voss")!;
		const old = new Date(Date.now() - 60_000);
		utimesSync(transcript, old, old);

		// Only another agent's job running: done, released as ever.
		const other = await stopHook(hero, {} as KatyChannel, agentHookInput(stop({ background_tasks: [tasks[1]] })));
		assert.equal(other.waiting, undefined);
		assert.deepEqual([entry().busy, entry().worktree], [false, null]);
		// Started again, placed again, then it stops with its own job running: waiting, its hold and worktree kept.
		await runHook(agentBrief, h.dir, withTranscript(sub("SubagentStart", "a1")));
		await runCommand("agent", { name: "ada-voss", worktree: h.a }, { cwd: h.dir });
		utimesSync(transcript, old, old);
		assert.deepEqual(await runHook(agentStop, h.dir, stop({ background_tasks: tasks })), [], "prints nothing");
		assert.equal(entry().busy, true);
		assert.equal(entry().waiting?.what, "VM booting");
		assert.equal(entry().worktree?.path, h.a);
		// Claude Code marks it finished meanwhile: still waiting, never idle, never offered to find work.
		writeFileSync(meta, JSON.stringify({ agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1, finished: true }));
		utimesSync(transcript, old, old);
		assert.deepEqual(started(hero).map((r) => r.agent), ["ada-voss"]);
		assert.equal(entry().waiting?.what, "VM booting");
		assert.equal(rosterView(hero).full, false);
		await assert.rejects(runCommand("find-work", { agent: "ada-voss", category: "tidy", pilot: "test-pilot" }, { cwd: h.dir }), (error: { code?: string; message?: string }) => error.code === "busy" && /waiting on VM booting/.test(error.message ?? ""));
		// Its job ends: Claude Code resumes it, and its transcript writes end the wait. Busy, not waiting.
		const resumed = new Date(Date.now() + 60_000);
		utimesSync(transcript, resumed, resumed);
		assert.deepEqual([entry().busy, entry().waiting], [true, null]);
		// It stops with nothing of its own running: released.
		await runHook(agentStop, h.dir, stop({ background_tasks: [] }));
		assert.deepEqual([entry().busy, entry().waiting, entry().worktree], [false, null, null]);
	} finally {
		h.done();
	}
});

test("hook agent-stop: a wait the subagent named keeps its words; past the waiting timeout it turns idle, noted stale, and a resume gets its name back (#200)", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
		writeFileSync(join(h.dir, ".nosedive", "local", "KATY.md"), "- **Waiting timeout**: 1m\n");
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(h.dir, "s1.jsonl") });
		const dir = join(h.dir, "s1", "subagents");
		mkdirSync(dir, { recursive: true });
		const transcript = join(dir, "agent-a1.jsonl");
		await runHook(agentStart, h.dir, withTranscript(pre("t1")));
		await runHook(agentBrief, h.dir, withTranscript(sub("SubagentStart", "a1")));
		await runCommand("agent", { name: "ada-voss", worktree: h.a }, { cwd: h.dir });
		// It says what it waits on, then keeps writing its turn: still waiting (its own writes before its stop don't count).
		const said = await runCommand("agent", { name: "ada-voss", waiting: "CI on 1c4dcf6" }, { cwd: h.dir });
		writeFileSync(transcript, launched("toolu_2", "Async agent launched successfully.", { agentId: "w4tchc1" }));
		const ahead = new Date(Date.now() + 60_000);
		utimesSync(transcript, ahead, ahead);
		const entry = () => rosterView(hero).roster.find((r) => r.name === "ada-voss")!;
		assert.equal(entry().waiting?.what, "CI on 1c4dcf6");
		const old = new Date(Date.now() - 30_000);
		utimesSync(transcript, old, old);
		const stopped = await stopHook(hero, {} as KatyChannel, agentHookInput(sub("SubagentStop", "a1", { agent_transcript_path: transcript, background_tasks: [{ id: "w4tchc1", type: "local_agent", status: "running", description: "watch CI" }] })));
		assert.deepEqual(stopped.waiting, (said as { waiting: unknown }).waiting, "its own words and time");
		// The timeout passes with no resume: idle, its worktree released, the stale wait noted.
		const file = startedFile(hero);
		const value = JSON.parse(readFileSync(file, "utf8"));
		value.waits[0].since = new Date(Date.now() - 2 * 60_000).toISOString();
		writeFileSync(file, JSON.stringify(value));
		const view = entry();
		assert.deepEqual([view.busy, view.waiting, view.worktree], [false, null, null]);
		assert.equal(view.staleWait?.what, "CI on 1c4dcf6");
		assert.deepEqual(started(hero), []);
		// It resumes after all: its name back, while idle.
		await runHook(agentBrief, h.dir, withTranscript(sub("SubagentStart", "a1")));
		assert.deepEqual(started(hero).map((r) => [r.agent, r.agentId]), [["ada-voss", "a1"]]);
		assert.equal(entry().staleWait, null, "busy again: no stale note");
	} finally {
		h.done();
	}
});

test("hook agent-stop after Claude Code marked the meta file finished, with work of its own running: the wait is decided before any prune, so its name and worktree stay (#200)", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(h.dir, "s1.jsonl") });
		const dir = join(h.dir, "s1", "subagents");
		mkdirSync(dir, { recursive: true });
		const transcript = join(dir, "agent-a1.jsonl");
		const meta = join(dir, "agent-a1.meta.json");
		writeFileSync(meta, JSON.stringify({ agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1 }));
		await runHook(agentStart, h.dir, withTranscript(pre("t1")));
		await runHook(agentBrief, h.dir, withTranscript(sub("SubagentStart", "a1")));
		await runCommand("agent", { name: "ada-voss", worktree: h.a }, { cwd: h.dir });
		writeFileSync(transcript, launched("toolu_1", "Command was moved to the background (ID: bci9w4tch). It is running now."));
		const old = new Date(Date.now() - 60_000);
		utimesSync(transcript, old, old);
		// Marked finished after its last write, before its stop hook ran.
		writeFileSync(meta, JSON.stringify({ agentType: "general-purpose", description: "task t1", toolUseId: "t1", spawnDepth: 1, finished: true }));
		const out = await stopHook(hero, {} as KatyChannel, agentHookInput(sub("SubagentStop", "a1", { agent_transcript_path: transcript, background_tasks: [{ id: "bci9w4tch", type: "local_bash", status: "running", description: "watch CI\u0007 on 1c4dcf6", command: "curl -H 'Authorization: Bearer x' https://example.invalid" }] })));
		assert.equal(out.waiting?.what, "watch CI on 1c4dcf6", "its description, control characters dropped, never its command");
		const entry = rosterView(hero).roster.find((r) => r.name === "ada-voss")!;
		assert.deepEqual([entry.busy, entry.waiting?.what, entry.worktree?.path], [true, "watch CI on 1c4dcf6", h.a]);
		assert.ok(!readFileSync(startedFile(hero), "utf8").includes("Bearer"));
	} finally {
		h.done();
	}
});

test("hook agent-stop: a waiting agent and a resumed one side by side: the waiter keeps its hold, the resumed subagent gets its own name back (#200, #204)", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: h.dir });
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		const withTranscript = (input: string) => JSON.stringify({ ...JSON.parse(input), transcript_path: join(h.dir, "s1.jsonl") });
		const dir = join(h.dir, "s1", "subagents");
		mkdirSync(dir, { recursive: true });
		const t1 = join(dir, "agent-a1.jsonl");
		const t2 = join(dir, "agent-a2.jsonl");
		await runHook(agentStart, h.dir, withTranscript(pre("t1")));
		await runHook(agentBrief, h.dir, withTranscript(sub("SubagentStart", "a1")));
		await runHook(agentStart, h.dir, withTranscript(pre("t2")));
		await runHook(agentBrief, h.dir, withTranscript(sub("SubagentStart", "a2")));
		writeFileSync(t1, launched("toolu_1", "Command running in background with ID: bvm7k2q9x."));
		writeFileSync(t2, "{}\n");
		const old = new Date(Date.now() - 60_000);
		utimesSync(t1, old, old);
		utimesSync(t2, old, old);
		// a1 waits on its VM; a2 is done and released.
		const waited = await stopHook(hero, {} as KatyChannel, agentHookInput(sub("SubagentStop", "a1", { agent_transcript_path: t1, background_tasks: [{ id: "bvm7k2q9x", type: "local_bash", status: "running", description: "VM booting" }] })));
		assert.equal(waited.agent, "ada-voss");
		await stopHook(hero, {} as KatyChannel, agentHookInput(sub("SubagentStop", "a2", { agent_transcript_path: t2, background_tasks: [] })));
		assert.equal(nameOfAgent(hero, "a2"), "milo-hart", "the released subagent's name is still its own");
		assert.equal(nameOfAgent(hero, "a1"), "ada-voss");
		// a2 resumes: its own name back, and the waiter is untouched.
		await runHook(agentBrief, h.dir, withTranscript(sub("SubagentStart", "a2")));
		assert.deepEqual(started(hero).map((r) => [r.agent, r.agentId]).sort(), [["ada-voss", "a1"], ["milo-hart", "a2"]]);
		const roster = rosterView(hero).roster;
		assert.equal(roster.find((r) => r.name === "ada-voss")?.waiting?.what, "VM booting");
		assert.equal(roster.find((r) => r.name === "milo-hart")?.waiting, null);
		assert.equal(roster.find((r) => r.name === "milo-hart")?.busy, true);
	} finally {
		h.done();
	}
});
