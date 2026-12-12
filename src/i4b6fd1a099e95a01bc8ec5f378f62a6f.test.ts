import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runHook } from "../lib/katy/test-hero.ts";
import { i4b6fd1a099e95a01bc8ec5f378f62a6f as sessionStart } from "./i4b6fd1a099e95a01bc8ec5f378f62a6f.ts";

const input = (session: string, source = "compact") => JSON.stringify({ session_id: session, source, hook_event_name: "SessionStart" });

test("hook session-start", async () => {
	const hero = makeHero();
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "2026-12-09: katy.\n\n## Open with these\n\n- ask about the deploy\n");
	// No katy yet: nothing for anyone.
	assert.deepEqual(await runHook(sessionStart, hero, input("s1")), []);
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
	const out = (await runHook(sessionStart, hero, input("s1"))).join("\n");
	assert.match(out, /^Your context was just compacted\. You are katy[^\n]*session s1[^\n]*`KATY_SESSION=s1 nosedive katy:onboard --session s1 --harness claude-code`/, "as katy's own session, so onboard lists its handoffs, with the claim's harness, so the re-onboard checks the same setup");
	await runCommand("connect", { session: "s1", harness: "Claude Code", model: "claude-opus-5-5" }, { cwd: hero });
	assert.match((await runHook(sessionStart, hero, input("s1"))).join("\n"), /`KATY_SESSION=s1 nosedive katy:onboard --session s1 --harness 'Claude Code' --model claude-opus-5-5`/, "and its model, shell-quoted");
	assert.match(out, /## Open with these\n\n- ask about the deploy/);
	// Only the claimed session, and only after a compaction.
	assert.deepEqual(await runHook(sessionStart, hero, input("s2")), []);
	assert.deepEqual(await runHook(sessionStart, hero, input("s1", "startup")), []);
	assert.deepEqual(await runHook(sessionStart, hero, "not json"), []);
	assert.deepEqual(await runHook(sessionStart, hero, ""), []);
	// No BRAIN.md: still re-onboarded, told to write it.
	rmSync(join(hero, ".nosedive", "local", "BRAIN.md"));
	assert.match((await runHook(sessionStart, hero, input("s1"))).join("\n"), /There is no BRAIN\.md at .*: write it now/);
});

test("hook session-start reads the claim from the local state ref when this machine has none", async () => {
	const hero = makeHero();
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		// The connect records the claim on the state ref (kept locally: no remote); then this machine's claim goes.
		await runCommand("connect", { session: "s9", harness: "claude-code" }, { cwd: hero });
		rmSync(join(hero, ".nosedive", "local", "katy", "claim.json"));
		assert.match((await runHook(sessionStart, hero, input("s9"))).join("\n"), /session s9/);
		assert.deepEqual(await runHook(sessionStart, hero, input("s1")), []);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
});
