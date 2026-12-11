import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import { BRIEF_MAX, briefLine } from "../lib/katy/hooks.ts";
import { started } from "../lib/katy/roster.ts";
import { appToken, makeHero, runHook, runImpl } from "../lib/katy/test-hero.ts";
import { i5e8c1e5ef15d5967b93bf8a7d7368840 as setPresence } from "./i5e8c1e5ef15d5967b93bf8a7d7368840.ts";
import { i7f627194e8615bbabdf9ee13e5a3ae00 as agentStart } from "./i7f627194e8615bbabdf9ee13e5a3ae00.ts";

const roster = (hero: string, text: string) => writeFileSync(join(hero, ".nosedive", "local", "config.yaml"), text);
const call = (tool: string, extra: Record<string, unknown> = {}, prompt = "Port the roster.") => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt, subagent_type: "general-purpose" }, ...extra });
const out = async (hero: string, input: string) => {
	const lines = await runHook(agentStart, hero, input);
	return lines.length ? JSON.parse(lines.join("\n")).hookSpecificOutput : null;
};

test("hook agent-start", async () => {
	const hero = makeHero();
	roster(hero, "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
	assert.equal(await out(hero, call("t0")), null, "no katy claim: nothing");
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	assert.equal(await out(hero, call("t0", { session_id: "s2" })), null, "another session: nothing");
	assert.equal(await out(hero, call("t0", { agent_id: "a-sub" })), null, "a subagent's own Agent call: nothing printed");
	assert.equal(started(h).length, 0, "and no name held");
	assert.equal(await out(hero, "{ not json"), null);

	// Katy's call: the first idle name, held with the call's description; the input is never changed (auto mode denies that).
	const first = await out(hero, call("t1"));
	assert.equal(first.hookEventName, "PreToolUse");
	assert.equal(first.permissionDecision, undefined);
	assert.equal(first.updatedInput, undefined);
	assert.match(first.additionalContext, /this subagent is ada-voss/);
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool, r.description, r.brief, r.agentId]), [["ada-voss", "t1", "task t1", "Port the roster.", null]]);
	// katy:agents shows what the pilot's pool shows: the description and the brief's line (goal brij-pool-task).
	const pool = await runCommand("agents", {}, { cwd: hero });
	assert.deepEqual((pool.roster as any[]).find((r) => r.name === "ada-voss").started, { description: "task t1", brief: "Port the roster.", taskAt: started(h)[0]!.since, type: "general-purpose", agentId: null, since: started(h)[0]!.since });
	assert.match((await out(hero, call("t1"))).additionalContext, /ada-voss/, "a replayed call keeps its name");
	assert.equal(started(h).length, 1);

	// A name the brief gives, when it isn't running already; one that is running is refused.
	assert.match((await out(hero, call("t2", {}, "You are milo-hart, a subagent."))).additionalContext, /milo-hart/);
	const running = await out(hero, call("t3", {}, "You are ada-voss again."));
	assert.equal(running.permissionDecision, "deny");
	assert.match(running.permissionDecisionReason, /ada-voss is running already/);

	// A brief naming someone not on the roster: another name, and katy is told.
	// (Checked below, once a name is free again.)
	// Full: denied, naming who is busy and with what.
	const full = await out(hero, call("t4"));
	assert.equal(full.permissionDecision, "deny");
	assert.match(full.permissionDecisionReason, /^katy: roster full: ada-voss \(task t1\), milo-hart \(task t2\)/);
	assert.match(full.permissionDecisionReason, /`katy:agent <name> --done` frees it/);
	// A soft limit warns and lets it run unnamed.
	roster(hero, "orchestrator:\n  subagents: [ada-voss, milo-hart]\n  subagents-limit: soft\n");
	const soft = await out(hero, call("t4"));
	assert.equal(soft.permissionDecision, undefined);
	assert.match(soft.additionalContext, /roster full: .*limit is soft/);
	assert.equal(started(h).length, 2);

	// A reservation no subagent took in 10 minutes is dropped.
	const file = join(h.local, "katy", "started.json");
	const value = JSON.parse(readFileSync(file, "utf8"));
	value.started[1].since = new Date(Date.now() - 11 * 60_000).toISOString();
	writeFileSync(file, JSON.stringify(value));
	assert.deepEqual(started(h).map((r) => r.agent), ["ada-voss"]);
	assert.match((await out(hero, call("t5", {}, "You are zed-zed."))).additionalContext, /this subagent is milo-hart .*Its brief names zed-zed, who isn't on the roster/);
});

test("hook agent-start denies while the pilot is stopped", async () => {
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
	await runImpl(setPresence, hero, { presence: "stop", pilot: "dan" }, { KATY_SESSION: undefined, KATY_TOKEN: appToken(hero, "brij") });
	const stopped = await out(hero, call("t1"));
	assert.equal(stopped.permissionDecision, "deny");
	assert.match(stopped.permissionDecisionReason, /stop/);
	assert.equal(started(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).length, 0);
});

test("hook agent-start: parallel hook processes never take the same name", () => {
	const hero = makeHero();
	roster(hero, "orchestrator:\n  subagents: [ada-voss, milo-hart, iris-quill, otto-marsh, nell-keane, felix-lund]\n");
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const roster_ts = join(dirname(fileURLToPath(import.meta.url)), "..", "lib", "katy", "roster.ts");
	// Each process takes the first name nobody holds, under the lock, as agent-start does.
	const script = `import { withStarted } from ${JSON.stringify(roster_ts)};
const names = ["ada-voss", "milo-hart", "iris-quill", "otto-marsh", "nell-keane", "felix-lund"];
withStarted({ local: ${JSON.stringify(h.local)} }, (value, now) => {
	const name = names.find((n) => !value.started.some((r) => r.agent === n));
	return { value: { ...value, started: [...value.started, { agent: name, session: "s1", tool: String(process.pid), agentId: null, description: "", type: "general-purpose", since: new Date(now).toISOString() }] }, result: name };
});`;
	// Six processes at once, one shell starting them in the background.
	const run = spawnSync("sh", ["-c", `${Array.from({ length: 6 }, () => `node --input-type=module -e '${script.replace(/'/g, "'\\''")}' &`).join(" ")} wait`], { encoding: "utf8" });
	assert.equal(run.status, 0, run.stderr);
	const names = started(h).map((r) => r.agent);
	assert.equal(names.length, 6);
	assert.equal(new Set(names).size, 6, `distinct: ${names.join(", ")}`);
});

test("briefLine: one clipped, redacted line of a brief, for the pilot's agent pool", () => {
	assert.equal(briefLine(""), "");
	assert.equal(briefLine("\n  \n---\n## Port the roster\n\nMore."), "Port the roster", "the first line with words, its markdown dropped");
	assert.equal(briefLine("You are ada-voss.\n\n**The job:** spec `brij-pool-task`."), "The job: spec brij-pool-task.", "a line that only names the subagent is skipped");
	assert.equal(briefLine("You are ada-voss, Katy's agent: build it."), "You are ada-voss, Katy's agent: build it.", "a naming line that says more is kept");
	assert.equal(briefLine("Clone into /home/pat/scratch/x and run it.", [], "/home/pat"), "Clone into ~/scratch/x and run it.");
	assert.equal(briefLine("Use ghp_abcdefghijklmnopqrstuvwxyz0123 to push.", [], ""), "Use <redacted> to push.");
	assert.equal(briefLine("Key Zm9vYmFyQmF6UXV4MTIzNDU2Nzg5MGFiY2RlZmdo here.", [], ""), "Key <redacted> here.", "a long mixed base64 run");
	assert.equal(briefLine("The brij token s3cr3t-t0ken-value leaked.", ["s3cr3t-t0ken-value"], ""), "The brij token <redacted> leaked.", "the hero's known secrets");
	assert.equal(briefLine("Feat 01a2612c-fddb-70dc-aaf5-47ca48f3bcbf on work/brij-pool-task, in /srv/very/long/path/without/any/dots/at/all/here.", [], ""), "Feat 01a2612c-fddb-70dc-aaf5-47ca48f3bcbf on work/brij-pool-task, in /srv/very/long/path/without/any/dots/at/all/here.", "a quid, a branch and a path aren't keys");
	const long = briefLine(`${"word ".repeat(60)}end`, [], "");
	assert.ok(long.length <= BRIEF_MAX, `${long.length}`);
	assert.match(long, /^word( word)*…$/, "clipped on a word");
});

test("hook agent-start on SendMessage: katy's message to a subagent they started is its new task", async () => {
	const { i98939627a9d3510eaa05d3958a7e159c: agentBrief } = await import("./i98939627a9d3510eaa05d3958a7e159c.ts");
	const { i4a58b1c47088512db0c025dde9c75953: agentStop } = await import("./i4a58b1c47088512db0c025dde9c75953.ts");
	const hero = makeHero();
	roster(hero, "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
	const h = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const send = (to: string, message: string, extra: Record<string, unknown> = {}, input: Record<string, unknown> = {}) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "SendMessage", tool_use_id: `m-${to}`, tool_input: { to, message, ...input }, ...extra });
	await runHook(agentStart, hero, call("t1"));
	await runHook(agentBrief, hero, JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose" }));
	const first = started(h)[0]!;
	assert.equal(first.taskAt, undefined, "the start's task: its time is the start");
	// Never prints, never holds a name.
	assert.deepEqual(await runHook(agentStart, hero, send("ada-voss", "Now fix the banner on /home.\nDetails: the header overlaps.")), []);
	const after = started(h)[0]!;
	assert.deepEqual([after.agent, after.description, after.brief, after.since], ["ada-voss", "Now fix the banner on /home.", "Now fix the banner on /home.", first.since]);
	assert.ok(after.taskAt && Date.parse(after.taskAt) >= Date.parse(first.since));
	assert.equal(started(h).length, 1, "no new hold");
	// By agent id, with a [ref]; the summary is the title when given.
	await runHook(agentStart, hero, send("a1 [3fa9c1]", "Then rebase onto main.", {}, { summary: "Rebase the banner fix" }));
	assert.deepEqual([started(h)[0]!.description, started(h)[0]!.brief], ["Rebase the banner fix", "Then rebase onto main."]);
	const pool = await runCommand("agents", {}, { cwd: hero });
	assert.equal((pool.roster as any[]).find((r) => r.name === "ada-voss").started.taskAt, started(h)[0]!.taskAt);
	// Not katy's: a subagent's own message, one to main, to someone katy didn't start, another session.
	for (const input of [send("ada-voss", "x", { agent_id: "a1" }), send("main", "x"), send("zed-zed", "x"), send("ada-voss", "x", { session_id: "s2" })]) await runHook(agentStart, hero, input);
	assert.equal(started(h)[0]!.description, "Rebase the banner fix");
	// A stopped subagent: its past entry takes the task, and its resume brings it back.
	await runHook(agentStop, hero, JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "general-purpose" }));
	assert.equal(started(h).length, 0);
	await runHook(agentStart, hero, send("ada-voss", "One more: update the README."));
	await runHook(agentBrief, hero, JSON.stringify({ session_id: "s1", hook_event_name: "SubagentStart", agent_id: "a1", agent_type: "general-purpose" }));
	assert.deepEqual(started(h).map((r) => [r.agent, r.description, Boolean(r.taskAt)]), [["ada-voss", "One more: update the README.", true]]);
});
