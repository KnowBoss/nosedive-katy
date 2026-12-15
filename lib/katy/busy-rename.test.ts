import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BUSY_RENAME_MS, renameBusy, renameBusySync } from "./busy-rename.ts";
import { createKatyChannel, TOUCH_RENAME_MS } from "./channel.ts";
import { LOCK_STALE_MS, STARTED_RENAME_MS } from "./roster.ts";

function fail(code: string) {
	return Object.assign(new Error(`${code}: operation not permitted, rename 'a.tmp' -> 'a'`), { code });
}

/** A clock that only moves when the helper sleeps, and the pauses it asked for. */
function fakeTime() {
	let clock = 0;
	const pauses: number[] = [];
	return { now: () => clock, sleep: async (ms: number) => { pauses.push(ms); clock += ms; }, sleepSync: (ms: number) => { pauses.push(ms); clock += ms; }, pauses };
}

test("renameBusy retries a rename Windows refuses with EPERM, then succeeds", async () => {
	const time = fakeTime();
	const calls: string[][] = [];
	await renameBusy("a.tmp", "a", {
		rename: async (from, to) => {
			calls.push([from, to]);
			if (calls.length <= 2) throw fail("EPERM");
		},
		now: time.now,
		sleep: time.sleep,
		platform: "win32",
	});
	assert.equal(calls.length, 3, "EPERM twice, then the third try lands");
	assert.deepEqual(calls[2], ["a.tmp", "a"]);
	assert.equal(time.pauses.length, 2);
});

test("renameBusy gives up after its window with an error that says the file stayed busy, keeping the code", async () => {
	const time = fakeTime();
	let calls = 0;
	const error = await renameBusy("a.tmp", "a", { rename: async () => { calls++; throw fail("EPERM"); }, now: time.now, sleep: time.sleep, platform: "win32" }).then(
		() => assert.fail("should have failed"),
		(e: NodeJS.ErrnoException) => e,
	);
	assert.equal(error.code, "EPERM");
	assert.match(error.message, /^a stayed busy for 5 s \(\d+ tries; another process holds it open\): EPERM/);
	assert.equal(time.now(), BUSY_RENAME_MS, "it waited out the whole window, and no longer");
	assert.ok(calls > 10, `it kept trying (${calls} tries)`);
	assert.ok(time.pauses.every((ms) => ms >= 0 && ms <= 375), "each pause is at most 250 ms, jittered by half again");
	assert.ok(new Set(time.pauses).size > 1, "the pauses vary");
});

test("renameBusy jitters each pause by half either way around its step", async () => {
	for (const [random, want] of [[0, 10], [0.5, 20], [0.999, 30]] as const) {
		const time = fakeTime();
		let calls = 0;
		await renameBusy("a.tmp", "a", { rename: async () => { if (++calls === 1) throw fail("EBUSY"); }, now: time.now, sleep: time.sleep, random: () => random });
		assert.deepEqual(time.pauses, [want]);
	}
});

test("renameBusy passes any other error at once", async () => {
	let calls = 0;
	await assert.rejects(renameBusy("a.tmp", "a", { rename: async () => { calls++; throw fail("ENOENT"); } }), /ENOENT/);
	assert.equal(calls, 1);
});

test("renameBusySync retries the same way for the synchronous writers", () => {
	const time = fakeTime();
	let calls = 0;
	renameBusySync("a.tmp", "a", { rename: () => { if (++calls <= 2) throw fail("EPERM"); }, now: time.now, sleep: time.sleepSync, platform: "win32" });
	assert.equal(calls, 3);
	calls = 0;
	assert.throws(() => renameBusySync("a.tmp", "a", { rename: () => { calls++; throw fail("EACCES"); }, now: time.now, sleep: time.sleepSync, windowMs: 100, platform: "win32" }), (e: NodeJS.ErrnoException) => e.code === "EACCES" && /stayed busy for 0.1 s/.test(e.message));
	assert.ok(calls > 1);
});

test("a claim that stays busy never fails katy's wait: the heartbeat skips a beat, the pilot's message still comes", async () => {
	const local = mkdtempSync(join(tmpdir(), "katy-busy-"));
	const app = { name: "brij", pid: process.pid, port: 47123, since: null, url: "http://127.0.0.1:47123/" };
	let held = false;
	const busyRename = { windowMs: 30, platform: "win32" as const, rename: async (from: string, to: string) => { if (held && to.endsWith("claim.json")) throw fail("EPERM"); await rename(from, to); } };
	const channel = createKatyChannel(local, { apps: () => [app], busyRename });
	await channel.connect("s1", "claude-code", false, "hook");
	const claimFile = join(local, "katy", "claim.json");
	const before = readFileSync(claimFile, "utf8");

	held = true;
	assert.deepEqual(await channel.wait("s1", 0), [], "the wait carries on");
	await channel.tell("Are you there?", { user: "test-pilot", via: "brij" });
	const got = await channel.wait("s1", 0);
	assert.equal(got.length, 1, "and hands over the pilot's message");
	assert.equal(readFileSync(claimFile, "utf8"), before, "no beat was written while the claim was held");
	await assert.rejects(channel.connect("s1", "claude-code", false, "hook"), (e: NodeJS.ErrnoException) => e.code === "EPERM" && /stayed busy/.test(e.message), "a write that is more than a heartbeat still fails, clearly");

	held = false;
	await channel.wait("s1", 0);
	assert.notEqual(readFileSync(claimFile, "utf8"), before, "the next beat lands once the claim is free");
});

test("off Windows EPERM and EACCES are real permission errors: they fail at once, and only EBUSY is retried", async () => {
	for (const code of ["EPERM", "EACCES"]) {
		let calls = 0;
		await assert.rejects(renameBusy("a.tmp", "a", { rename: async () => { calls++; throw fail(code); }, platform: "linux" }), (e: NodeJS.ErrnoException) => e.code === code && !/stayed busy/.test(e.message));
		assert.equal(calls, 1, `${code} is not retried`);
		calls = 0;
		assert.throws(() => renameBusySync("a.tmp", "a", { rename: () => { calls++; throw fail(code); }, platform: "darwin" }), (e: NodeJS.ErrnoException) => e.code === code);
		assert.equal(calls, 1, `${code} is not retried by the sync writer either`);
	}
	const time = fakeTime();
	const error = await renameBusy("a.tmp", "a", { rename: async () => { throw fail("EBUSY"); }, now: time.now, sleep: time.sleep, windowMs: 100, platform: "linux" }).then(
		() => assert.fail("should have failed"),
		(e: NodeJS.ErrnoException) => e,
	);
	assert.equal(error.code, "EBUSY");
	assert.match(error.message, /^a stayed busy for 0.1 s \(\d+ tries\): EBUSY/, "worded without blaming another process");
});

test("a write under the roster lock gives up well before that lock counts as stale", () => {
	assert.ok(STARTED_RENAME_MS < LOCK_STALE_MS, `${STARTED_RENAME_MS} ms of retries under a lock that is stale after ${LOCK_STALE_MS} ms`);
	const time = fakeTime();
	assert.throws(() => renameBusySync("a.tmp", "a", { rename: () => { throw fail("EBUSY"); }, now: time.now, sleep: time.sleepSync, windowMs: STARTED_RENAME_MS }));
	assert.ok(time.now() <= STARTED_RENAME_MS && time.now() < LOCK_STALE_MS, `it held the lock ${time.now()} ms while retrying`);
});

test("the heartbeat holds the log's lock for a busy claim only briefly, while a real claim write waits the full window", async () => {
	const local = mkdtempSync(join(tmpdir(), "katy-busy-"));
	const app = { name: "brij", pid: process.pid, port: 47123, since: null, url: "http://127.0.0.1:47123/" };
	const time = fakeTime();
	let held = false;
	// Each write stages its own temp file: how long each one kept trying, from its first refusal to its last.
	const spans = new Map<string, { from: number; to: number }>();
	const busyRename = { platform: "win32" as const, now: time.now, sleep: time.sleep, rename: async (from: string, to: string) => {
		if (held && to.endsWith("claim.json")) {
			const span = spans.get(from) ?? { from: time.now(), to: time.now() };
			spans.set(from, { ...span, to: time.now() });
			throw fail("EPERM");
		}
		await rename(from, to);
	} };
	const channel = createKatyChannel(local, { apps: () => [app], busyRename });
	await channel.connect("s1", "claude-code", false, "hook");

	held = true;
	await channel.wait("s1", 0);
	const beats = [...spans.values()].map((s) => s.to - s.from);
	assert.ok(beats.length >= 1, "the wait beat at least once");
	assert.ok(beats.every((ms) => ms === TOUCH_RENAME_MS), `each beat gave up after TOUCH_RENAME_MS (${beats.join(", ")} ms)`);
	assert.ok(TOUCH_RENAME_MS <= 2_000);
	spans.clear();
	await assert.rejects(channel.connect("s1", "claude-code", false, "hook"), /stayed busy/);
	assert.deepEqual([...spans.values()].map((s) => s.to - s.from), [BUSY_RENAME_MS], "a connect still waits out the whole window");
});

test("the heartbeat skips a beat only for a busy claim: any other write failure still fails the command", async () => {
	const app = { name: "brij", pid: process.pid, port: 47123, since: null, url: "http://127.0.0.1:47123/" };
	for (const [code, skipped] of [["EBUSY", true], ["EACCES", false], ["ENOSPC", false]] as const) {
		const local = mkdtempSync(join(tmpdir(), "katy-busy-"));
		const time = fakeTime();
		let held = false;
		const busyRename = { platform: "linux" as const, now: time.now, sleep: time.sleep, rename: async (from: string, to: string) => { if (held && to.endsWith("claim.json")) throw fail(code); await rename(from, to); } };
		const channel = createKatyChannel(local, { apps: () => [app], busyRename });
		await channel.connect("s1", "claude-code", false, "hook");
		held = true;
		if (skipped) assert.deepEqual(await channel.wait("s1", 0), [], `${code}: the wait carries on`);
		else await assert.rejects(channel.wait("s1", 0), (e: NodeJS.ErrnoException) => e.code === code, `${code}: the wait fails`);
	}
});
