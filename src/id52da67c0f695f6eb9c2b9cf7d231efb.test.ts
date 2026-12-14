import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pendingApprovals } from "../lib/katy/approvals.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero, heroChannel } from "../lib/katy/hero.ts";
import { cardApp, makeHero, runHook } from "../lib/katy/test-hero.ts";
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
	// No app: nothing, at once (the harness prompts).
	assert.deepEqual(await runHook(permission, hero, call("Bash", { command: "npm install left-pad" })), []);
	assert.deepEqual(await runHook(permission, hero, "{ not json"), []);
	// An app that runs but shows no page: nothing, at once.
	cardApp(hero, "brij", { approvals: false });
	assert.deepEqual(await runHook(permission, hero, call("Bash", { command: "npm install left-pad" })), []);
	// A running app with a page open, whose rpc holds the signing key.
	const app = cardApp(hero, "brij");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: hero });
	const rpc = { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: app };

	// Allow in the app: the hook answers allow, and the card is gone.
	const pending = runHook(permission, hero, call("Bash", { command: "npm install left-pad", description: "Install a package" }, { cwd: hero }));
	const c = await card(hero);
	assert.deepEqual([c.tool, c.summary, c.command, c.askerShort, c.floor, c.grade, c.via, c.appKey === app.publicKey], ["Bash", "run `npm install left-pad`", "npm install left-pad", "KATY", null, null, "hook", true]);
	assert.equal(c.hint, "The agent says: Install a package");
	await runCommand("approval-decide", { approval: c.id, outcome: "allow", pilot: "test-pilot", via: "brij" }, rpc);
	assert.deepEqual(answer(await pending), { hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
	assert.deepEqual(pendingApprovals(katyDir(hero)), []);

	// A subagent's call names the subagent; Deny answers deny with why.
	const sub = runHook(permission, hero, call("Write", { file_path: join(hero, "notes.md"), content: "x" }, { cwd: hero, agent_id: "a0b1c2d3e4", agent_type: "Explore" }));
	const s = await card(hero);
	assert.equal(s.summary, "write notes.md");
	assert.equal(s.askerShort, "a subagent of KATY");
	assert.match(s.asker, /Explore subagent \(a0b1c2d3\) of KATY/);
	await runCommand("approval-decide", { approval: s.id, outcome: "deny" }, rpc);
	const denied = answer(await sub);
	assert.equal(denied.decision.behavior, "deny");
	assert.match(denied.decision.message, /The pilot denied this in brij at \d\d:\d\d UTC\. Don't retry it/);

	// A card file edited to say allow (no signature) is no answer: the hook keeps waiting, then the harness prompts.
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Approve wait**: 5s\n");
	const forged = runHook(permission, hero, call("Bash", { command: "rm -rf /srv/data" }, { cwd: hero }));
	const f0 = await card(hero);
	const file = join(katyDir(hero), "approvals", `${f0.id}.json`);
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), state: "allow", by: "pilot" }));
	assert.deepEqual(await forged, [], "no answer: nothing printed, the harness prompts");

	// A hard floor is marked, graded high, and never allows itself.
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Risk grade**: on\n- **Auto-allow low after**: 1s\n");
	const floor = runHook(permission, hero, call("Bash", { command: "git push origin main" }, { cwd: hero }));
	const f = await card(hero);
	assert.deepEqual([f.floor, f.grade, f.autoAt], ["pushes to the trunk (main)", "high", null]);
	assert.match(f.hint, /^Hard floor: pushes to the trunk \(main\)\. Only you can allow it/);
	await runCommand("approval-decide", { approval: f.id, outcome: "deny" }, rpc);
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
