import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { openDecidesOf, type KatyChannel } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { agentHookInput, agentStop } from "./hooks.ts";
import { brainFile } from "./live-state.ts";
import { serveRpc } from "./rpc.ts";
import { started } from "./roster.ts";
import { rosterHero, startApp } from "./test-hero.ts";
import { hostname } from "node:os";
import { archiveBrain, archiveDir, archiveName, BRAIN_COMPACT_LINES, braindump, COMPACT_SECTIONS, compactableLines, compactSteps, lineCount, newChatSteps, runningAgents, safeText, WIND_DOWN_END, WIND_DOWN_START, WIND_DOWN_TITLE, windDownStep, withoutName, wrapUpCompact, writeBraindump } from "./winddown.ts";
import { breakTick, BY_WRAP_UP } from "./breaktime.ts";
import { PRESENCE_RULES, WRAP_UP_RULES } from "./commands.ts";
import { TREE_BEGIN, TREE_END } from "./effort-tree.ts";
import { makeHero } from "./test-hero.ts";

/** The brain archives in katy's archive folder (it holds the log's rotation index and segments too). */
const brainArchives = (hero: Parameters<typeof archiveDir>[0]) => existsSync(archiveDir(hero)) ? readdirSync(archiveDir(hero)).filter((name) => /-BRAIN-/.test(name)) : [];

// Stop winds down (katy-rpc 1.26.37): a Winding down thread, the subagents' safe-point reports, a braindump in the
// brain, and Safe to switch once nothing runs; leaving Stop closes the thread.

const pre = (tool: string, description: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: tool, tool_input: { description, prompt: "Do it.", subagent_type: "general-purpose" } });
const sub = (event: string, agent: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: "s1", hook_event_name: event, agent_id: agent, agent_type: "general-purpose", ...extra });

type Item = { kind: string; id: string; from?: string; text?: string; thread?: string; title?: string };

/** A hero with katy (s1, Claude Code) connected, brij up, and two subagents running: ada-voss (a1) and milo-hart (a2). */
async function windingHero() {
	const h = rosterHero();
	writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	startApp(h.dir, "brij");
	const cwd = { cwd: h.dir };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, cwd);
	const hook = async (step: string, input: string) => (await runCommand("hook", { step, input }, cwd)) as Record<string, any>;
	await hook("agent-start", pre("t1", "ada-voss: build the login page"));
	await hook("agent-brief", sub("SubagentStart", "a1"));
	await hook("agent-start", pre("t2", "milo-hart: fix the flaky test"));
	await hook("agent-brief", sub("SubagentStart", "a2"));
	await runCommand("agent", { name: "ada-voss", worktree: h.a, pr: "https://github.com/example/demo/pull/7" }, cwd);
	const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
	const items = async () => (await runCommand("thread", {}, cwd)).items as Item[];
	const inThread = async (thread: string) => (await items()).filter((item) => item.kind === "message" && (item.id === thread || item.thread === thread));
	const presence = async () => (await runCommand("presence", {}, cwd)).presence as Record<string, any>;
	const set = async (value: string) => (await runCommand("presence", { presence: value, pilot: "test-pilot", via: "brij" }, cwd)) as Record<string, any>;
	return { h, hero, cwd, hook, items, inThread, presence, set };
}

test("Stop opens the Winding down thread with the running subagents and writes the braindump; each report lands in the thread; Safe to switch only once none runs", async () => {
	const w = await windingHero();
	assert.equal(started(w.hero).length, 2);
	const stop = await w.set("stop");
	assert.equal(stop.presence.presence, "stop");
	const wd = stop.presence.windDown;
	assert.deepEqual([wd.state, wd.reported, wd.safeAt], ["winding-down", [], null], "the presence answer carries the wind-down");
	const head = (await w.items()).find((item) => item.id === wd.thread)!;
	assert.equal(head.title, WIND_DOWN_TITLE);
	assert.match(head.text!, /Still running, each told to stop at a safe point and report here:\n- ada-voss: build the login page\n- milo-hart: fix the flaky test/);
	assert.match(head.text!, /\.nosedive\/local\/BRAIN\.md/, "it names the brain, relative to the hero");

	// The braindump: in flight, waiting on the pilot, PRs and dives, between its markers.
	const brain = readFileSync(brainFile(w.hero), "utf8");
	assert.ok(brain.includes(WIND_DOWN_START) && brain.includes(WIND_DOWN_END));
	assert.match(brain, /### In flight\n\n- ada-voss: running \(build the login page\), told to stop at a safe point and report\n- milo-hart: running/);
	assert.match(brain, /### Waiting on the pilot\n\n- No open Decide\./);
	assert.match(brain, /- PR https:\/\/github\.com\/example\/demo\/pull\/7: ada-voss, branch a, clean at [0-9a-f]{7,}/);

	// The clock (or anything else) can't post Safe to switch while subagents run.
	assert.equal((await windDownStep(w.hero, heroChannel(w.hero))).safe, undefined);
	assert.equal((await w.presence()).windDown.state, "winding-down");

	// ada-voss reaches its safe point: its report (secrets redacted) goes in the thread; milo-hart still runs.
	const first = await w.hook("agent-stop", sub("SubagentStop", "a1", { last_assistant_message: "Committed the login page at abc1234, not pushed. token=ghp_abcdefghijklmnopqrstuvwxyz0123456789" }));
	assert.ok(first.reported, JSON.stringify(first));
	assert.equal(first.safe, undefined, "milo-hart still runs: not safe yet");
	let thread = await w.inThread(wd.thread);
	const report = thread.find((item) => item.id === first.reported)!;
	assert.match(report.text!, /^ada-voss stopped at its safe point and reported:\n\n> Committed the login page at abc1234, not pushed\./);
	assert.ok(!report.text!.includes("ghp_"), "a secret in the report is redacted");
	assert.ok(!thread.some((item) => /^Safe to switch/.test(item.text ?? "")));
	assert.deepEqual((await w.presence()).windDown.reported, ["ada-voss"]);

	// The last one stops: its report, then Safe to switch, once.
	const last = await w.hook("agent-stop", sub("SubagentStop", "a2", { last_assistant_message: "Stopped before the fix; notes in the worktree." }));
	assert.ok(last.reported && last.safe);
	thread = await w.inThread(wd.thread);
	const safe = thread.filter((item) => /^Safe to switch/.test(item.text ?? ""));
	assert.equal(safe.length, 1);
	assert.equal(thread.indexOf(safe[0]!), thread.length - 1, "Safe to switch comes after the last report");
	assert.match(safe[0]!.text!, /Recommended: this chat is still small and recent .*compact it \(\/compact\)/);
	assert.match(safe[0]!.text!, /"katy, join brij" and accept the take-over/);
	const now = await w.presence();
	assert.equal(now.windDown.state, "safe");
	assert.ok(now.windDown.safeAt);
	assert.deepEqual(now.windDown.reported, ["ada-voss", "milo-hart"]);
	assert.equal(now.windDown.archive, null, "a short brain isn't compacted");
	assert.ok(!/Compact the brain/.test(safe[0]!.text!));
	// No brain archive (the folder is shared with the log's rotation, whose index records that Rest ran it).
	assert.deepEqual(brainArchives(w.hero), []);
	// Refreshed braindump: nothing runs now.
	assert.match(readFileSync(brainFile(w.hero), "utf8"), /refreshed it when it was safe to switch[\s\S]*- Nothing: no subagent runs[\s\S]*- PR https:\/\/github\.com\/example\/demo\/pull\/7: /);
	assert.equal(readFileSync(brainFile(w.hero), "utf8").split(WIND_DOWN_START).length, 2, "one section, replaced, never appended twice");
	assert.equal((await windDownStep(w.hero, heroChannel(w.hero))).safe, undefined, "idempotent: posted once");
	w.h.done();
});

test("an effort switch in Rest waits for Safe to switch (the braindump is still being written), then gets past Rest", async () => {
	const w = await windingHero();
	await w.set("stop");
	const code = (name: string, params: Record<string, unknown>) => runCommand(name, params, { ...w.cwd, writer: { session: "s1" } }).then(() => "ok", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
	for (const [name, params] of [["effort", { name: "nope" }], ["effort-switch", { to: "nope", pilot: "test-pilot" }]] as const) {
		const refused = await code(name, params);
		assert.match(refused, /^stopped: Refused for now: .*still winding down \(the "Winding down" thread\).*Wait for Safe to switch in the "Winding down" thread, then switch: a switch pushes only the pilot's own state/, `${name} while winding down`);
	}
	await w.hook("agent-stop", sub("SubagentStop", "a1"));
	await w.hook("agent-stop", sub("SubagentStop", "a2"));
	assert.equal((await w.presence()).windDown.state, "safe");
	// Past Rest's gate now: the switch fails only for its own reasons (this bare hero has no pilot doc or effort).
	assert.doesNotMatch(await code("effort", { name: "nope" }), /^stopped: /);
	assert.doesNotMatch(await code("effort-switch", { to: "nope", pilot: "test-pilot" }), /^stopped: /);
	assert.match(await code("effort", { new: "side" }), /^stopped: Refused: /, "--new still publishes nothing in Rest");
	w.h.done();
});

test("an effort switch in Rest with no wind-down recorded (its step failed, or the stop came from the state ref) fails closed", async () => {
	const w = await windingHero();
	await w.set("stop");
	// The Winding down thread's head is gone from the log, as if the presence command's step had failed after the stop.
	const log = join(heroChannel(w.hero).dir, "log.jsonl");
	const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
	writeFileSync(log, `${lines.filter((line) => !line.includes(WIND_DOWN_TITLE) && !line.includes("\"winddown\"")).join("\n")}\n`);
	assert.equal((await w.presence()).windDown, undefined, "no wind-down recorded");
	const refused = await runCommand("effort", { name: "nope" }, { ...w.cwd, writer: { session: "s1" } }).then(() => "ok", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
	assert.match(refused, /^stopped: Refused for now: .*katy hasn't posted Safe to switch \(no "Winding down" thread is recorded yet\)\. Wait for Safe to switch/);
	w.h.done();
});

test("Stop with nothing running posts Safe to switch at once; the braindump keeps the brain's own text", async () => {
	const w = await windingHero();
	await w.hook("agent-stop", sub("SubagentStop", "a1"));
	await w.hook("agent-stop", sub("SubagentStop", "a2"));
	writeFileSync(brainFile(w.hero), "# Brain\n\nkaty's own notes\n");
	const stop = await w.set("stop");
	assert.equal(stop.presence.windDown.state, "safe");
	const thread = await w.inThread(stop.presence.windDown.thread);
	assert.match(thread[0]!.text!, /No subagent is running\./);
	assert.equal(thread.filter((item) => /^Safe to switch/.test(item.text ?? "")).length, 1);
	const brain = readFileSync(brainFile(w.hero), "utf8");
	assert.ok(brain.startsWith("# Brain\n\nkaty's own notes\n\n<!-- katy:wind-down -->"), brain.slice(0, 80));
	w.h.done();
});

test("leaving Stop (Here or Away) closes the Winding down thread; a new Stop opens a new one", async () => {
	const w = await windingHero();
	const first = (await w.set("stop")).presence.windDown.thread as string;
	const back = await w.set("here");
	assert.equal(back.presence.presence, "here");
	assert.equal(back.presence.windDown, undefined, "no wind-down outside Stop");
	assert.deepEqual(back.windDownStep, { closed: [first] });
	const threads = (await runCommand("thread", {}, w.cwd)).threads as { id: string; state: string }[];
	assert.equal(threads.find((t) => t.id === first)!.state, "resolved", "closed (resolved, as katy:thread calls it)");
	const items = await w.inThread(first);
	assert.match(items.at(-1)!.text!, /^You left Rest \(now Ship\): katy resumes the work\. Closing this thread\./);
	// Again Stop, then Away: a new thread, closed in turn.
	const second = (await w.set("stop")).presence.windDown.thread as string;
	assert.notEqual(second, first);
	await w.set("away");
	const after = (await runCommand("thread", {}, w.cwd)).threads as { id: string; state: string }[];
	assert.equal(after.find((t) => t.id === second)!.state, "resolved", "closed (resolved, as katy:thread calls it)");
	assert.equal(after.find((t) => t.id === first)!.state, "resolved", "closed (resolved, as katy:thread calls it)");
	assert.match((await w.inThread(second)).at(-1)!.text!, /now Tidy/);
	// A subagent stopping outside Stop records nothing.
	const out = await w.hook("agent-stop", sub("SubagentStop", "a1", { last_assistant_message: "done" }));
	assert.equal(out.reported, undefined);
	w.h.done();
});

test("Safe to switch recommends a new chat with the harness's steps, or compacting a chat that is still recent", () => {
	const now = Date.parse("2026-12-15T12:00:00Z");
	const old = safeText({ harness: "claude-code", connectedAt: "2026-12-15T06:00:00Z", app: "brij", now, brain: ".nosedive/local/BRAIN.md" });
	assert.match(old, /^Safe to switch: no subagent is running, and the braindump is in the brain \(\.nosedive\/local\/BRAIN\.md\)\./);
	assert.match(old, /Recommended: start a new chat\. In VS Code, start a new conversation with the New chat \(\+\) button in the Claude Code panel; in a terminal, type \/exit, then run claude in the hero\. Then say "katy, join brij" and accept the take-over\. Or, to keep this one, compact it \(\/compact\)\./);
	assert.match(old, /Rest holds until you choose Ship or Tidy/);
	assert.match(old, /Switching effort is safe now too, in Rest: .*\(katy:effort <name>\)\. A switch pushes only your own state\./, "Safe to switch says an effort switch works in Rest");
	const recent = safeText({ harness: "claude-code", connectedAt: "2026-12-15T11:30:00Z", app: "brij", now, brain: "b" });
	assert.match(recent, /Recommended: this chat is still small and recent \(katy connected 30 min ago\), so compact it \(\/compact\) and carry on in it\. Or start a new chat:/);
	assert.equal(newChatSteps("codex", null), 'Start a new chat in codex, in the hero; then say "katy, join brij" and accept the take-over.');
	assert.match(safeText({ harness: null, connectedAt: null, app: null, now, brain: "b" }), /Recommended: start a new chat\. Start a new chat in your harness/);
});

test("over a named rpc: the presence event carries the wind-down as it moves, winding down, then safe", async () => {
	const w = await windingHero();
	const input = new PassThrough();
	const output = new PassThrough();
	const lines: Record<string, any>[] = [];
	let buffer = "";
	output.on("data", (chunk: Buffer) => {
		buffer += chunk.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part) lines.push(JSON.parse(part));
	});
	const next = async (pick: (line: Record<string, any>) => boolean) => {
		for (let i = 0; i < 200; i++) {
			const hit = lines.find(pick);
			if (hit) return hit;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
		throw new Error(`no such line in ${JSON.stringify(lines)}`);
	};
	const hold = setInterval(() => undefined, 1_000);
	const done = serveRpc(input, output, { cwd: w.h.dir, env: { ...process.env, KATY_TAKEOVER_TICK_MS: "100" } }, { app: "brij" });
	await next((line) => line.event === "ready");
	input.write(JSON.stringify({ id: 1, method: "presence", params: { presence: "stop", pilot: "test-pilot", via: "brij" } }) + "\n");
	const set = await next((line) => line.id === 1);
	assert.equal(set.result.presence.windDown.state, "winding-down");
	const winding = await next((line) => line.event === "presence" && line.windDown?.state === "winding-down");
	assert.equal(winding.presence, "stop");
	await w.hook("agent-stop", sub("SubagentStop", "a1"));
	await w.hook("agent-stop", sub("SubagentStop", "a2"));
	const safe = await next((line) => line.event === "presence" && line.windDown?.state === "safe");
	assert.equal(safe.windDown.thread, winding.windDown.thread);
	input.write(JSON.stringify({ id: 2, method: "presence", params: { presence: "here", pilot: "test-pilot", via: "brij" } }) + "\n");
	const here = await next((line) => line.event === "presence" && line.presence === "here");
	assert.equal(here.windDown, undefined);
	input.end();
	await done;
	clearInterval(hold);
	w.h.done();
});

const safeIn = (thread: Item[]) => thread.filter((item) => /^Safe to switch/.test(item.text ?? ""));

test("two subagents stopping at once, with the clock ticking beside them: both reports land, then Safe to switch, once", async () => {
	const w = await windingHero();
	const stop = await w.set("stop");
	const thread = stop.presence.windDown.thread as string;
	const channel = heroChannel(w.hero);
	await Promise.all([
		w.hook("agent-stop", sub("SubagentStop", "a1", { last_assistant_message: "Login page committed." })),
		w.hook("agent-stop", sub("SubagentStop", "a2", { last_assistant_message: "Flaky test noted." })),
		windDownStep(w.hero, channel),
		windDownStep(w.hero, channel),
	]);
	await windDownStep(w.hero, channel);
	const items = await w.inThread(thread);
	assert.deepEqual([...(await w.presence()).windDown.reported].sort(), ["ada-voss", "milo-hart"]);
	assert.equal(items.filter((item) => / stopped at its safe point and reported:/.test(item.text ?? "")).length, 2);
	const safe = safeIn(items);
	assert.equal(safe.length, 1);
	assert.equal(items.indexOf(safe[0]!), items.length - 1, "Safe to switch comes after both reports");
	// The braindump is written under the lock: after Safe to switch, the brain never says a subagent runs.
	const brain = readFileSync(brainFile(w.hero), "utf8");
	assert.match(brain, /refreshed it when it was safe to switch[\s\S]*- Nothing: no subagent runs/);
	assert.ok(!/: running/.test(brain), brain);
	w.h.done();
});

test("a step between a subagent's stop and its report can't post Safe to switch first: the report is recorded while its name is held", async () => {
	const w = await windingHero();
	await w.hook("agent-stop", sub("SubagentStop", "a2"));
	const thread = (await w.set("stop")).presence.windDown.thread as string;
	const real = heroChannel(w.hero);
	// The rpc clock ticks just before every write the hook makes.
	const racing: KatyChannel = { ...real, transact: (async (work: Parameters<KatyChannel["transact"]>[0]) => {
		await windDownStep(w.hero, real);
		return real.transact(work);
	}) as KatyChannel["transact"] };
	const out = await agentStop(w.hero, racing, agentHookInput(sub("SubagentStop", "a1", { last_assistant_message: "Login page committed at abc1234." })), { windDown: true });
	assert.ok(out.reported, JSON.stringify(out));
	const items = await w.inThread(thread);
	const report = items.findIndex((item) => item.id === out.reported);
	const safe = safeIn(items);
	assert.equal(safe.length, 1);
	assert.ok(report >= 0 && report < items.indexOf(safe[0]!), "the report, then Safe to switch");
	assert.deepEqual((await w.presence()).windDown.reported, ["ada-voss"]);
	w.h.done();
});

test("the braindump reads git before the log's lock: a worktree changed while the lock is held doesn't show", async () => {
	const w = await windingHero();
	const real = heroChannel(w.hero);
	// Under the lock, ada-voss's worktree gets an uncommitted file: git read there would say so.
	const dirtying: KatyChannel = { ...real, transact: (async (work: Parameters<KatyChannel["transact"]>[0]) => real.transact(async (events, tools) => {
		writeFileSync(join(w.h.a, "under-the-lock.txt"), "x");
		return work(events, tools);
	})) as KatyChannel["transact"] };
	await real.setPresence("stop", { user: "test-pilot", via: "brij" });
	const step = await windDownStep(w.hero, dirtying);
	assert.ok(step.opened && step.brain, JSON.stringify(step));
	assert.match(readFileSync(brainFile(w.hero), "utf8"), /- PR https:\/\/github\.com\/example\/demo\/pull\/7: ada-voss, branch a, clean at [0-9a-f]{7,}/);
	w.h.done();
});

test("a subagent that stops after Stop is written but before its thread opens: its report opens the thread, and lands in it", async () => {
	const w = await windingHero();
	const channel = heroChannel(w.hero);
	// The presence command's first write: the switch, its thread not opened yet.
	await channel.setPresence("stop", { user: "test-pilot", via: "brij" });
	assert.equal((await w.presence()).windDown, undefined);
	const out = await w.hook("agent-stop", sub("SubagentStop", "a1", { last_assistant_message: "Login page committed." }));
	assert.ok(out.reported, JSON.stringify(out));
	const wd = (await w.presence()).windDown;
	assert.deepEqual([wd.state, wd.reported], ["winding-down", ["ada-voss"]]);
	const thread = await w.inThread(wd.thread);
	assert.equal(thread[0]!.title, WIND_DOWN_TITLE);
	assert.match(thread[0]!.text!, /Still running, each told to stop at a safe point and report here:\n- ada-voss: build the login page\n- milo-hart: fix the flaky test/);
	assert.match(thread[1]!.text!, /^ada-voss stopped at its safe point and reported:\n\n> Login page committed\./);
	assert.match(readFileSync(brainFile(w.hero), "utf8"), /### In flight\n\n- ada-voss: running/, "the braindump is written with the thread");
	// The presence command's own step comes next: the thread is open already, so it opens no other.
	assert.equal((await windDownStep(w.hero, channel)).opened, undefined);
	assert.equal((await w.items()).filter((item) => item.title === WIND_DOWN_TITLE).length, 1);
	w.h.done();
});

test("outside Stop, a subagent's stop takes no lock on the log and records no report", async () => {
	const w = await windingHero();
	const real = heroChannel(w.hero);
	let locked = 0;
	const counting: KatyChannel = { ...real, transact: (async (work: Parameters<KatyChannel["transact"]>[0]) => {
		locked++;
		return real.transact(work);
	}) as KatyChannel["transact"] };
	const out = await agentStop(w.hero, counting, agentHookInput(sub("SubagentStop", "a1", { last_assistant_message: "done" })), { windDown: true });
	assert.equal(out.agent, "ada-voss");
	assert.equal(out.reported, undefined);
	assert.equal(locked, 0, "no transact outside Stop");
	assert.deepEqual(started(w.hero).map((r) => r.agent), ["milo-hart"], "the name is released all the same");
	// In Stop, the same stop reports, under the lock.
	await w.set("stop");
	const second = await agentStop(w.hero, counting, agentHookInput(sub("SubagentStop", "a2", { last_assistant_message: "Flaky test noted." })), { windDown: true });
	assert.ok(second.reported && second.safe, JSON.stringify(second));
	assert.ok(locked > 0);
	w.h.done();
});

test("the braindump replaces only a well-formed section: a stray or mismatched marker leaves the pilot's notes as they are", async () => {
	const w = await windingHero();
	const events = await heroChannel(w.hero).events();
	const section = (stopAt: string) => braindump(w.hero, events, { running: runningAgents(w.hero), stopAt, safe: false, now: Date.now() });
	const file = brainFile(w.hero);

	// An orphan start, then notes, then a later section's end: nothing between them is katy's.
	const notes = `# Brain\n\n${WIND_DOWN_START}\nhalf a note\n\n## Later\n\nthe pilot's notes\n${WIND_DOWN_END}\ntail\n`;
	writeFileSync(file, notes);
	writeBraindump(w.hero, section("2026-12-15T10:00:00Z"));
	let brain = readFileSync(file, "utf8");
	assert.ok(brain.startsWith(notes), "every note kept, in place");
	assert.ok(brain.endsWith(`${section("2026-12-15T10:00:00Z")}\n`), "the section goes at the end");

	// Written again: the well-formed section is replaced, the stray markers and notes stay.
	writeBraindump(w.hero, section("2026-12-15T11:00:00Z"));
	brain = readFileSync(file, "utf8");
	assert.ok(brain.startsWith(notes));
	assert.ok(brain.includes("Rest at 2026-12-15T11:00:00Z") && !brain.includes("Rest at 2026-12-15T10:00:00Z"), "replaced, not appended");
	assert.equal(brain.split(`${WIND_DOWN_START}\n## ${WIND_DOWN_TITLE}`).length, 2);

	// A well-formed section between notes: replaced in place, the notes on both sides kept.
	writeFileSync(file, `before\n\n${section("2026-12-15T12:00:00Z")}\n\nafter, katy's own words\n`);
	writeBraindump(w.hero, section("2026-12-15T13:00:00Z"));
	assert.equal(readFileSync(file, "utf8"), `before\n\n${section("2026-12-15T13:00:00Z")}\n\nafter, katy's own words\n`);

	// A section someone wrote into (a paragraph among its bullets) is no longer katy's to replace.
	const edited = section("2026-12-15T14:00:00Z").replace("### Waiting on the pilot", "A paragraph the pilot added.\n\n### Waiting on the pilot");
	writeFileSync(file, edited);
	writeBraindump(w.hero, section("2026-12-15T15:00:00Z"));
	assert.ok(readFileSync(file, "utf8").startsWith(`${edited}\n`));
	w.h.done();
});

test("a running subagent is named once: a description that leads with its name loses it", () => {
	assert.equal(withoutName("ada-voss", "ada-voss: build the login page"), "build the login page");
	assert.equal(withoutName("ada-voss", "Ada-Voss : build it"), "build it");
	assert.equal(withoutName("ada-voss", "build ada-voss: things"), "build ada-voss: things");
	assert.equal(withoutName("ada-voss", "ada-vossy: hmm"), "ada-vossy: hmm");
	assert.equal(withoutName("ada-voss", "ada-voss"), "ada-voss");
});

test("the braindump's open Decides: unanswered decide questions and katy's decide messages the pilot hasn't answered, in open threads", async () => {
	const w = await windingHero();
	const ask = async (question: string, extra: Record<string, unknown> = {}) => (await runCommand("ask", { session: "s1", question, options: ["Yes", "No"], title: question, ...extra }, w.cwd)) as { id: string; options: { id: string }[] };
	const open = await ask("Merge the login page?");
	const answered = await ask("Ship the docs?");
	await runCommand("answer", { question: answered.id, option: answered.options[0]!.id, pilot: "test-pilot", via: "brij" }, w.cwd);
	await ask("Read the notes?", { kind: "look" });
	const said = (await runCommand("say", { session: "s1", text: "Pick a branch name for the spike.", title: "Branch name", kind: "decide" }, w.cwd)) as { id: string };
	const replied = (await runCommand("say", { session: "s1", text: "Rename the repo?", title: "Rename", kind: "decide" }, w.cwd)) as { id: string };
	await runCommand("tell", { text: "Not now.", pilot: "test-pilot", via: "brij", thread: replied.id }, w.cwd);
	const decides = openDecidesOf(await heroChannel(w.hero).events());
	assert.deepEqual(decides.map((d) => d.id), [open.id, said.id]);
	await w.set("stop");
	const brain = readFileSync(brainFile(w.hero), "utf8");
	assert.match(brain, /### Waiting on the pilot\n\n- Decide: Merge the login page\? \(thread [^)]+\)\n- Decide: Branch name \(thread [^)]+\)\n\n/);
	w.h.done();
});

// Compacting the brain at wind-down: a long BRAIN.md is archived unchanged, and the message tells katy's session to
// rewrite it short; the code never rewrites it.

/** A brain past the threshold, katy's tree block on top, with text that isn't plain ASCII. */
const longBrain = () => `${TREE_BEGIN}\n- the tree\n${TREE_END}\n\n${Array.from({ length: BRAIN_COMPACT_LINES + 50 }, (_, i) => `- note ${i}: café`).join("\n")}\n`;

test("archiveBrain keeps a long brain byte for byte under katy/archive/, numbers a same-day one, never overwrites, and leaves a short one", () => {
	const hero = findHero(makeHero(), { ...process.env, NOSEDIVE_HERO: "" });
	mkdirSync(hero.local, { recursive: true });
	const file = brainFile(hero);
	const now = Date.parse("2026-12-16T18:00:00Z");
	assert.equal(archiveBrain(hero, { now }), null, "no brain: nothing to archive");
	writeFileSync(file, "- a line\n".repeat(BRAIN_COMPACT_LINES));
	assert.equal(lineCount(readFileSync(file, "utf8")), BRAIN_COMPACT_LINES);
	assert.equal(archiveBrain(hero, { now }), null, "at the threshold: not past it");
	assert.equal(existsSync(archiveDir(hero)), false);

	const long = longBrain();
	writeFileSync(file, long);
	const first = archiveBrain(hero, { now })!;
	assert.equal(first.archive, `.nosedive/local/katy/archive/${archiveName("hero", "2026-12-16")}`);
	assert.equal(first.archive, ".nosedive/local/katy/archive/hero-BRAIN-2026-12-16.md");
	assert.equal(first.lines, BRAIN_COMPACT_LINES + 54);
	assert.ok(readFileSync(first.file).equals(readFileSync(file)), "the archive is the brain, byte for byte");
	assert.equal(readFileSync(file, "utf8"), long, "BRAIN.md is left as it is: the rewrite is katy's session's");

	// The same day again: -2. A -3 someone left there is never overwritten: the next is -4.
	assert.match(archiveBrain(hero, { now })!.archive, /\/hero-BRAIN-2026-12-16-2\.md$/);
	writeFileSync(join(archiveDir(hero), "hero-BRAIN-2026-12-16-3.md"), "not katy's\n");
	assert.match(archiveBrain(hero, { now })!.archive, /\/hero-BRAIN-2026-12-16-4\.md$/);
	assert.equal(readFileSync(join(archiveDir(hero), "hero-BRAIN-2026-12-16-3.md"), "utf8"), "not katy's\n");
	assert.equal(readFileSync(first.file, "utf8"), long, "the first archive is kept as it was");

	// An effort's brain is archived under its key; nothing lands among the parked brains' folders.
	mkdirSync(join(hero.local, "katy"), { recursive: true });
	writeFileSync(join(hero.local, "katy", "brain.json"), JSON.stringify({ effort: "01a25325-0000-7000-8000-00000000000e", name: "demo" }));
	assert.equal(archiveBrain(hero, { now })!.archive, ".nosedive/local/katy/archive/01a25325-0000-7000-8000-00000000000e-BRAIN-2026-12-16.md");
	assert.equal(existsSync(join(hero.local, "katy", "efforts")), false);
});

test("Rest with a long brain: the braindump is refreshed, then the brain archived, and Safe to switch names the archive and asks for the rewrite", async () => {
	const w = await windingHero();
	await w.hook("agent-stop", sub("SubagentStop", "a1"));
	await w.hook("agent-stop", sub("SubagentStop", "a2"));
	writeFileSync(brainFile(w.hero), longBrain());
	const stop = await w.set("stop");
	const wd = stop.presence.windDown;
	assert.equal(wd.state, "safe");
	const day = new Date().toISOString().slice(0, 10);
	assert.equal(wd.archive, `.nosedive/local/katy/archive/hero-BRAIN-${day}.md`);
	assert.equal(stop.windDownStep.archive, wd.archive, "the presence command's step names it too");
	const archived = readFileSync(join(w.h.dir, wd.archive));
	assert.ok(archived.equals(readFileSync(brainFile(w.hero))), "archived byte for byte; BRAIN.md not rewritten by the code");
	assert.ok(archived.toString("utf8").startsWith(longBrain()), "the brain's own text, whole");
	assert.match(archived.toString("utf8"), /refreshed it when it was safe to switch/, "the braindump's refresh is in the archive");
	const safe = safeIn(await w.inThread(wd.thread));
	assert.equal(safe.length, 1);
	assert.ok(safe[0]!.text!.includes(compactSteps({ archive: wd.archive, lines: lineCount(archived.toString("utf8")), host: hostname() }, ".nosedive/local/BRAIN.md")), safe[0]!.text);
	assert.equal((await windDownStep(w.hero, heroChannel(w.hero))).archive, undefined, "once: Safe to switch is posted once");
	assert.equal(existsSync(join(w.h.dir, `.nosedive/local/katy/archive/hero-BRAIN-${day}-2.md`)), false);

	// The session follows it: adds its chat-only notes, then katy:brain --archive, then rewrites at once. The notes it added
	// after the backstop are in its own archive, so the rewrite loses nothing.
	writeFileSync(brainFile(w.hero), `${readFileSync(brainFile(w.hero), "utf8")}\n## From the chat\n\n- the pilot wants the login page first\n`);
	const own = await runCommand("brain", { archive: true }, w.cwd);
	assert.equal(own.archive, `.nosedive/local/katy/archive/hero-BRAIN-${day}-2.md`);
	assert.equal(own.host, hostname());
	assert.ok(readFileSync(join(w.h.dir, own.archive)).equals(readFileSync(brainFile(w.hero))));
	assert.match(readFileSync(join(w.h.dir, own.archive), "utf8"), /- the pilot wants the login page first/);
	assert.doesNotMatch(archived.toString("utf8"), /the pilot wants the login page first/, "the backstop came before the notes");
	w.h.done();
});

test("the compaction's words: add the chat's notes, katy:brain --archive, rewrite at once; five sections, tree block kept, a pointer line local to its host; Rest's and Wrap up's rules carry them", () => {
	const text = compactSteps({ archive: ".nosedive/local/katy/archive/hero-BRAIN-2026-12-16.md", lines: 783, host: "devbox" }, ".nosedive/local/BRAIN.md");
	assert.match(text, /^Compact the brain: past 200 lines of its own \(783 in all\), so katy archived it unchanged at \.nosedive\/local\/katy\/archive\/hero-BRAIN-2026-12-16\.md, a backstop, local to this machine \(devbox\): archives are never saved on the state ref\./);
	assert.match(text, /\n1\. Adds to \.nosedive\/local\/BRAIN\.md what only its chat knows\.\n2\. Runs katy:brain --archive, [^\n]*\n3\. At once, adding nothing in between, rewrites /);
	assert.ok(text.includes(`with these sections: ${COMPACT_SECTIONS.join(", ")}.`));
	assert.deepEqual([...COMPACT_SECTIONS], ["Setup", "Open PRs", "Waiting Decides", "Merged today", "Lessons"]);
	assert.ok(text.includes(TREE_BEGIN) && text.includes(TREE_END));
	assert.match(text, /adds a line pointing to the archive step 2 printed, "\(local to devbox\)"\.$/);
	const safe = safeText({ harness: "claude-code", connectedAt: null, app: "brij", now: Date.now(), brain: "b", archive: { archive: "a.md", lines: 300, host: "devbox" } });
	assert.match(safe, /^Safe to switch: [^\n]*\n\nCompact the brain: past 200 lines of its own \(300 in all\)/);
	// One notice: the brain's archive and the log's rotation side by side, each its own paragraph.
	const both = safeText({ harness: "claude-code", connectedAt: null, app: "brij", now: Date.now(), brain: "b", archive: { archive: "a.md", lines: 300, host: "devbox" }, rotated: 4 });
	assert.match(both, /^Safe to switch: [^\n]*\n\nCompact the brain: [\s\S]*\n\nKaty's log rotated: 4 closed threads [^\n]*katy:log --thread <id>[^\n]*\n\nRecommended: /);
	assert.ok(!/Katy's log rotated/.test(safe), "no rotation, no rotation note");
	for (const rules of [PRESENCE_RULES.stop, WRAP_UP_RULES]) {
		assert.ok(rules.includes(`past ${BRAIN_COMPACT_LINES} lines, not counting katy's tree block and braindump`), rules);
		assert.match(rules, /\(1\) add what only your chat knows to BRAIN\.md; \(2\) run katy:brain --archive, [^;]*; \(3\) at once, adding nothing in between, rewrite BRAIN\.md/);
		assert.ok(rules.includes("Setup, Open PRs, Waiting Decides, Merged today and Lessons"), rules);
		assert.match(rules, /katy:tree-begin to katy:tree-end\) as it is, and add a line pointing to the archive from \(2\), saying it is local to this machine \(by host name\): archives stay on the machine that made them, never on the state ref/);
		assert.match(rules, /not archived, leave BRAIN\.md as it is/);
	}
	assert.match(WRAP_UP_RULES, /5\. Compact the brain[^]*6\. katy:state save --reason wrap-up/);
});

test("the threshold counts the brain's own lines: katy's tree block and braindump section don't push a compacted brain over it again", () => {
	const hero = findHero(makeHero(), { ...process.env, NOSEDIVE_HERO: "" });
	mkdirSync(hero.local, { recursive: true });
	const own = `${"- a line\n".repeat(BRAIN_COMPACT_LINES - 10)}`;
	const tree = `${TREE_BEGIN}\n${"- feat\n".repeat(30)}${TREE_END}\n`;
	const section = braindump(hero, [], { running: [], stopAt: "2026-12-16T10:00:00Z", safe: true, now: Date.now(), placed: { work: [], states: new Map() } });
	const text = `${tree}\n${own}\n${section}\n`;
	assert.ok(lineCount(text) > BRAIN_COMPACT_LINES, "past it in all");
	assert.equal(compactableLines(text), BRAIN_COMPACT_LINES - 10 + 3, "only its own lines, and the three blank lines around them");
	writeFileSync(brainFile(hero), text);
	assert.equal(archiveBrain(hero), null, "not archived: its own text is short");
	writeFileSync(brainFile(hero), `${text}${"- more\n".repeat(20)}`);
	assert.ok(archiveBrain(hero), "its own text past the threshold: archived");
});

test("an archive that fails is said in the post: brain not archived, not compacted, BRAIN.md left as it is", async () => {
	const w = await windingHero();
	await w.hook("agent-stop", sub("SubagentStop", "a1"));
	await w.hook("agent-stop", sub("SubagentStop", "a2"));
	writeFileSync(brainFile(w.hero), longBrain());
	// The archive folder can't be made: a file stands where it goes.
	mkdirSync(join(w.hero.local, "katy"), { recursive: true });
	writeFileSync(archiveDir(w.hero), "in the way\n");
	const stop = await w.set("stop");
	const wd = stop.presence.windDown;
	assert.equal(wd.state, "safe");
	assert.equal(wd.archive, null);
	const safe = safeIn(await w.inThread(wd.thread));
	assert.match(safe[0]!.text!, /\n\nBrain not archived: E[A-Z]+ on mkdir; not compacted\. Leave \.nosedive\/local\/BRAIN\.md as it is\.\n/);
	assert.doesNotMatch(safe[0]!.text!, /Compact the brain/);
	assert.ok(readFileSync(brainFile(w.hero), "utf8").startsWith(longBrain()), "BRAIN.md kept");
	assert.equal(readFileSync(archiveDir(w.hero), "utf8"), "in the way\n");
	// Wrap up says so too, and marks no archive.
	const said = wrapUpCompact(w.hero)()!;
	assert.equal(said.archive, undefined);
	assert.match(said.text, /^Brain not archived: E[A-Z]+ on mkdir; not compacted\./);
	w.h.done();
});

test("Wrap up for me compacts a long brain: archived before the Wrapping up message, which names it and asks for the rewrite", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	mkdirSync(hero.local, { recursive: true });
	writeFileSync(brainFile(hero), longBrain());
	let t = Date.parse("2026-12-16T09:00:00.000Z");
	const now = () => t;
	const channel = heroChannel(hero, now);
	const tick = () => breakTick(channel, { afterMs: 3_600_000, everyMs: 600_000 }, "s1", () => [], wrapUpCompact(hero, now));
	await channel.tell("go", { user: "test-pilot" });
	t += 61 * 60_000;
	await channel.tell("busy", { user: "test-pilot" });
	assert.equal((await tick()).step, "opened");
	const q = (await channel.items()).filter((item) => item.kind === "question").pop() as { id: string; options: { id: string; label: string }[] };
	await channel.answer(q.id, q.options.find((o) => o.label === "Wrap up for me")!.id, { user: "test-pilot" });
	assert.equal((await tick()).step, "wrap-up");
	assert.equal((await channel.pilotPresence()).by, BY_WRAP_UP);
	const archive = ".nosedive/local/katy/archive/hero-BRAIN-2026-12-16.md";
	assert.ok(readFileSync(join(dir, archive)).equals(readFileSync(brainFile(hero))), "archived byte for byte");
	const said = (await channel.events()).find((e) => e.kind === "message" && e.from === "katy" && e.breaktime?.step === "wrap-up") as { text: string; breaktime: { archive?: string } };
	assert.equal(said.breaktime.archive, archive);
	assert.match(said.text, /^Wrapping up for you: [^\n]*\n\nCompact the brain: past 200 lines of its own \(254 in all\), so katy archived it unchanged at \.nosedive\/local\/katy\/archive\/hero-BRAIN-2026-12-16\.md, a backstop, local to this machine/);
	assert.match(said.text, /2\. Runs katy:brain --archive/);
	// A short brain: no archive, no compaction asked.
	const short = findHero(makeHero(), { ...process.env, NOSEDIVE_HERO: "" });
	mkdirSync(short.local, { recursive: true });
	writeFileSync(brainFile(short), "# short\n");
	assert.equal(wrapUpCompact(short)(), null);
});
