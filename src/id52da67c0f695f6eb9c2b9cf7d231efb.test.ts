import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pendingApprovals } from "../lib/katy/approvals.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero, heroChannel } from "../lib/katy/hero.ts";
import { cardApp, makeHero, runHook, tempDir } from "../lib/katy/test-hero.ts";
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
	// The pilot's user settings, for the ask rules a card shows: none here.
	const userDir = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = tempDir("katy-user-claude-");
	// No app: nothing, at once (the harness prompts).
	assert.deepEqual(await runHook(permission, hero, call("Bash", { command: "npm install left-pad" })), []);
	assert.deepEqual(await runHook(permission, hero, "{ not json"), []);
	// An app that runs but shows no page: nothing, at once.
	cardApp(hero, "brij", { approvals: false });
	assert.deepEqual(await runHook(permission, hero, call("Bash", { command: "npm install left-pad" })), []);
	// Any other app, fully set up and named to sort first: nothing, at once. Only brij is the approver.
	cardApp(hero, "aaa");
	assert.deepEqual(await runHook(permission, hero, call("Bash", { command: "npm install left-pad" })), []);
	assert.deepEqual(pendingApprovals(katyDir(hero)), [], "no card for it to show");
	// A running app with a page open, whose rpc holds the signing key.
	const app = cardApp(hero, "brij");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: hero });
	const rpc = { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: app };

	// Allow in the app: the hook answers allow, and the card is gone.
	const pending = runHook(permission, hero, call("Bash", { command: "npm install left-pad", description: "Install a package" }, { cwd: hero }));
	const c = await card(hero);
	assert.deepEqual([c.tool, c.summary, c.command, c.askerShort, c.askRule, c.grade, c.via, c.appKey === app.publicKey], ["Bash", "run `npm install left-pad`", "npm install left-pad", "KATY", null, null, "hook", true]);
	assert.equal(c.hint, "The agent says: Install a package");
	// katy's next wait is handed the card (katy-rpc 1.26.48), naming who asks (here katy's own session), for its recommendation.
	const handed = (await runCommand("wait", { session: "s1", timeout: 0 }, { cwd: hero })).inbound as Record<string, unknown>[];
	assert.ok(handed.some((item) => item.kind === "approval-request" && item.approval === c.id && item.askerKind === "katy" && item.askerShort === "KATY" && item.command === "npm install left-pad"), JSON.stringify(handed));
	assert.equal(c.recommendation, null, "no recommendation until katy gives one");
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

	// A card file edited to say allow (no signature) is no answer: the hook keeps waiting, and at its expiry denies
	// (katy-rpc 1.28.19: never the terminal), telling the agent to stop and report, the ask kept as a Decide.
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Approve wait**: 5s\n");
	const forged = runHook(permission, hero, call("Bash", { command: "rm -rf /srv/data" }, { cwd: hero }));
	const f0 = await card(hero);
	const file = join(katyDir(hero), "approvals", `${f0.id}.json`);
	writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), state: "allow", by: "pilot" }));
	const ranOut = answer(await forged);
	assert.equal(ranOut.decision.behavior, "deny", "no answer: never allowed");
	assert.match(ranOut.decision.message, /^The pilot hasn't answered this yet .*stop at a safe point and report.*Katy has kept your ask/);
	const kept = (await heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).events()).filter((e) => e.kind === "question" && e.approval?.card === f0.id);
	assert.equal(kept.length, 1, "the ask is a Decide");

	// A call the pilot's ask rule matches is carded like any other, and says which rule it matches.
	mkdirSync(join(hero, ".claude"), { recursive: true });
	writeFileSync(join(hero, ".claude", "settings.json"), JSON.stringify({ permissions: { ask: ["Bash(git push:*)", "Bash(cat:*)"] } }));
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Risk grade**: on\n");
	const asked = runHook(permission, hero, call("Bash", { command: "cat notes.md" }, { cwd: hero }));
	const r = await card(hero);
	assert.deepEqual([r.askRule, r.grade], ["Bash(cat:*)", "low"]);
	assert.match(r.hint, /^Matches your ask rule Bash\(cat:\*\)\./);
	await runCommand("approval-decide", { approval: r.id, outcome: "deny" }, rpc);
	assert.equal(answer(await asked).decision.behavior, "deny");

	// brij goes (its last page closes) while a card waits: the hook falls back to the terminal at once.
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Approve wait**: 60s\n");
	const started = Date.now();
	const orphan = runHook(permission, hero, call("Bash", { command: "npm ci" }, { cwd: hero }));
	const o = await card(hero);
	cardApp(hero, "brij", { approvals: false });
	assert.deepEqual(await orphan, [], "nothing printed: the harness prompts");
	assert.ok(Date.now() - started < 20_000, "within seconds, not at its expiry");
	assert.equal(JSON.parse(readFileSync(join(katyDir(hero), "approvals", `${o.id}.json`), "utf8")).by, "app-gone");
	const back = cardApp(hero, "brij");
	rpc.approvalSigner = back;
	// Even with an old Auto-allow low after setting, a low-risk card never allows itself: the grade is a label, and with no
	// answer from the pilot the hook denies at its expiry (katy-rpc 1.28.19): never an allow.
	writeFileSync(join(hero, ".nosedive", "local", "KATY.md"), "- **Approve wait**: 5s\n- **Risk grade**: on\n- **Auto-allow low after**: 1s\n");
	const low = runHook(permission, hero, call("Bash", { command: "ls -la" }, { cwd: hero }));
	const l = await card(hero);
	assert.equal(l.grade, "low");
	assert.doesNotMatch(l.hint, /allows itself/);
	assert.equal(answer(await low).decision.behavior, "deny", "no allow without the pilot");
	assert.equal(JSON.parse(readFileSync(join(katyDir(hero), "approvals", `${l.id}.json`), "utf8")).by, "timeout");
	const inbound = (await runCommand("wait", { session: "s1", timeout: 0 }, { cwd: hero })).inbound as Record<string, unknown>[];
	assert.ok(!inbound.some((item) => item.kind === "approval" && item.approval === l.id && item.outcome === "allow"), "no allow recorded for katy");
	if (userDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
	else process.env.CLAUDE_CONFIG_DIR = userDir;
});
