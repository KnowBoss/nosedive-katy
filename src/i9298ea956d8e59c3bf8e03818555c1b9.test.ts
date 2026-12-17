import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Args, Ctx } from "nosedive-core";
import { rosterHero } from "../lib/katy/test-hero.ts";
import { i9298ea956d8e59c3bf8e03818555c1b9 as perf } from "./i9298ea956d8e59c3bf8e03818555c1b9.ts";

/** Runs katy:perf in `cwd`: its one JSON line, what it wrote on stderr, and whether it failed. */
async function run(cwd: string, args: Args = {}) {
	const out: string[] = [];
	const err: string[] = [];
	const ctx = { cwd, out: (text: string) => void out.push(text), err: (text: string) => void err.push(text), stdin: async () => "", capes: [] } as unknown as Ctx;
	let failed = false;
	try {
		await perf(args, ctx);
	} catch {
		failed = true;
	}
	assert.equal(out.length, 1, JSON.stringify(out));
	const progress = err.filter((line) => line.startsWith("katy:perf: "));
	return { json: JSON.parse(out[0]!) as Record<string, any>, progress, table: err.filter((line) => !progress.includes(line)).join("\n"), failed };
}

/** What a run spawned, per command, cold and warm: the part a fixed fixture fixes. */
const spawnsOf = (json: Record<string, any>) => (json.results as any[]).map((r) => [r.command, r.cold.spawns, r.warm?.spawns ?? null]);

test("perf [--commands <names>] [--warm <n>]", async () => {
	const { dir } = rosterHero();
	const was = process.env.NOSEDIVE_HERO;
	process.env.NOSEDIVE_HERO = "";
	// Who the pilot is (efforts needs one), as the effort tests name them.
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		// status, agents and efforts by default: each timed cold, then warm, in a fresh process of its own.
		const first = await run(dir, { warm: "1" });
		assert.equal(first.failed, false, JSON.stringify(first.json));
		assert.equal(first.json.ok, true);
		assert.equal(first.json.warmRuns, 1);
		assert.deepEqual(first.json.results.map((r: any) => r.command), ["status", "agents", "efforts"]);
		for (const r of first.json.results) {
			for (const sample of [r.cold, r.warm]) {
				assert.equal(sample.ok, true, JSON.stringify(r));
				assert.ok(sample.ms > 0 && sample.stallMs >= 0, JSON.stringify(r));
				// Every child process is counted by program, and every git one by its subcommand.
				const { total, programs, git } = sample.spawns;
				assert.equal(Object.values(programs as Record<string, number>).reduce((a, b) => a + b, 0), total);
				assert.equal(Object.values(git as Record<string, number>).reduce((a, b) => a + b, 0), programs.git ?? 0);
			}
			assert.equal(r.warm.runs, 1);
			// Each of them asks git about the hero's worktrees, branches or efforts.
			assert.ok(r.cold.spawns.programs.git > 0, JSON.stringify(r.cold.spawns));
		}
		// A progress line on stderr per command, as each starts.
		assert.deepEqual(first.progress, ["katy:perf: timing status (1/3): cold + 1 warm", "katy:perf: timing agents (2/3): cold + 1 warm", "katy:perf: timing efforts (3/3): cold + 1 warm"]);
		// The table: a header and one row per command.
		const rows = first.table.split("\n");
		assert.equal(rows.length, 4, first.table);
		assert.match(rows[0]!, /^command\s+cold ms\s+warm ms/);
		assert.match(rows[1]!, /^status\s/);

		// Counts are deterministic for a fixed hero: a second run spawns exactly what the first did.
		const again = await run(dir, { warm: "1" });
		assert.deepEqual(spawnsOf(again.json), spawnsOf(first.json));

		// KATY_PERF_CONCURRENT runs each sample's calls at once, as overlapping rpc requests: three status calls share
		// their git reads of the worktrees, so they spawn more than one call but fewer than three.
		assert.equal(first.json.concurrent, 1);
		process.env.KATY_PERF_CONCURRENT = "3";
		try {
			const three = await run(dir, { commands: "status", warm: "1" });
			assert.equal(three.failed, false, JSON.stringify(three.json));
			assert.equal(three.json.concurrent, 3);
			assert.deepEqual(three.progress, ["katy:perf: timing status (1/1): cold + 1 warm, 3 at once"]);
			const single = first.json.results[0].warm.spawns.total as number;
			const shared = three.json.results[0].warm.spawns.total as number;
			assert.ok(shared > single && shared < 3 * single, `3 at once spawned ${shared}, one ${single}`);
			process.env.KATY_PERF_CONCURRENT = "9";
			const bad = await run(dir, { commands: "status", warm: "0" });
			assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
		} finally {
			delete process.env.KATY_PERF_CONCURRENT;
		}

		// It never takes an app's rpc slot: nothing is written where a named katy:rpc records itself.
		assert.equal(existsSync(join(dir, ".nosedive", "local", "katy", "rpc")), false);

		// --commands picks reads; --warm 0 times cold only.
		const one = await run(dir, { commands: "efforts", warm: "0" });
		assert.deepEqual([one.json.results.length, one.json.results[0].command, one.json.results[0].warm], [1, "efforts", null]);
		assert.deepEqual(one.json.results[0].cold.spawns, first.json.results[2].cold.spawns);

		// Writes are refused: perf never changes the pilot's conversation.
		const write = await run(dir, { commands: "tell" });
		assert.equal(write.failed, true);
		assert.deepEqual([write.json.ok, write.json.code], [false, "invalid"]);
		const warm = await run(dir, { warm: "99" });
		assert.deepEqual([warm.failed, warm.json.code], [true, "invalid"]);
	} finally {
		delete process.env.KATY_STATE_PILOT;
		if (was === undefined) delete process.env.NOSEDIVE_HERO;
		else process.env.NOSEDIVE_HERO = was;
	}
});
