import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pendingApprovals } from "../lib/katy/approvals.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero, heroChannel } from "../lib/katy/hero.ts";
import { appToken, makeHero, runHook } from "../lib/katy/test-hero.ts";
import { id52da67c0f695f6eb9c2b9cf7d231efb as permission } from "./id52da67c0f695f6eb9c2b9cf7d231efb.ts";

const call = (tool: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: "s1", hook_event_name: "PermissionRequest", tool_name: tool, tool_input: input, ...extra });
const katyDir = (hero: string) => heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir;
/** The first pending card, once the hook has made it. */
async function card(hero: string) {
	for (let i = 0; i < 200; i++) {
		const [one] = pendingApprovals(katyDir(hero));
		if (one) return one;
		await new Promise((ok) => setTimeout(ok, 25));
	}
	throw new Error("no card");
}
const answer = (lines: string[]) => (lines.length ? JSON.parse(lines.join("\n")).hookSpecificOutput : null);

test("hook permission", async () => {
	const hero = makeHero();
	// No app holding its katy:rpc: nothing, at once (the harness prompts).
	assert.deepEqual(await runHook(permission, hero, call("Bash", { command: "npm install left-pad" })), []);
	assert.deepEqual(await runHook(permission, hero, "{ not json"), []);
	appToken(hero, "brij");
	// An app that runs but never said it shows cards: nothing, at once.
	assert.deepEqual(await runHook(permission, hero, call("Bash", { command: "npm install left-pad" })), []);
	const slot = join(katyDir(hero), "rpc", "brij.json");
	writeFileSync(slot, JSON.stringify({ ...JSON.parse(readFileSync(slot, "utf8")), approvals: true }));
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: hero });

	// Allow in the app: the hook answers allow, and the card is gone.
	const pending = runHook(permission, hero, call("Bash", { command: "npm install left-pad", description: "Install a package" }, { cwd: hero }));
	const c = await card(hero);
	assert.deepEqual([c.tool, c.summary, c.command, c.askerShort, c.floor, c.grade, c.hint], ["Bash", "run `npm install left-pad`", "npm install left-pad", "KATY", null, null, "Install a package"]);
	await runCommand("approval-decide", { approval: c.id, outcome: "allow", pilot: "test-pilot", via: "brij" }, { cwd: hero });
	assert.deepEqual(answer(await pending), { hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
	assert.deepEqual(pendingApprovals(katyDir(hero)), []);

	// A subagent's call names the subagent; Deny answers deny with why.
	const sub = runHook(permission, hero, call("Write", { file_path: join(hero, "notes.md"), content: "x" }, { cwd: hero, agent_id: "a0b1c2d3e4", agent_type: "Explore" }));
	const s = await card(hero);
	assert.equal(s.summary, "write notes.md");
	assert.equal(s.askerShort, "a subagent of KATY");
	assert.match(s.asker, /Explore subagent \(a0b1c2d3\) of KATY/);
	await runCommand("approval-decide", { approval: s.id, outcome: "deny" }, { cwd: hero });
	const denied = answer(await sub);
	assert.equal(denied.decision.behavior, "deny");
	assert.match(denied.decision.message, /The pilot denied this in brij at \d\d:\d\d UTC\. Don't retry it/);

	// A hard floor is marked, graded high, and never allows itself.
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Risk grade**: on\n- **Auto-allow low after**: 1s\n");
	const floor = runHook(permission, hero, call("Bash", { command: "git push origin main" }, { cwd: hero }));
	const f = await card(hero);
	assert.deepEqual([f.floor, f.grade, f.autoAt], ["pushes to the trunk (main)", "high", null]);
	assert.match(f.hint, /^Hard floor: pushes to the trunk \(main\)\. Only you can allow it/);
	await runCommand("approval-decide", { approval: f.id, outcome: "deny" }, { cwd: hero });
	assert.equal(answer(await floor).decision.behavior, "deny");

	// A low-risk card allows itself once the pilot's Auto-allow low after passed, recorded for katy.
	const low = runHook(permission, hero, call("Bash", { command: "ls -la" }, { cwd: hero }));
	const l = await card(hero);
	assert.equal(l.grade, "low");
	assert.match(l.hint, /Low risk: it allows itself after 1 s unless you answer\./);
	assert.deepEqual(answer(await low), { hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
	const inbound = (await runCommand("wait", { session: "s1", timeout: 0 }, { cwd: hero })).inbound as Record<string, unknown>[];
	assert.ok(inbound.some((item) => item.kind === "approval" && item.approval === l.id && item.outcome === "allow"));
});
