import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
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
	roster(hero, "katy:\n  subagents: [ada-voss, milo-hart]\n");
	assert.equal(await out(hero, call("t0")), null, "no katy claim: nothing");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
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
	assert.deepEqual(started(h).map((r) => [r.agent, r.tool, r.description, r.agentId]), [["ada-voss", "t1", "task t1", null]]);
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
	roster(hero, "katy:\n  subagents: [ada-voss, milo-hart]\n  subagents-limit: soft\n");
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
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	await runImpl(setPresence, hero, { presence: "stop", pilot: "test-pilot" }, { KATY_SESSION: undefined, KATY_TOKEN: appToken(hero, "brij") });
	const stopped = await out(hero, call("t1"));
	assert.equal(stopped.permissionDecision, "deny");
	assert.match(stopped.permissionDecisionReason, /stop/);
	assert.equal(started(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).length, 0);
});

test("hook agent-start denies with what to fix when katy can't be sure it reads the local config, never a hook error", async () => {
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	const bad = "katy :\n  subagents: [ada-voss]\n";
	roster(hero, bad);
	const denied = await out(hero, call("t1"));
	assert.equal(denied.permissionDecision, "deny");
	assert.match(denied.permissionDecisionReason, /^katy: no roster name for this subagent: Katy can't be sure how to read .*line 1 \(katy :\) looks like the katy: key/);
	assert.equal(started(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).length, 0, "no name held");
	assert.equal(readFileSync(join(hero, ".nosedive", "local", "config.yaml"), "utf8"), bad, "the config is untouched");
});

test("hook agent-start denies on an untested setup until the pilot's yes", async () => {
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "codex", model: "gpt-5.5" }, { cwd: hero });
	const denied = await out(hero, call("t1"));
	assert.equal(denied.permissionDecision, "deny");
	assert.match(denied.permissionDecisionReason, /katy hasn't been tested on this session's setup \(codex with gpt-5\.5\).*katy:setup s1 --confirm/);
	assert.equal(started(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).length, 0);
	await runCommand("setup", { session: "s1", confirm: true }, { cwd: hero });
	assert.notEqual((await out(hero, call("t2"))).permissionDecision, "deny");
});

// The re-check of #64: an alias must keep main's hard ask and subagent deny, not slip through as unknown.
test("a model alias (opus) is untested: onboard's ask is pending and agent-start denies, until the exact id or the pilot's yes", async () => {
	const hero = makeHero();
	const onboard = await runCommand("onboard", { session: "s1", harness: "claude-code", model: "opus" }, { cwd: hero });
	const setup = onboard.setup as { status: string; pending: boolean; ask: string; hint: string };
	assert.deepEqual([setup.status, setup.pending], ["untested", true]);
	assert.equal(setup.ask, "katy hasn't been tested on claude-code with opus; things may break. Continue?");
	assert.match(setup.hint, /opus is an alias, not a model id/);
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "opus" }, { cwd: hero });
	const denied = await out(hero, call("t1"));
	assert.equal(denied.permissionDecision, "deny");
	assert.match(denied.permissionDecisionReason, /katy hasn't been tested on this session's setup \(claude-code with opus\)/);
	// Its exact id clears it.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	assert.notEqual((await out(hero, call("t2"))).permissionDecision, "deny");
});

test("hook agent-start: parallel hook processes never take the same name", () => {
	const hero = makeHero();
	roster(hero, "katy:\n  subagents: [ada-voss, milo-hart, iris-quill, otto-marsh, nell-keane, felix-lund]\n");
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
