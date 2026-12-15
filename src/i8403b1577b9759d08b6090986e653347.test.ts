import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hookCommand, KATY_ONLY_IF } from "../lib/katy/hooks.ts";
import { makeHero, rosterHero, runImpl } from "../lib/katy/test-hero.ts";
import { i8403b1577b9759d08b6090986e653347 as install } from "./i8403b1577b9759d08b6090986e653347.ts";

test("hook install [--local] [--nosedive <command>]", async () => {
	const hero = makeHero();
	const file = join(hero, ".claude", "settings.json");
	mkdirSync(join(hero, ".claude"), { recursive: true });
	const bridge = "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev bridge --save-state --reason pre-compact 2>/dev/null; exit 0";
	writeFileSync(file, JSON.stringify({ permissions: { allow: ["Bash(ls)"], ask: ["Bash(git push --force*)"] }, hooks: { PreCompact: [{ hooks: [{ type: "command", command: bridge }] }], PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "x" }] }] } }, null, 2) + "\n");
	const first = (await runImpl(install, hero)).json;
	assert.deepEqual([first.ok, first.changed, first.added, first.others], [true, true, ["PreCompact", "SessionStart", "UserPromptSubmit", "Stop", "PreToolUse", "SubagentStart", "SubagentStop", "PermissionRequest"], [`PreCompact: ${bridge}`]]);
	const text = readFileSync(file, "utf8");
	assert.match(text, /^\{\n {2}"permissions"/, "the file's two-space indentation is kept");
	const settings = JSON.parse(text);
	assert.deepEqual(settings.permissions, { allow: ["Bash(ls)", "Bash(npx -y nosedive@dev katy:agent-push *)"], ask: ["Bash(git push --force*)", "Bash(*katy:state compact*)"], deny: ["Edit(./.nosedive/local/katy/approvals/**)", "Edit(./.nosedive/local/katy/rpc/**)", "Edit(./.nosedive/local/*/serve.json)", "Edit(//**/.nosedive/local/katy/homes.json)", "Edit(//**/.nosedive/local/katy/agent-git/**)", "Edit(//**/.npmrc)", "Edit(//**/etc/npmrc)", "Edit(~/.npm/_npx/**)"] });
	assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, "x", "another PreToolUse entry is kept");
	assert.deepEqual(settings.hooks.PreToolUse[1], { matcher: "Agent|Task", hooks: [{ type: "command", command: hookCommand("agent-start") }] });
	// katy-only on Bash: one hook, limited by one `if` to calls naming a katy command, so a harness that ignores `if`
	// spawns it once per Bash call, never three times; the hook tells approval-recommend, wait and inbox apart itself.
	assert.deepEqual(settings.hooks.PreToolUse[2], { matcher: "Bash", hooks: [{ type: "command", if: "Bash(*katy:* *)", command: hookCommand("katy-only") }] });
	assert.equal(settings.hooks.PreToolUse.length, 3, "no per-call Bash hook of katy's");
	const glob = (rule: string) => new RegExp(`^${rule.slice(5, -1).split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "s");
	for (const command of ["npx -y nosedive@dev katy:approval-recommend s1 01a27aba-0000-7000-8000-000000000000 deny \"x\"", "npx -y nosedive@dev katy:wait s1 --timeout 110", "KATY_SESSION=s1 npx -y nosedive@dev katy:inbox s1"]) assert.match(command, glob(KATY_ONLY_IF), `the if matches ${command}`);
	for (const command of ["git status", "npm test", "ls katy"]) assert.doesNotMatch(command, glob(KATY_ONLY_IF), `the if skips ${command}`);
	assert.deepEqual(settings.hooks.PermissionRequest, [{ hooks: [{ type: "command", command: hookCommand("permission"), timeout: 600 }] }]);
	assert.deepEqual(settings.hooks.SubagentStart, [{ hooks: [{ type: "command", command: hookCommand("agent-brief") }] }]);
	assert.deepEqual(settings.hooks.SubagentStop, [{ hooks: [{ type: "command", command: hookCommand("agent-stop") }] }]);
	assert.equal(settings.hooks.PreCompact.length, 2, "the bridge's entry is left for the pilot to drop");
	assert.equal(settings.hooks.PreCompact[1].hooks[0].command, hookCommand("pre-compact"));
	assert.deepEqual(settings.hooks.SessionStart, [{ matcher: "compact", hooks: [{ type: "command", command: hookCommand("session-start") }] }]);
	assert.deepEqual(settings.hooks.UserPromptSubmit, [{ hooks: [{ type: "command", command: hookCommand("user-prompt") }] }]);
	assert.deepEqual(settings.hooks.Stop, [{ hooks: [{ type: "command", command: hookCommand("stop") }] }]);
	// Again: nothing changes.
	assert.equal((await runImpl(install, hero)).json.changed, false);
	assert.equal(readFileSync(file, "utf8"), text);

	// --local, with another nosedive command: settings.local.json, made from nothing.
	const local = (await runImpl(install, hero, { local: true, nosedive: "nosedive" })).json;
	assert.equal(local.file, join(hero, ".claude", "settings.local.json"));
	const written = JSON.parse(readFileSync(local.file, "utf8"));
	assert.equal(written.hooks.SessionStart[0].hooks[0].command, hookCommand("session-start", "nosedive"));
	assert.ok(written.hooks.SessionStart[0].hooks[0].command.endsWith('" nosedive katy:hook session-start'));

	writeFileSync(file, "{ not json");
	assert.equal((await runImpl(install, hero)).json.ok, false);
	assert.equal(readFileSync(file, "utf8"), "{ not json");

	// A --nosedive a shell would read is refused, and nothing is written.
	const before = readFileSync(local.file, "utf8");
	const refused = await runImpl(install, hero, { local: true, nosedive: "nosedive; rm -rf ~" });
	assert.deepEqual([refused.failed, refused.json.ok, refused.json.code], [true, false, "bad-nosedive"]);
	assert.match(refused.json.error, /^--nosedive "nosedive; rm -rf ~" holds the word "nosedive;": .*Give a plain command/);
	assert.equal(readFileSync(local.file, "utf8"), before);
});

test("hook install writes shell-neutral commands: no env prefix, no redirect, no `|| true`, no shell variable", async () => {
	const hero = makeHero();
	await runImpl(install, hero);
	const settings = JSON.parse(readFileSync(join(hero, ".claude", "settings.json"), "utf8"));
	const commands = Object.values(settings.hooks as Record<string, { hooks: { command: string }[] }[]>).flat().flatMap((each) => each.hooks).map((hook) => hook.command);
	assert.equal(commands.length, 9);
	for (const command of commands) {
		assert.match(command, /^node -e "[^"]+" npx -y nosedive@dev katy:hook [a-z-]+( --for [a-z-]+)?$/, command);
		assert.doesNotMatch(command, /NOSEDIVE_HERO=|2>|\|\| true|\$|`|\\|!|%/, command);
	}
});

test("hook install migrates an older katy's shell-specific entries in place, and keeps others where they stand", async () => {
	const hero = makeHero();
	const file = join(hero, ".claude", "settings.json");
	mkdirSync(join(hero, ".claude"), { recursive: true });
	const old = (event: string) => `NOSEDIVE_HERO="$CLAUDE_PROJECT_DIR" npx -y nosedive@dev katy:hook ${event} 2>/dev/null || true`;
	const gate = { matcher: "Bash", hooks: [{ type: "command", command: "node gate.mjs" }] };
	const after = { matcher: "Bash", hooks: [{ type: "command", command: "node after.mjs" }] };
	writeFileSync(file, JSON.stringify({ hooks: {
		// The three katy-only hooks of an earlier 1.26.48 draft, one `if` each: collapsed into the one entry.
		PreToolUse: [gate, { matcher: "Agent|Task", hooks: [{ type: "command", command: old("agent-start") }] }, { matcher: "Bash", hooks: ["approval-recommend", "wait", "inbox"].map((name) => ({ type: "command", if: `Bash(*${name}*)`, command: hookCommand(`katy-only --for ${name}`) })) }, after],
		Stop: [{ hooks: [{ type: "command", command: old("stop") }] }, { hooks: [{ type: "command", command: "echo mine" }] }],
		SubagentStop: [{ hooks: [{ type: "command", command: old("agent-stop") }] }],
		PermissionRequest: [{ hooks: [{ type: "command", command: old("permission"), timeout: 600 }] }],
	} }, null, "\t") + "\n");
	assert.equal((await runImpl(install, hero)).json.changed, true);
	const settings = JSON.parse(readFileSync(file, "utf8"));
	const katyOnly = { matcher: "Bash", hooks: [{ type: "command", if: KATY_ONLY_IF, command: hookCommand("katy-only") }] };
	assert.deepEqual(settings.hooks.PreToolUse, [gate, { matcher: "Agent|Task", hooks: [{ type: "command", command: hookCommand("agent-start") }] }, katyOnly, after], "katy's entries replaced where the first stood, the three katy-only hooks now one");
	assert.deepEqual(settings.hooks.Stop, [{ hooks: [{ type: "command", command: hookCommand("stop") }] }, { hooks: [{ type: "command", command: "echo mine" }] }]);
	assert.deepEqual(settings.hooks.SubagentStop, [{ hooks: [{ type: "command", command: hookCommand("agent-stop") }] }], "stop's migration leaves agent-stop to its own");
	assert.deepEqual(settings.hooks.PermissionRequest, [{ hooks: [{ type: "command", command: hookCommand("permission"), timeout: 600 }] }]);
	assert.doesNotMatch(readFileSync(file, "utf8"), /CLAUDE_PROJECT_DIR\\"|2>\/dev\/null/);
	// Again: nothing changes.
	const text = readFileSync(file, "utf8");
	assert.equal((await runImpl(install, hero)).json.changed, false);
	assert.equal(readFileSync(file, "utf8"), text);
});

test("hook install writes the settings of the worktree it runs for, never the main checkout's", async () => {
	const h = rosterHero();
	const main = join(h.dir, ".claude", "settings.json");
	// Run in a worktree: that worktree's own settings.
	const inWorktree = (await runImpl(install, h.a)).json;
	assert.equal(inWorktree.file, join(h.a, ".claude", "settings.json"));
	assert.ok(existsSync(inWorktree.file));
	assert.equal(existsSync(main), false, "the main checkout's settings are left alone");
	// NOSEDIVE_HERO naming a worktree wins over the cwd (the main checkout here).
	const was = process.env.NOSEDIVE_HERO;
	process.env.NOSEDIVE_HERO = h.b;
	try {
		assert.equal((await runImpl(install, h.dir)).json.file, join(h.b, ".claude", "settings.json"));
	} finally {
		if (was === undefined) delete process.env.NOSEDIVE_HERO;
		else process.env.NOSEDIVE_HERO = was;
	}
	assert.equal(existsSync(main), false);
	// From a subdirectory of a worktree: still that worktree's top.
	mkdirSync(join(h.a, "kb", "deep"), { recursive: true });
	assert.equal((await runImpl(install, join(h.a, "kb", "deep"))).json.file, join(h.a, ".claude", "settings.json"));
	// In the main checkout: its own, as before.
	assert.equal((await runImpl(install, h.dir)).json.file, main);
});
