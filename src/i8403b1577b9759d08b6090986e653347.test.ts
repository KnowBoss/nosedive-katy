import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, rosterHero, runImpl } from "../lib/katy/test-hero.ts";
import { GRANT_GATE } from "../lib/katy/hooks.ts";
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
	assert.deepEqual(settings.permissions, { allow: ["Bash(ls)"], ask: ["Bash(git push --force*)", "Bash(*katy:state compact*)"], deny: ["Edit(./.nosedive/local/katy/approvals/**)", "Edit(./.nosedive/local/katy/grants/**)", "Edit(./.nosedive/local/katy/rpc/**)", "Edit(./.nosedive/local/*/serve.json)"] });
	assert.equal(settings.hooks.PreToolUse[0].hooks[0].command, "x", "another PreToolUse entry is kept");
	assert.deepEqual(settings.hooks.PreToolUse[1], { matcher: "Agent|Task", hooks: [{ type: "command", command: "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev katy:hook agent-start 2>/dev/null || true" }] });
	// The grant hook on Bash: nosedive starts only when an unspent grant is there (a shell check first), else nothing runs.
	assert.deepEqual(settings.hooks.PreToolUse[2], { matcher: "Bash", hooks: [{ type: "command", command: `${GRANT_GATE} NOSEDIVE_HERO="$CLAUDE_PROJECT_DIR" npx -y nosedive@dev katy:hook grant 2>/dev/null || true` }] });
	assert.equal(settings.hooks.PreToolUse.length, 3);
	assert.deepEqual(settings.hooks.PermissionRequest, [{ hooks: [{ type: "command", command: "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev katy:hook permission 2>/dev/null || true", timeout: 600 }] }]);
	assert.deepEqual(settings.hooks.SubagentStart, [{ hooks: [{ type: "command", command: "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev katy:hook agent-brief 2>/dev/null || true" }] }]);
	assert.deepEqual(settings.hooks.SubagentStop, [{ hooks: [{ type: "command", command: "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev katy:hook agent-stop 2>/dev/null || true" }] }]);
	assert.equal(settings.hooks.PreCompact.length, 2, "the bridge's entry is left for the pilot to drop");
	assert.equal(settings.hooks.PreCompact[1].hooks[0].command, "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev katy:hook pre-compact 2>/dev/null || true");
	assert.deepEqual(settings.hooks.SessionStart, [{ matcher: "compact", hooks: [{ type: "command", command: "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev katy:hook session-start 2>/dev/null || true" }] }]);
	assert.deepEqual(settings.hooks.UserPromptSubmit, [{ hooks: [{ type: "command", command: "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev katy:hook user-prompt 2>/dev/null || true" }] }]);
	assert.deepEqual(settings.hooks.Stop, [{ hooks: [{ type: "command", command: "NOSEDIVE_HERO=\"$CLAUDE_PROJECT_DIR\" npx -y nosedive@dev katy:hook stop 2>/dev/null || true" }] }]);
	// Again: nothing changes.
	assert.equal((await runImpl(install, hero)).json.changed, false);
	assert.equal(readFileSync(file, "utf8"), text);

	// --local, with another nosedive command: settings.local.json, made from nothing.
	const local = (await runImpl(install, hero, { local: true, nosedive: "nosedive" })).json;
	assert.equal(local.file, join(hero, ".claude", "settings.local.json"));
	assert.match(readFileSync(local.file, "utf8"), /"NOSEDIVE_HERO=\\"\$CLAUDE_PROJECT_DIR\\" nosedive katy:hook session-start 2>\/dev\/null \|\| true"/);

	writeFileSync(file, "{ not json");
	assert.equal((await runImpl(install, hero)).json.ok, false);
	assert.equal(readFileSync(file, "utf8"), "{ not json");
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
