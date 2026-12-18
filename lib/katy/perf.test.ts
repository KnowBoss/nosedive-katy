import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { atOnceAll, gitSubcommand, measure, perfCall, perfCommands, perfConcurrent, perfProgress, perfTable, perfWarm, programOf, timeInWorker, trackSpawns, warmOf, type Sample, type SpawnCounts } from "./perf.ts";
import { makeHero, tempDir } from "./test-hero.ts";

/** Whether process `pid` still runs (a zombie, ended but not yet reaped, counts as gone). */
function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
	} catch {
		return false;
	}
	if (process.platform !== "linux") return true;
	try {
		return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return false;
	}
}

test("the worker itself runs only reads, whoever starts it", async () => {
	const hero = makeHero();
	// timeInWorker does not check: the worker must refuse on its own.
	await assert.rejects(timeInWorker(hero, "tell", 0), (error: { code?: string; message: string }) => error.code === "perf-failed" && /reads only.*not tell/.test(error.message));
	await assert.rejects(timeInWorker(hero, "", 0), /reads only.*not \(none\)/);
});

test("a timed-out worker is killed with every child it started", { skip: process.platform === "win32" && "process groups are POSIX" }, async () => {
	const dir = tempDir("katy-perf-");
	const pidFile = join(dir, "child.pid");
	// A worker that starts a long-lived child (as a hung git would be) and never answers.
	const worker = join(dir, "hang.mjs");
	writeFileSync(worker, [
		`import { spawn } from "node:child_process";`,
		`import { writeFileSync } from "node:fs";`,
		`const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });`,
		`writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
		`setInterval(() => {}, 1000);`,
	].join("\n"));
	const started = Date.now();
	await assert.rejects(timeInWorker(dir, "status", 0, { ...process.env, KATY_PERF_TIMEOUT_MS: "1500" }, worker), (error: { code?: string; message: string }) => error.code === "perf-timeout" && /timed out after 1500 ms/.test(error.message));
	assert.ok(Date.now() - started < 10_000, "the timeout ends the run");
	assert.ok(existsSync(pidFile), "the worker started its child before the timeout");
	const pid = Number(readFileSync(pidFile, "utf8"));
	const until = Date.now() + 5_000;
	while (alive(pid) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
	const left = alive(pid);
	if (left) process.kill(pid, "SIGKILL");
	assert.equal(left, false, "the worker's child did not outlive it");
});

test("perf's progress line names the command, its place and its runs", () => {
	assert.equal(perfProgress("status", 0, 3, 3), "katy:perf: timing status (1/3): cold + 3 warm");
	assert.equal(perfProgress("efforts", 2, 3, 0), "katy:perf: timing efforts (3/3): cold");
	assert.equal(perfProgress("status", 0, 1, 3, 3), "katy:perf: timing status (1/1): cold + 3 warm, 3 at once");
});

test("KATY_PERF_CONCURRENT: 1 to 8 calls at once, 1 when unset", () => {
	assert.equal(perfConcurrent({}), 1);
	assert.equal(perfConcurrent({ KATY_PERF_CONCURRENT: "" }), 1);
	assert.equal(perfConcurrent({ KATY_PERF_CONCURRENT: "3" }), 3);
	for (const bad of ["0", "9", "2.5", "x"]) assert.throws(() => perfConcurrent({ KATY_PERF_CONCURRENT: bad }), /1 to 8/, bad);
});

test("atOnceAll: a sample of calls at once ends only once every call has settled, then throws the first failure", async () => {
	let running = 0;
	let done = 0;
	const call = (i: number) => async () => {
		running++;
		await new Promise((resolve) => setTimeout(resolve, i === 0 ? 5 : 60));
		running--;
		done++;
		if (i === 0) throw new Error("first fails fast");
		return i;
	};
	let i = 0;
	await assert.rejects(atOnceAll(3, () => call(i++)()), /first fails fast/);
	assert.deepEqual([running, done], [0, 3], "the slow calls ended inside the sample");
	assert.deepEqual(await atOnceAll(2, async () => "ok"), ["ok", "ok"]);
	assert.equal(await atOnceAll(1, async () => "one"), "one");
});

test("gitSubcommand skips git's global options; programOf names the program", () => {
	assert.equal(gitSubcommand(["-C", "/x", "-c", "a=b", "--no-pager", "rev-parse", "HEAD"]), "rev-parse");
	assert.equal(gitSubcommand(["--version"]), "(none)");
	assert.equal(programOf("spawn", ["/usr/bin/git", []]), "git");
	assert.equal(programOf("execFile", ["C:/Program Files/Git/cmd/git.exe", []]), "git");
	assert.equal(programOf("exec", ["gh pr view 1"]), "gh");
	assert.equal(programOf("fork", ["worker.ts"]), "node");
});

test("trackSpawns counts each child_process call once, ES module imports included, and stop restores them", async () => {
	const hero = makeHero();
	const tracker = trackSpawns();
	try {
		// The named imports above are bound before the wrap: syncBuiltinESMExports makes them see it.
		spawnSync("git", ["-C", hero, "rev-parse", "HEAD"]);
		execFileSync("git", ["-C", hero, "show", "-s", "HEAD"]);
		await new Promise((resolve) => execFile("git", ["-C", hero, "rev-parse", "HEAD"], resolve));
		await new Promise((resolve) => spawn(process.execPath, ["-e", ""]).on("close", resolve));
		assert.deepEqual(tracker.counts(), { total: 4, programs: { git: 3, node: 1 }, git: { "rev-parse": 2, show: 1 } });
		tracker.reset();
		assert.deepEqual(tracker.counts(), { total: 0, programs: {}, git: {} });
	} finally {
		tracker.stop();
	}
	spawnSync("git", ["--version"]);
	assert.equal(tracker.counts().total, 0, "no longer counted once stopped");
});

test("measure reports wall time, the longest event-loop stall and the spawns", async () => {
	const tracker = trackSpawns();
	try {
		const blocked = await measure(async () => {
			const until = Date.now() + 60;
			while (Date.now() < until) { /* a synchronous stall */ }
			spawnSync("git", ["--version"]);
		}, tracker);
		assert.ok(blocked.ok);
		assert.ok(blocked.ms >= 60, JSON.stringify(blocked));
		assert.ok(blocked.stallMs >= 50, JSON.stringify(blocked));
		assert.equal(blocked.spawns.total, 1);
		const idle = await measure(() => new Promise((resolve) => setTimeout(resolve, 30)), tracker);
		assert.ok(idle.stallMs < 25, JSON.stringify(idle));
		assert.equal(idle.spawns.total, 0, "reset per call");
		const failed = await measure(async () => {
			throw Object.assign(new Error("nope"), { code: "missing" });
		}, tracker);
		assert.deepEqual([failed.ok, failed.error, failed.code], [false, "nope", "missing"]);
	} finally {
		tracker.stop();
	}
});

test("perf's flags: reads only, warm 0 to 20; warm runs as a median; a table per command", () => {
	assert.deepEqual(perfCommands(undefined), ["status", "agents", "efforts"]);
	assert.deepEqual(perfCommands("efforts, thread efforts"), ["efforts", "thread"]);
	// brain-list times `brain --list`, the brains alone; every other read is its command with no params.
	assert.deepEqual(perfCommands("status brain-list"), ["status", "brain-list"]);
	assert.deepEqual([perfCall("brain-list"), perfCall("status")], [["brain", { list: true }], ["status", {}]]);
	assert.throws(() => perfCommands("status,tell"), (error: { code?: string; message: string }) => error.code === "invalid" && /reads only.*not tell/.test(error.message));
	assert.equal(perfWarm(undefined), 3);
	assert.equal(perfWarm("0"), 0);
	assert.throws(() => perfWarm("21"), /0 to 20/);
	const spawns = (total: number, git: Record<string, number> = {}): SpawnCounts => ({ total, programs: total ? { git: total } : {}, git });
	const s = (ms: number, stallMs: number, total: number): Sample => ({ ms, stallMs, spawns: spawns(total), ok: true });
	assert.equal(warmOf([]), null);
	assert.deepEqual(warmOf([s(30, 1, 5), s(10, 4, 5), s(20, 2, 3)]), { runs: 3, ms: 20, stallMs: 4, spawns: spawns(3), ok: true });
	const table = perfTable([{ command: "efforts", cold: { ...s(2100.5, 12, 501), spawns: spawns(501, { "rev-parse": 194, show: 307 }) }, warm: { ...s(40, 3, 2), runs: 3 } }]).split("\n");
	assert.equal(table.length, 2);
	assert.match(table[0]!, /^command\s+cold ms\s+warm ms\s+stall ms cold\/warm\s+spawns cold\/warm\s+top git \(cold\)$/);
	assert.match(table[1]!, /^efforts\s+2100\.5\s+40\s+12\/3\s+501\/2\s+show 307, rev-parse 194$/);
});
