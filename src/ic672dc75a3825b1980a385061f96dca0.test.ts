import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { grantsDir } from "../lib/katy/grants.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero, heroChannel } from "../lib/katy/hero.ts";
import { cardApp, hookedHero, runHook } from "../lib/katy/test-hero.ts";
import { ic672dc75a3825b1980a385061f96dca0 as grantHook } from "./ic672dc75a3825b1980a385061f96dca0.ts";

const PUSH = "git push origin HEAD:refs/heads/main";
const katyDir = (hero: string) => heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" })).dir;
const bash = (command: string, cwd: string, extra: Record<string, unknown> = {}) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd, ...extra });
const decision = (lines: string[]) => (lines.length ? JSON.parse(lines.join("\n")).hookSpecificOutput : null);

test("hook grant: the pilot's click on a granting option allows that exact call once; nothing else is allowed", async () => {
	const { hero, wait } = await hookedHero();
	const app = cardApp(hero, "brij");
	const rpc = { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: app };
	// No grant: nothing, so the harness decides.
	assert.deepEqual(await runHook(grantHook, hero, bash(PUSH, hero)), []);
	// katy asks; the push option carries a grant of the exact command, shown in the question's text.
	const asked = await runCommand("ask", { session: "s1", question: "Push the effort to main?", options: ["Push", "Hold"], "grant:": { "1": PUSH }, "grant-cwd": hero }, { cwd: hero });
	const push = (asked.options as { id: string; label: string; grant?: unknown }[])[0]!;
	assert.deepEqual(push.grant, { tool: "Bash", command: PUSH, cwd: hero });
	const item = ((await runCommand("thread", {}, { cwd: hero })).items as Record<string, any>[]).find((one) => one.id === asked.id)!;
	assert.match(item.text, new RegExp(`"Push" lets katy run this once, within 5 minutes, past auto mode's classifier: \`${PUSH}\` in ${hero.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
	// Still nothing before the pilot answers.
	assert.deepEqual(await runHook(grantHook, hero, bash(PUSH, hero)), []);
	// The pilot clicks Push in brij: brij's rpc signs a grant, and katy hears it on the answer.
	const answered = await runCommand("answer", { question: asked.id, option: push.id, pilot: "test-pilot", via: "brij" }, rpc);
	const grant = answered.grant as { id: string; command: string; cwd: string; expiresAt: string };
	assert.deepEqual([grant.command, grant.cwd], [PUSH, hero]);
	const heard = (await wait()).find((one) => one.kind === "answer" && one.question === asked.id)!;
	assert.equal(heard.grant.id, grant.id);
	// Another command, another directory, another session: nothing.
	assert.deepEqual(await runHook(grantHook, hero, bash(`${PUSH} --force`, hero)), []);
	assert.deepEqual(await runHook(grantHook, hero, bash(PUSH, join(hero, "kb"))), []);
	assert.deepEqual(await runHook(grantHook, hero, bash(PUSH, hero, { session_id: "s2" })), []);
	// The exact call: allow, with no changed input; then the grant is spent and a replay gets nothing.
	const allowed = decision(await runHook(grantHook, hero, bash(PUSH, hero)));
	assert.equal(allowed.hookEventName, "PreToolUse");
	assert.equal(allowed.permissionDecision, "allow");
	assert.equal(allowed.updatedInput, undefined);
	assert.match(allowed.permissionDecisionReason, /the pilot granted this exact command in brij \(test-pilot\) at \d\d:\d\d UTC, for one use/);
	assert.deepEqual(await runHook(grantHook, hero, bash(PUSH, hero)), [], "a replay is refused");
	assert.deepEqual(readdirSync(grantsDir(katyDir(hero))).filter((name) => name.endsWith(".json")), []);
	// Bad input: nothing.
	assert.deepEqual(await runHook(grantHook, hero, "{ not json"), []);
});

test("hook grant: an answer from anything but brij's own qualified rpc makes no grant, and a planted grant file allows nothing", async () => {
	const { hero } = await hookedHero();
	const app = cardApp(hero, "brij");
	const ask = async () => {
		const asked = await runCommand("ask", { session: "s1", question: "Merge PR 12?", options: ["Merge", "Hold"], "grant:": { "1": "gh pr merge 12 --squash" } }, { cwd: hero });
		return { id: asked.id as string, option: (asked.options as { id: string }[])[0]!.id };
	};
	// The CLI, or another app's rpc, answers, but makes no grant (grant: null).
	const viaCli = await ask();
	const cli = await runCommand("answer", { question: viaCli.id, option: viaCli.option, pilot: "test-pilot" }, { cwd: hero });
	assert.equal(cli.grant, null);
	cardApp(hero, "helm");
	const viaOther = await ask();
	const other = await runCommand("answer", { question: viaOther.id, option: viaOther.option, pilot: "test-pilot" }, { cwd: hero, writer: { rpc: { app: "helm" } }, approvalSigner: app });
	assert.equal(other.grant, null);
	// An option without a grant reports none at all.
	const plain = await runCommand("ask", { session: "s1", question: "Tea?", options: ["Yes"] }, { cwd: hero });
	const tea = await runCommand("answer", { question: plain.id, option: (plain.options as { id: string }[])[0]!.id, pilot: "test-pilot" }, { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: app });
	assert.equal("grant" in tea, false);
	// A grant file written by hand (unsigned) allows nothing.
	const dir = grantsDir(katyDir(hero));
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "01a27a00-0000-7000-8000-00000000beef.json"), JSON.stringify({ id: "01a27a00-0000-7000-8000-00000000beef", tool: "Bash", command: "gh pr merge 12 --squash", cwd: hero, session: "s1", expiresAt: new Date(Date.now() + 60_000).toISOString(), sig: "" }));
	assert.deepEqual(await runHook(grantHook, hero, bash("gh pr merge 12 --squash", hero)), []);
	// brij's rpc gone (its slot names no live key): even a real grant allows nothing.
	const real = await ask();
	const made = await runCommand("answer", { question: real.id, option: real.option, pilot: "test-pilot" }, { cwd: hero, writer: { rpc: { app: "brij" } }, approvalSigner: app });
	assert.ok(made.grant);
	cardApp(hero, "brij");
	assert.deepEqual(await runHook(grantHook, hero, bash("gh pr merge 12 --squash", hero)), [], "signed by a key brij's rpc doesn't hold now");
});

test("ask --grant:<n>: refused for a missing option, a multi-line command or one the log would redact", async () => {
	const { hero } = await hookedHero();
	const ask = (grant: Record<string, unknown>) => runCommand("ask", { session: "s1", question: "Go?", options: ["Go", "Stop"], "grant:": grant }, { cwd: hero }).then(() => "ok", (error: { code?: string }) => error.code);
	assert.equal(await ask({ "3": "ls" }), "invalid");
	assert.equal(await ask({ "1": "git push\nrm -rf /" }), "invalid");
	assert.equal(await ask({ "1": "curl -H 'Authorization: Bearer abcdefghijklmnop' https://example.com" }), "invalid");
	assert.equal(await ask({ Go: "git status" }), "ok", "rpc may key a grant by label");
});

test("hook grant's installed command starts nosedive only while an unspent grant is there, from the main checkout or a worktree", async () => {
	const { spawnSync } = await import("node:child_process");
	const { claudeHooks } = await import("../lib/katy/hooks.ts");
	const { rosterHero } = await import("../lib/katy/test-hero.ts");
	const h = rosterHero();
	const command = claudeHooks("echo ran").PreToolUse!.find((group) => group.matcher === "Bash")!.hooks[0]!.command!;
	const run = (project: string) => spawnSync("sh", ["-c", command], { encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: project } }).stdout.trim();
	assert.equal(run(h.dir), "", "no grant: nosedive isn't started");
	const dir = grantsDir(katyDir(h.dir));
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "01a27a00-0000-7000-8000-000000000001.json.spent"), "{}");
	assert.equal(run(h.dir), "", "a spent one doesn't count");
	writeFileSync(join(dir, "01a27a00-0000-7000-8000-000000000002.json"), "{}");
	assert.equal(run(h.dir), "ran katy:hook grant");
	assert.equal(run(h.a), "ran katy:hook grant", "a worktree's session finds the main checkout's grants");
	assert.equal(run(join(h.dir, "no-such-dir")), "", "no git: nothing");
});
