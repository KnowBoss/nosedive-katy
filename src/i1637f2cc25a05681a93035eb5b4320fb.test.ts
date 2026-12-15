import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero, heroChannel } from "../lib/katy/hero.ts";
import { makeHero, runHook } from "../lib/katy/test-hero.ts";
import { i1637f2cc25a05681a93035eb5b4320fb as katyOnly } from "./i1637f2cc25a05681a93035eb5b4320fb.ts";

const call = (command: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: "/tmp", ...extra });
const out = async (hero: string, input: string) => {
	const lines = await runHook(katyOnly, hero, input);
	return lines.length ? JSON.parse(lines.join("\n")).hookSpecificOutput : null;
};
const recommend = "KATY_SESSION=s1 npx -y nosedive@dev katy:approval-recommend s1 01a27aba-0000-7000-8000-000000000000 approve \"Reads the log.\"";

test("hook katy-only [--for <command>]", async () => {
	const hero = makeHero();
	// A subagent's call (it carries agent_id) to recommend on a card: denied, katy connected or not, in any session.
	for (const extra of [{ agent_id: "a-sub" }, { agent_id: "a-sub", session_id: "s2" }]) {
		const denied = await out(hero, call(recommend, extra));
		assert.equal(denied.hookEventName, "PreToolUse");
		assert.equal(denied.permissionDecision, "deny");
		assert.match(denied.permissionDecisionReason, /^katy: only katy's own session recommends on an approval card, never a subagent/);
	}
	assert.equal((await out(hero, call(`echo go; ${recommend}`, { agent_id: "a-sub" }))).permissionDecision, "deny", "inside a longer command too");
	// The session's own call (no agent_id): nothing, so katy recommends.
	assert.equal(await out(hero, call(recommend)), null);
	// Each call it sees leaves a mark on the card it names, so the card can say who recommended: the session's own
	// (agentId null) or a subagent's, whose later call, however it gets past this hook, is then marked unverified.
	const marks = join(heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir, "approvals", "marks");
	const seen = readdirSync(marks).map((name) => JSON.parse(readFileSync(join(marks, name), "utf8")) as { session: string; agentId: string | null });
	assert.ok(readdirSync(marks).every((name) => name.startsWith("01a27aba-0000-7000-8000-000000000000.")));
	assert.deepEqual(seen.map((mark) => mark.agentId).sort(), [null, "a-sub", "a-sub", "a-sub"].sort());

	// katy:wait and katy:inbox: a subagent of katy's own session is denied; with no claim, or in another session, nothing.
	const wait = "npx -y nosedive@dev katy:wait s1 --timeout 110";
	const inbox = "npx -y nosedive@dev katy:inbox s1 --format text";
	assert.equal(await out(hero, call(wait, { agent_id: "a-sub" })), null, "no katy claim: nothing");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	for (const [command, name] of [[wait, "wait"], [inbox, "inbox"]] as const) {
		const denied = await out(hero, call(command, { agent_id: "a-sub" }));
		assert.equal(denied.permissionDecision, "deny", command);
		assert.match(denied.permissionDecisionReason, new RegExp(`^katy: katy:${name} hands over katy's own inbound .* never a subagent\\.$`));
		assert.equal(await out(hero, call(command)), null, `katy's own ${name}: nothing`);
		assert.equal(await out(hero, call(command, { agent_id: "a-sub", session_id: "s2" })), null, `another session's subagent ${name}: nothing`);
	}

	// Anything else: nothing. Another command, another tool, no command, bad JSON.
	assert.equal(await out(hero, call("npx -y nosedive@dev katy:agent ada-voss --worktree /tmp/x", { agent_id: "a-sub" })), null);
	assert.equal(await out(hero, call("npx -y nosedive@dev katy:waiting s1", { agent_id: "a-sub" })), null, "a word that only starts like it");
	assert.equal(await out(hero, call(recommend, { agent_id: "a-sub", tool_name: "Read" })), null);
	assert.equal(await out(hero, JSON.stringify({ session_id: "s1", tool_name: "Bash", agent_id: "a-sub", tool_input: {} })), null);
	assert.equal(await out(hero, "{ not json"), null);
});
