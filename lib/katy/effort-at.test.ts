import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, effortAt, effortAtText, switchEffort } from "./efforts.ts";
import { agentBriefText, unnamedBriefText } from "./hooks.ts";
import { COMMAND_RULES, PLAYBOOK, playbookFor } from "./playbook.ts";
import { team } from "./test-team.ts";

// While an effort is current, katy and its delegates mint new docs with core's `--at` naming the effort's root (its
// quid), so they land in efforts/<name>/; in main mode nothing changes. `--at` stays explicit: no hidden default.

const ALPHA = { name: "alpha", id: "01a25000-0000-7000-8000-0000000a1fa0", path: "efforts/alpha/01a25000-0000-7000-8000-0000000a1fa0.md", branch: "nosedive/katy/effort/alpha" };

test("the effort's --at: its root's quid, first on nosedive's line, landing in its directory; edits need none", () => {
	assert.deepEqual(effortAt(ALPHA), { at: ALPHA.id, dir: "efforts/alpha" });
	const line = effortAtText(ALPHA);
	assert.ok(line.includes(`npx -y nosedive@dev --at ${ALPHA.id} crud <kind> <gist>...`), line);
	assert.match(line, /lands in efforts\/alpha\//);
	assert.match(line, /with no `--at` it lands in the hero's primary root/);
	assert.match(line, /Edits to existing docs need no `--at`/);
	assert.match(line, /Core's doc kinds \(not kind or repo\) and the hero's own kinds mint there/);
	assert.match(line, /a cape's kind \(`<cape>:<kind>`\) mints without `--at`, since an effort root wears only its own capes/);
});

test("the --at resolves only on the effort's branch: cut work from it, delegates use their own worktree, never drop --at", () => {
	const line = effortAtText(ALPHA);
	assert.match(line, /exist only on its branch, nosedive\/katy\/effort\/alpha, so `--at [0-9a-f-]+` resolves only in a checkout on that branch/);
	assert.match(line, /the main checkout while the effort is current, or a worktree cut from `origin\/nosedive\/katy\/effort\/alpha`/);
	assert.match(line, /Cut work for the effort from that branch/);
	assert.match(line, /`NOSEDIVE_HERO=<its own worktree>`, never the main checkout/);
	assert.match(line, /If core answers that the `--at` is none, cut the worktree from nosedive\/katy\/effort\/alpha \(or ask\); never drop `--at` silently/);
	const rule = PLAYBOOK.replace(/\s+/g, " ");
	assert.ok(!PLAYBOOK.includes("NOSEDIVE_HERO=<hero> npx -y nosedive@dev --at <effort root quid>"));
	assert.match(rule, /`--at` resolves only in a checkout on that branch: the main checkout while the effort is current, or a worktree cut from `origin\/<effort branch>`/);
	assert.match(rule, /Cut work for an effort from the effort's branch/);
	assert.match(rule, /`NOSEDIVE_HERO=<its own worktree>`, never the main checkout/);
	assert.match(rule, /If core answers that the `--at` is none, cut the worktree from the effort's branch \(or ask\); never drop `--at` silently/);
	assert.match(rule, /Core's doc kinds \(not kind or repo\) and the hero's own kinds mint there; a cape's kind \(such as `katy:assessment`\) mints without `--at`, since an effort root wears only its own capes/);
});

test("the playbook says new docs go in the current effort with an explicit --at, and ends with the effort's own line only while one is current", () => {
	assert.match(PLAYBOOK, /\*\*New docs go in the current effort\.\*\*/);
	assert.ok(PLAYBOOK.includes("NOSEDIVE_HERO=<your own checkout> npx -y nosedive@dev --at <effort root quid> crud <kind> <gist>..."));
	assert.match(PLAYBOOK, /Edits to existing docs need no\s+`--at`/);
	assert.match(PLAYBOOK, /In the hero mode, or with no effort, mint as before, without `--at`/);
	assert.ok(!PLAYBOOK.includes("## The current effort"));
	assert.equal(playbookFor(null), PLAYBOOK, "main mode: the playbook as it is");
	assert.ok(playbookFor(ALPHA).endsWith(`## The current effort\n\n${effortAtText(ALPHA)}\n`));
});

test("a subagent's brief names the effort's --at while one is current, and nothing in main mode", () => {
	const plain = agentBriefText("ada-voss", "s1", "task");
	assert.equal(agentBriefText("ada-voss", "s1", "task", null), plain);
	assert.ok(!plain.includes("--at"));
	assert.equal(agentBriefText("ada-voss", "s1", "task", ALPHA), `${plain} ${effortAtText(ALPHA)}`);
	const unnamed = unnamedBriefText();
	assert.ok(!unnamed.includes("--at"));
	assert.equal(unnamedBriefText(ALPHA), `${unnamed} ${effortAtText(ALPHA)}`, "an unnamed subagent gets the --at too");
});

test("onboard, status, efforts and the agent-brief hook give the current effort's --at, and none in main mode", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
		const id = /([0-9a-f-]{36})\.md$/.exec(made.path)![1]!;
		writeFileSync(join(o.main, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
		const env = { cwd: o.main };
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
		const brief = async (tool: string, agent: string) => {
			await runCommand("hook", { step: "agent-start", input: JSON.stringify({ session_id: "s1", tool_name: "Agent", tool_use_id: tool, tool_input: { description: `task ${tool}`, prompt: "Do it.", subagent_type: "general-purpose" } }) }, env);
			const r = await runCommand("hook", { step: "agent-brief", input: JSON.stringify({ session_id: "s1", agent_id: agent, agent_type: "general-purpose" }) }, env);
			return JSON.parse(String(r.printed)).hookSpecificOutput.additionalContext as string;
		};

		// Main mode: no --at anywhere.
		assert.equal((await runCommand("onboard", { session: "s1" }, env)).playbook, PLAYBOOK);
		assert.deepEqual([(await runCommand("status", {}, env)).at, (await runCommand("efforts", {}, env)).at], [null, null]);
		assert.ok(!(await brief("t1", "a1")).includes("--at"));

		// In the alpha effort: each names its root's quid.
		await switchEffort(o, "alpha");
		const line = effortAtText({ name: "alpha", id, path: made.path, branch: "nosedive/katy/effort/alpha" });
		assert.ok(String((await runCommand("onboard", { session: "s1" }, env)).playbook).endsWith(`${line}\n`));
		const status = await runCommand("status", {}, env);
		assert.deepEqual([status.effort, status.at, (await runCommand("efforts", {}, env)).at], ["alpha", id, id]);
		const text = await brief("t2", "a2");
		assert.match(text, /^You are milo-hart/);
		assert.ok(text.endsWith(` ${line}`), text);
		assert.ok(text.includes(`--at ${id} crud`));
		// A subagent of katy's session with no hold (a subagent's own): no name, the command rules and the effort's --at.
		const r = await runCommand("hook", { step: "agent-brief", input: JSON.stringify({ session_id: "s1", agent_id: "nested", agent_type: "general-purpose" }) }, env);
		const unnamed = JSON.parse(String(r.printed)).hookSpecificOutput.additionalContext as string;
		assert.equal(unnamed, `You are a subagent in a katy session's tree, with no roster name. ${COMMAND_RULES} ${line}`);
		assert.ok(unnamed.includes(`--at ${id} crud`));
	} finally {
		t.done();
	}
});
