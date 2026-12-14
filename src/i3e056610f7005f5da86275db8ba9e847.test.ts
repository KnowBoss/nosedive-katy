import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runHook } from "../lib/katy/test-hero.ts";
import { i3e056610f7005f5da86275db8ba9e847 as floor } from "./i3e056610f7005f5da86275db8ba9e847.ts";

const bash = (command: string, cwd: string) => JSON.stringify({ session_id: "s1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd });

test("hook floor", async () => {
	const hero = makeHero();
	for (const [command, why] of [
		["git push origin main", "pushes to the trunk (main)"],
		["git -C . push --force origin feature", "a force push without a lease"],
		["git push origin --delete old", "deletes a remote branch or tag"],
		["git branch -D old", "deletes a branch"],
		["az role assignment create --role Owner --assignee x", "changes Azure resources or permissions (az role assignment create)"],
		["rm -rf /srv/data", "rm -rf outside the temp dirs (/srv/data)"],
		["rm -fr \"$HOME/x\"", "rm -rf of a path the hook can't resolve (a variable or substitution)"],
	]) {
		const out = await runHook(floor, hero, bash(command!, hero));
		assert.deepEqual(JSON.parse(out.join("")).hookSpecificOutput, { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: `katy: a hard floor (${why}): it always goes to the pilot.` }, command);
	}
	for (const command of ["git push --force-with-lease origin feature", "git branch -a", "az vm list", "rm -rf /tmp/scratch-1", "rm -rf node_modules", "ls"]) {
		assert.deepEqual(await runHook(floor, hero, bash(command, hero)), [], command);
	}
	assert.deepEqual(await runHook(floor, hero, "{ not json"), []);
});
