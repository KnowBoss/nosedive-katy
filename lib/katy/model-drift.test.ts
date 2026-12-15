import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { latestModel } from "./hooks.ts";
import { makeHero, startApp } from "./test-hero.ts";
import { drifted, modelView, workingModel } from "./tested-setups.ts";

// Goal katy-model-drift: katy's Claude Code hooks read the model the session's transcript shows, record it on the claim,
// warn the pilot once when it differs from the self-reported one, and judge the setup by it.

type Line = Record<string, any>;
const log = (hero: string): Line[] => {
	try {
		return readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	} catch {
		return [];
	}
};
const warnings = (hero: string) => log(hero).filter((event) => event.kind === "message" && event.from === "katy" && event.title === "Model changed");
const claim = (hero: string): Line => JSON.parse(readFileSync(join(hero, ".nosedive", "local", "katy", "claim.json"), "utf8"));

const user = (uuid: string, text: string): Line => ({ type: "user", uuid, message: { role: "user", content: text } });
const assistant = (uuid: string, model: string, extra: Line = {}): Line => ({ type: "assistant", uuid, ...extra, message: { role: "assistant", model, content: [{ type: "text", text: `reply ${uuid}` }] } });

/** A session's transcript, written as Claude Code writes it, and its two chat hooks run on it. */
function session(hero: string, env: { cwd: string; env?: NodeJS.ProcessEnv }, id = "s1") {
	const entries: Line[] = [];
	const path = join(hero, `${id}.jsonl`);
	const write = () => writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
	let turn = 0;
	/** One turn: the pilot's prompt (UserPromptSubmit), then the reply on `model` (Stop). */
	const turnOn = async (model: string): Promise<{ prompt: Line; stop: Line }> => {
		write();
		const prompt = await runCommand("hook", { step: "user-prompt", input: JSON.stringify({ session_id: id, prompt: `turn ${++turn}`, transcript_path: path, hook_event_name: "UserPromptSubmit" }) }, env);
		entries.push(user(`u${turn}`, `turn ${turn}`), assistant(`a${turn}`, model));
		write();
		const stop = await runCommand("hook", { step: "stop", input: JSON.stringify({ session_id: id, transcript_path: path, hook_event_name: "Stop", stop_hook_active: false }) }, env);
		return { prompt, stop };
	};
	return { path, entries, turnOn };
}

test("latestModel: the latest main-chain assistant entry's model, never a subagent's or Claude Code's synthetic one", () => {
	const hero = makeHero();
	const path = join(hero, "t.jsonl");
	writeFileSync(path, [
		assistant("a1", "claude-opus-5-5"),
		user("u2", "next"),
		assistant("a2", "claude-sonnet-5"),
		assistant("a3", "claude-haiku-5", { isSidechain: true }),
		assistant("a4", "<synthetic>"),
		{ type: "user", uuid: "r", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "\"assistant\" \"model\"" }] } },
	].map((entry) => JSON.stringify(entry)).join("\n") + "\nnot json\n");
	assert.equal(latestModel(path), "claude-sonnet-5");
	assert.equal(latestModel(join(hero, "missing.jsonl")), null);
	assert.equal(latestModel(null), null);
	writeFileSync(path, `${JSON.stringify(user("u1", "only a prompt"))}\n`);
	assert.equal(latestModel(path), null);
});

test("the working model: observed wins over self-reported; a drift needs both known and different", () => {
	assert.equal(drifted("claude-opus-5-5", "Opus 5.5"), false, "matched loosely, as the tested setups are");
	assert.equal(drifted("claude-opus-5-5", "claude-sonnet-5"), true);
	assert.equal(drifted("", "claude-sonnet-5"), false, "nothing said, nothing to differ from");
	assert.equal(workingModel({ model: "claude-opus-5-5" }), "claude-opus-5-5");
	assert.equal(workingModel({ model: "claude-opus-5-5", observed: { model: "claude-sonnet-5", at: "x" } }), "claude-sonnet-5");
	assert.equal(modelView(null), null);
	assert.deepEqual(modelView({ harness: "codex", model: "gpt-5.5" }), { harness: "codex", claimed: "gpt-5.5", observed: null, observedAt: null, working: "gpt-5.5", source: "self-reported", drift: false, warning: null });
});

test("an unchanged model: recorded on the claim with its time, no warning; status shows it observed", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const before = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([before.source, before.working, before.observed], ["self-reported", "claude-opus-5-5", null], "nothing observed yet: the session's word");
	const s = session(hero, env);
	for (let i = 0; i < 3; i++) await s.turnOn("claude-opus-5-5");
	assert.equal(warnings(hero).length, 0);
	assert.equal(claim(hero).observed.model, "claude-opus-5-5");
	assert.ok(Date.parse(claim(hero).observed.at) > 0, "when it was seen");
	const view = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([view.source, view.working, view.claimed, view.drift, view.warning], ["observed", "claude-opus-5-5", "claude-opus-5-5", false, null]);
});

test("a model that changes mid-session: exactly one warning naming both, the untested-setup gate, and a switch back clears it with no new ask", async () => {
	const hero = makeHero();
	const clone = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const s = session(hero, env);
	await s.turnOn("claude-opus-5-5");
	// The pilot switches models: the next prompt's hook still sees the old turn, the Stop after it the new one.
	const switched = await s.turnOn("claude-sonnet-5");
	assert.equal(switched.prompt.model?.drift, false, "the prompt's hook reads the turn before the switch");
	assert.deepEqual([switched.stop.model.observed, switched.stop.model.claimed, switched.stop.model.drift, typeof switched.stop.model.warned], ["claude-sonnet-5", "claude-opus-5-5", true, "string"]);
	await s.turnOn("claude-sonnet-5");
	await s.turnOn("claude-sonnet-5");
	const told = warnings(hero);
	assert.equal(told.length, 1, "one warning for the drift, however many turns run on it");
	assert.match(told[0]!.text, /now runs on claude-sonnet-5, not claude-opus-5-5/);
	assert.match(told[0]!.text, /hasn't been tested on claude-code with claude-sonnet-5/);
	assert.equal(told[0]!.attention, "look");

	// The setup changed: an untested model gets the hard ask before any publishing command.
	const view = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([view.working, view.source, view.drift, view.warning], ["claude-sonnet-5", "observed", true, told[0]!.id]);
	const refused = await runCommand("agent", { name: "ada-stone", worktree: clone }, env).catch((e) => e);
	assert.deepEqual([refused.code, refused.status], ["untested-setup", 423]);
	assert.match(refused.message, /claude-sonnet-5 is the model katy's hooks saw this session run on \(it said claude-opus-5-5\)/);
	assert.equal((await runCommand("push", {}, env).catch((e) => e)).code, "untested-setup");
	const shown = (await runCommand("setup", { session: "s1" }, env)).setup as Line;
	assert.deepEqual([shown.status, shown.model, shown.pending], ["untested", "claude-sonnet-5", true]);

	// A switch back: the warning clears, nothing new is said or asked, and the tested setup publishes again.
	await s.turnOn("claude-opus-5-5");
	assert.equal(warnings(hero).length, 1, "no new message");
	assert.equal(log(hero).filter((event) => event.kind === "question").length, 0, "no new ask");
	const back = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([back.working, back.drift, back.warning], ["claude-opus-5-5", false, null]);
	assert.equal(claim(hero).observed.warning, undefined);
	assert.equal((await runCommand("agent", { name: "ada-stone", worktree: clone }, env)).agent, "ada-stone");

	// Toggling back and forth never posts again for a model already told; its first message is the warning again.
	for (const model of ["claude-sonnet-5", "claude-opus-5-5", "claude-sonnet-5", "claude-opus-5-5", "claude-sonnet-5"]) await s.turnOn(model);
	assert.equal(warnings(hero).length, 1, "one message per model per session, never one per switch");
	assert.equal(((await runCommand("status", {}, env)).model as Line).warning, told[0]!.id);
	// A third model is told once, for itself.
	await s.turnOn("claude-haiku-5");
	await s.turnOn("claude-sonnet-5");
	await s.turnOn("claude-haiku-5");
	const third = warnings(hero);
	assert.equal(third.length, 2);
	assert.match(third[1]!.text, /now runs on claude-haiku-5, not claude-opus-5-5/);
});

test("a claim with no model (connected before --model): an untested observed model is refused with one notice; a tested one says nothing", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code" }, env);
	assert.equal(((await runCommand("setup", { session: "s1" }, env)).setup as Line).status, "unknown", "nothing observed yet: the session is asked, nothing refused");
	const s = session(hero, env);
	await s.turnOn("claude-opus-5-5");
	assert.equal(warnings(hero).length, 0, "a tested observed model needs no notice");
	assert.equal(((await runCommand("setup", { session: "s1" }, env)).setup as Line).status, "tested");
	await s.turnOn("claude-sonnet-5");
	await s.turnOn("claude-sonnet-5");
	const told = warnings(hero);
	assert.equal(told.length, 1, "the gate shuts with a notice, never silently");
	assert.match(told[0]!.text, /runs on claude-sonnet-5 .*connected without saying its model.*hasn't been tested on claude-code with claude-sonnet-5/);
	assert.equal((await runCommand("push", {}, env).catch((e) => e)).code, "untested-setup");
	const view = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([view.claimed, view.working, view.drift, view.warning], [null, "claude-sonnet-5", false, told[0]!.id]);
	await s.turnOn("claude-opus-5-5");
	assert.equal(((await runCommand("status", {}, env)).model as Line).warning, null, "a tested model clears it");
	assert.equal(warnings(hero).length, 1);
});

test("the Agent call's hook observes too: a switch in this turn is judged before its subagent starts", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const s = session(hero, env);
	await s.turnOn("claude-opus-5-5");
	// The pilot switches models; the next turn's prompt hook still sees the old one, then the new model calls Agent.
	s.entries.push(user("u9", "go"), { type: "assistant", uuid: "a9", message: { role: "assistant", model: "claude-sonnet-5", content: [{ type: "tool_use", id: "toolu_9", name: "Agent", input: { description: "work", prompt: "do it", subagent_type: "general-purpose" } }] } });
	writeFileSync(s.path, s.entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
	const start = await runCommand("hook", { step: "agent-start", input: JSON.stringify({ session_id: "s1", transcript_path: s.path, hook_event_name: "PreToolUse", tool_name: "Agent", tool_use_id: "toolu_9", tool_input: { description: "work", prompt: "do it", subagent_type: "general-purpose" } }) }, env);
	assert.equal(start.why, "untested-setup", "the subagent waits for the pilot's yes");
	assert.match(String(start.printed), /"permissionDecision":"deny"/);
	assert.equal(warnings(hero).length, 1);
	assert.equal(claim(hero).observed.model, "claude-sonnet-5");
});

test("the pilot's yes holds for the observed model; a reconnect saying it ends the drift", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const s = session(hero, env);
	await s.turnOn("claude-sonnet-5");
	assert.equal(warnings(hero).length, 1);
	const yes = await runCommand("setup", { session: "s1", confirm: true }, env);
	assert.deepEqual([yes.recorded, (yes.setup as Line).confirmed.model, (yes.setup as Line).pending], [true, "claude-sonnet-5", false]);
	assert.equal((await runCommand("push", {}, env).catch((e) => e)).code === "untested-setup", false, "the yes lifts the gate");
	// The session reconnects saying the model it really runs on: no drift, the warning gone, the yes kept.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-sonnet-5" }, env);
	const view = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([view.claimed, view.observed, view.drift, view.warning], ["claude-sonnet-5", "claude-sonnet-5", false, null]);
	assert.equal(((await runCommand("setup", { session: "s1" }, env)).setup as Line).pending, false);
	await s.turnOn("claude-sonnet-5");
	assert.equal(warnings(hero).length, 1);
});

test("hook mode too; another session's transcript, or none, records nothing", async () => {
	const hero = makeHero();
	startApp(hero);
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, env);
	const other = session(hero, env, "s2");
	await other.turnOn("claude-sonnet-5");
	assert.equal(claim(hero).observed, undefined, "a subagent's or another window's session is not katy's");
	const none = await runCommand("hook", { step: "stop", input: JSON.stringify({ session_id: "s1", hook_event_name: "Stop" }) }, env);
	assert.equal(none.model, undefined, "no transcript: nothing observed, and the hook still answers");
	const s = session(hero, env);
	const result = await s.turnOn("claude-sonnet-5");
	assert.equal(result.stop.why, "hook-mode", "the chat log stays chat mode's");
	assert.equal(result.stop.model.drift, true, "but the model is observed in hook mode");
	assert.equal(warnings(hero).length, 1);
});

// Reconnects, as the code stands: a same-session reconnect keeps what the hooks observed, so the working model stays the
// observed one whatever --model says. (A reconnect without --model also keeps the claimed model: katy issue #138 may
// change that; these tests pin today's behaviour.)

test("a same-session reconnect without --model keeps the claimed and the observed model: the drift, its warning and the gate stand, and nothing new is posted", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const s = session(hero, env);
	await s.turnOn("claude-sonnet-5");
	const told = warnings(hero);
	assert.equal(told.length, 1);
	const messages = () => log(hero).filter((event) => event.kind === "message").length;
	const before = messages();

	const again = await runCommand("connect", { session: "s1", harness: "claude-code" }, env);
	assert.equal(again.reconnected, true);
	assert.equal(again.model, "claude-opus-5-5", "the claimed model is carried forward");
	const setup = again.setup as Line;
	assert.deepEqual([setup.status, setup.model, setup.pending], ["untested", "claude-sonnet-5", true], "judged by the observed model");
	const view = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([view.claimed, view.observed, view.working, view.source, view.drift, view.warning], ["claude-opus-5-5", "claude-sonnet-5", "claude-sonnet-5", "observed", true, told[0]!.id]);
	assert.equal((await runCommand("push", {}, env).catch((e) => e)).code, "untested-setup");
	assert.equal(warnings(hero).length, 1, "the reconnect posts no notice");
	assert.equal(messages(), before, "nor any message");

	// The next Stop on the same model posts nothing more: the model was told already.
	await s.turnOn("claude-sonnet-5");
	assert.equal(warnings(hero).length, 1);
});

test("a same-session reconnect naming another model keeps the drift; naming the observed one ends it and keeps the models told", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const s = session(hero, env);
	await s.turnOn("claude-sonnet-5");
	const told = warnings(hero);

	// A third model said: the observed one still wins, the drift and its warning stand.
	const third = await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-haiku-5" }, env);
	assert.equal(third.model, "claude-haiku-5");
	assert.equal((third.setup as Line).model, "claude-sonnet-5");
	let view = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([view.claimed, view.working, view.drift, view.warning], ["claude-haiku-5", "claude-sonnet-5", true, told[0]!.id]);

	// The observed model said: no drift, the warning cleared, the models told kept.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-sonnet-5" }, env);
	view = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([view.claimed, view.working, view.drift, view.warning], ["claude-sonnet-5", "claude-sonnet-5", false, null]);
	assert.equal(claim(hero).observed.model, "claude-sonnet-5");
	assert.deepEqual(Object.values(claim(hero).observed.warned), [told[0]!.id], "sonnet stays told");
	assert.equal(warnings(hero).length, 1, "no reconnect posts a notice");

	// Back on the model it first claimed: a drift from the new claim, told once.
	await s.turnOn("claude-opus-5-5");
	const now = warnings(hero);
	assert.equal(now.length, 2);
	assert.match(now[1]!.text, /now runs on claude-opus-5-5, not claude-sonnet-5/);
});

test("the pilot's yes on a reconnect: kept while the working model stays, dropped when it changes", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	// Observed: the yes is for the observed model, and a reconnect saying anything keeps it, as the working model stays.
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const s = session(hero, env);
	await s.turnOn("claude-sonnet-5");
	await runCommand("setup", { session: "s1", confirm: true }, env);
	for (const model of [undefined, "claude-haiku-5", "claude-opus-5-5"]) {
		const again = await runCommand("connect", { session: "s1", harness: "claude-code", ...(model ? { model } : {}) }, env);
		const setup = again.setup as Line;
		assert.deepEqual([setup.model, setup.pending, setup.confirmed?.model], ["claude-sonnet-5", false, "claude-sonnet-5"], String(model));
		assert.notEqual((await runCommand("push", {}, env).catch((e) => e)).code, "untested-setup", String(model));
	}

	// Nothing observed: the working model is the one said, so a reconnect saying another one drops the yes for good.
	const other = makeHero();
	const otherEnv = { cwd: other };
	await runCommand("connect", { session: "s2", harness: "claude-code", model: "claude-sonnet-5" }, otherEnv);
	await runCommand("setup", { session: "s2", confirm: true }, otherEnv);
	assert.equal(((await runCommand("connect", { session: "s2", harness: "claude-code" }, otherEnv)).setup as Line).pending, false, "no --model: the said model and the yes stay");
	assert.equal(((await runCommand("connect", { session: "s2", harness: "claude-code", model: "claude-haiku-5" }, otherEnv)).setup as Line).pending, true);
	assert.equal(((await runCommand("connect", { session: "s2", harness: "claude-code", model: "claude-sonnet-5" }, otherEnv)).setup as Line).pending, true, "a dropped yes doesn't come back");
	assert.equal((await runCommand("push", {}, otherEnv).catch((e) => e)).code, "untested-setup");
});

test("another session's take-over starts with nothing observed; the old session's hooks record nothing", async () => {
	const hero = makeHero();
	const env = { cwd: hero };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	const s = session(hero, env);
	await s.turnOn("claude-sonnet-5");
	assert.equal(warnings(hero).length, 1);
	const taken = await runCommand("connect", { session: "s2", harness: "claude-code", model: "claude-opus-5-5", "take-over": true }, env);
	assert.deepEqual([taken.reconnected, taken.tookOver, (taken.setup as Line).status], [false, "s1", "tested"]);
	const view = (await runCommand("status", {}, env)).model as Line;
	assert.deepEqual([view.claimed, view.observed, view.working, view.source, view.drift, view.warning], ["claude-opus-5-5", null, "claude-opus-5-5", "self-reported", false, null]);
	assert.equal(claim(hero).observed, undefined);
	await s.turnOn("claude-sonnet-5");
	assert.equal(claim(hero).observed, undefined, "s1 is no longer katy");
	assert.equal(warnings(hero).length, 1);
});
