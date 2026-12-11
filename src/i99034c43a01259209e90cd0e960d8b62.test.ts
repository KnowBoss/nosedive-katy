import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runHook } from "../lib/katy/test-hero.ts";
import { i99034c43a01259209e90cd0e960d8b62 as preCompact } from "./i99034c43a01259209e90cd0e960d8b62.ts";
import { i4b6fd1a099e95a01bc8ec5f378f62a6f as sessionStart } from "./i4b6fd1a099e95a01bc8ec5f378f62a6f.ts";

const input = (session: string) => JSON.stringify({ session_id: session, hook_event_name: "PreCompact", trigger: "auto" });

test("hook pre-compact", async () => {
	const hero = makeHero();
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "# brain\n");
	// No pilot known: silent, and nothing fails.
	assert.deepEqual(await runHook(preCompact, hero, input("s1")), []);
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
		writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "# brain, later\n");
		const saved = await runHook(preCompact, hero, input("s1"));
		assert.equal(saved.length, 1);
		assert.match(saved[0]!, /^katy: saved its state to refs\/nosedive\/pilot\/test-pilot\/state \([0-9a-f]{8}, not pushed yet\)/);
		// Unchanged: no commit, silent.
		assert.deepEqual(await runHook(preCompact, hero, input("s1")), []);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
	// Not a hero at all: still silent.
	assert.deepEqual(await runHook(preCompact, "/", input("s1")), []);
});

test("hook pre-compact saves only for the session katy's claim names", async () => {
	const hero = makeHero();
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
		const head = () => runCommand("state", { step: "save" }, { cwd: hero }).then((result) => result.commit);
		const before = await head();
		writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "# brain\n");
		// Another session compacting (a subagent, a second window), or a hook with no session: silent, no save.
		assert.deepEqual(await runHook(preCompact, hero, input("s2")), []);
		assert.deepEqual(await runHook(preCompact, hero, "{}"), []);
		assert.deepEqual(await runHook(preCompact, hero, ""), []);
		const { spawnSync } = await import("node:child_process");
		assert.equal(spawnSync("git", ["-C", hero, "rev-parse", "refs/nosedive/pilot/test-pilot/state"], { encoding: "utf8" }).stdout.trim(), before, "no save for another session");
		assert.equal((await runHook(preCompact, hero, input("s1"))).length, 1);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
});

test("hook session-start reports a pre-compact save that failed", async () => {
	const hero = makeHero();
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "# brain\n");
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
		// The conversation has a line that isn't JSON: the pre-compact save is refused, silently.
		const log = join(hero, ".nosedive", "local", "katy", "log.jsonl");
		const good = readFileSync(log, "utf8");
		writeFileSync(log, `${good}not json\n`);
		assert.deepEqual(await runHook(preCompact, hero, input("s1")), []);
		writeFileSync(log, good);
		const after = (await runHook(sessionStart, hero, JSON.stringify({ session_id: "s1", source: "compact" }))).join("\n");
		assert.match(after, /pre-compact save failed/i);
		assert.match(after, /katy:state save/);
		// A later save that works clears it.
		writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "# brain, saved\n");
		assert.equal((await runHook(preCompact, hero, input("s1"))).length, 1);
		assert.doesNotMatch((await runHook(sessionStart, hero, JSON.stringify({ session_id: "s1", source: "compact" }))).join("\n"), /failed/i);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
});

test("hook session-start never repeats an old pre-compact failure", async () => {
	const hero = makeHero();
	mkdirSync(join(hero, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "local", "BRAIN.md"), "# brain\n");
	const start = async () => (await runHook(sessionStart, hero, JSON.stringify({ session_id: "s1", source: "compact" }))).join("\n");
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: hero });
		const log = join(hero, ".nosedive", "local", "katy", "log.jsonl");
		const good = readFileSync(log, "utf8");
		writeFileSync(log, `${good}not json\n`);
		await runHook(preCompact, hero, input("s1"));
		writeFileSync(log, good);
		assert.match(await start(), /pre-compact save failed/i);
		// Reported once: the same session starting again isn't told again.
		assert.doesNotMatch(await start(), /failed/i);
		// A failure, then a pre-compact that stops early (no pilot known now): the old failure isn't reported for it.
		writeFileSync(log, `${good}not json\n`);
		await runHook(preCompact, hero, input("s1"));
		writeFileSync(log, good);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}
	await runHook(preCompact, hero, input("s1"));
	assert.doesNotMatch(await start(), /failed/i);
});
