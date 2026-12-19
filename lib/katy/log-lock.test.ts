import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createKatyChannel, KATY_DIR, type KatyEvent } from "./channel.ts";
import { tempDir } from "./test-hero.ts";

/**
 * The log's lock is held briefly (the log read and folded before it is taken, only what was appended meanwhile read under
 * it), and still a rewrite never loses an append: appenders in this process and in others race a thread delete.
 */
const PILOT = { user: "test-pilot" };
const run = promisify(execFile);
const OLD = "0e0e0e0e-0000-4000-8000-000000000001";

function hero() {
	const local = tempDir("katy-log-lock-");
	mkdirSync(join(local, KATY_DIR), { recursive: true });
	return { local, log: join(local, KATY_DIR, "log.jsonl") };
}

/** The log as it is on disk, read afresh (no process's cache). */
function onDisk(log: string): KatyEvent[] {
	return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as KatyEvent);
}

const line = (event: Record<string, unknown>) => JSON.stringify(event) + "\n";

test("a rewrite never loses an append: parallel appenders, here and in other processes, race thread deletes", async () => {
	const { local, log } = hero();
	// Closed threads to delete, among some filler, so a delete has a log to rewrite.
	const closed = Array.from({ length: 6 }, () => randomUUID());
	let seed = "";
	for (const [i, id] of closed.entries()) {
		seed += line({ kind: "message", id, at: `2026-12-01T00:00:0${i}.000Z`, from: "pilot", text: `old ${i}`, user: "test-pilot" });
		seed += line({ kind: "thread", id: randomUUID(), at: `2026-12-01T00:00:0${i}.500Z`, thread: id, action: "closed", by: "pilot", user: "test-pilot" });
	}
	for (let i = 0; i < 2_000; i++) seed += line({ kind: "signal", id: `filler-${i}`, at: "2026-12-01T00:01:00.000Z", type: "activity", data: {}, user: "test-pilot" });
	writeFileSync(log, seed);

	const told: string[] = [];
	const tagged: string[] = [];
	// In this process: appenders on channels of their own (a plain append, and a tag, which folds the log under the lock).
	const here = Array.from({ length: 6 }, async (_, writer) => {
		const channel = createKatyChannel(local, { apps: () => [] });
		for (let n = 0; n < 15; n++) {
			await new Promise((resolve) => setTimeout(resolve, 3));
			const { thread } = await channel.tell(`writer ${writer} message ${n}`, PILOT);
			told.push(thread!);
			if (n % 3 === 0) {
				await channel.tag(thread, `w${writer}`, { by: "pilot" });
				tagged.push(thread!);
			}
		}
	});
	// In other processes: each appends with no cache of this one's, and goes on (at least 15 times) until every delete and
	// ten whole-log rewrites are in the log, so the deletes and rewrites run while they append.
	const channelUrl = new URL("./channel.ts", import.meta.url).href;
	const child = `const { createKatyChannel } = await import(process.argv[1]);
const channel = createKatyChannel(process.argv[2], { apps: () => [] });
const ids = [];
const busy = async () => { const events = await channel.events(); return events.filter((event) => event.kind === "thread" && event.action === "deleted").length < 6 || events.filter((event) => event.kind === "signal" && event.type === "activity").length > 1990; };
for (let n = 0; n < 2000 && (n < 15 || await busy()); n++) { await new Promise((resolve) => setTimeout(resolve, 3)); ids.push((await channel.tell("process " + process.argv[3] + " message " + n, { user: "test-pilot" })).id); }
console.log(JSON.stringify(ids));`;
	const there = Array.from({ length: 3 }, (_, writer) => run(process.execPath, ["--input-type=module", "-e", child, channelUrl, local, String(writer)]).then(({ stdout }) => JSON.parse(stdout) as string[]));
	// The rewriter, until every appender is done: once every other process is appending, the thread deletes, then raw
	// rewrites (a state restore's), each dropping one filler line, so the whole log is rewritten again and again while the
	// appends go on.
	let appending = true;
	let dropped = 0;
	const rewriter = (async () => {
		const channel = createKatyChannel(local, { apps: () => [] });
		const live = async () => {
			const said = (await channel.events()).flatMap((event) => event.kind === "message" && event.from === "pilot" ? [event.text] : []);
			return [0, 1, 2].every((writer) => said.some((text) => text.startsWith(`process ${writer} `)));
		};
		for (let tries = 0; !(await live()); tries++) {
			assert.ok(tries < 3_000, "the other processes started appending");
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		for (const id of closed) await channel.deleteThread(id, PILOT);
		while (appending) {
			await new Promise((resolve) => setTimeout(resolve, 2));
			const done = await channel.rewrite((text) => {
				const at = text.indexOf('"type":"activity"');
				const start = text.lastIndexOf("\n", at) + 1;
				return { text: text.slice(0, start) + text.slice(text.indexOf("\n", at) + 1), aside: false, before: 0, after: 0 };
			});
			if (done.changed) dropped++;
		}
	})();
	const appenders = Promise.all([Promise.all(here), Promise.all(there)]).finally(() => { appending = false; });
	const [[, fromThere]] = await Promise.all([appenders, rewriter]);
	assert.ok(dropped > 5, `the log was rewritten while the appends went on (${dropped} rewrites)`);

	const events = onDisk(log);
	const ids = new Set(events.flatMap((event) => "id" in event ? [event.id] : []));
	const missing = [...told, ...fromThere.flat()].filter((id) => !ids.has(id));
	assert.deepEqual(missing, [], "every message appended is in the log");
	assert.equal(told.length, 6 * 15);
	assert.ok(fromThere.every((ids) => ids.length >= 15), "each other process appended at least 15 times");
	const firstDelete = events.findIndex((event) => event.kind === "thread" && event.action === "deleted");
	const theirs = new Set(fromThere.flat());
	assert.ok(events.slice(0, firstDelete).some((event) => "id" in event && theirs.has(event.id)), "the other processes appended before the first delete");
	assert.ok(events.slice(firstDelete).some((event) => "id" in event && theirs.has(event.id)), "and after it: the deletes ran while they appended");
	const tags = new Set(events.flatMap((event) => event.kind === "tag" ? [event.thread] : []));
	assert.deepEqual(tagged.filter((id) => !tags.has(id)), [], "every tag is in the log");
	for (const id of closed) {
		assert.ok(!events.some((event) => "id" in event && event.id === id), `${id}'s message went with its thread`);
		assert.equal(events.filter((event) => event.kind === "thread" && event.thread === id && event.action === "deleted").length, 1, `${id} has one tombstone`);
	}
	assert.equal(events.filter((event) => event.kind === "signal" && event.type === "activity").length, 2_000 - dropped, "the rest of the log is kept");
	assert.equal(new Set(events.flatMap((event) => "id" in event ? [event.id] : [])).size, events.filter((event) => "id" in event).length, "nothing doubled");
	// This process's read, built up from appends over rewrites (a new channel shares the process's cache), is the log on disk.
	assert.deepEqual(await createKatyChannel(local, { apps: () => [] }).events(), events);
});

test("a read parses only what was appended since, and sees a rewrite, a line finished later and a lost log", async () => {
	const { local, log } = hero();
	const channel = createKatyChannel(local, { apps: () => [] });
	assert.deepEqual(await channel.events(), [], "no log yet: nothing");
	const first = await channel.tell("one", PILOT);
	const before = await channel.events();
	assert.equal(before.length, 1);
	assert.equal(await channel.events(), before, "nothing appended: the same read, not parsed again");
	assert.ok(Object.isFrozen(before) && Object.isFrozen(before[0]), "the shared events are frozen");

	// Another process appends: a line, then one whose end comes later.
	appendFileSync(log, line({ kind: "message", id: "b", at: "2026-12-01T00:00:01.000Z", from: "pilot", text: "two", user: "x" }));
	const half = line({ kind: "message", id: "c", at: "2026-12-01T00:00:02.000Z", from: "pilot", text: "three", user: "x" });
	appendFileSync(log, half.slice(0, 20));
	const grown = await channel.events();
	assert.deepEqual(grown.map((event) => "id" in event && event.id), [first.id, "b"], "the line still being written is not read yet");
	assert.equal(grown[0], before[0], "what was read before is kept, not parsed again");
	appendFileSync(log, half.slice(20));
	assert.deepEqual((await channel.events()).map((event) => "id" in event && event.id), [first.id, "b", "c"], "once finished, it is read");

	// Rewritten by a rename (a new file), and in place with the same length: read whole again.
	const swap = `${log}.tmp`;
	writeFileSync(swap, line({ kind: "message", id: "d", at: "2026-12-01T00:00:03.000Z", from: "pilot", text: "four", user: "x" }));
	renameSync(swap, log);
	assert.deepEqual((await channel.events()).map((event) => "id" in event && event.id), ["d"]);
	writeFileSync(log, line({ kind: "message", id: "e", at: "2026-12-01T00:00:03.000Z", from: "pilot", text: "five", user: "x" }));
	assert.deepEqual((await channel.events()).map((event) => "id" in event && event.id), ["e"]);

	rmSync(log);
	assert.deepEqual(await channel.events(), [], "the log gone: nothing");
});

test("a delete prepared before the lock is made again when the log moved on meanwhile, and its first file is cleaned up", async () => {
	const { local, log } = hero();
	writeFileSync(log, line({ kind: "message", id: OLD, at: "2026-12-01T00:00:00.000Z", from: "pilot", text: "old", user: "x" }) + line({ kind: "thread", id: randomUUID(), at: "2026-12-01T00:00:01.000Z", thread: OLD, action: "closed", by: "pilot", user: "x" }));
	let appended = false;
	// The gate runs under the lock, after the delete was prepared: append there as another process would have meanwhile.
	const channel = createKatyChannel(local, {
		apps: () => [],
		gate: async () => {
			if (appended) return;
			appended = true;
			appendFileSync(log, line({ kind: "message", id: "late", at: "2026-12-01T00:00:02.000Z", from: "pilot", text: "late", user: "x" }));
		},
	});
	const deleted = await channel.deleteThread(OLD, PILOT);
	assert.equal("removed" in deleted && deleted.removed, 2);
	const ids = onDisk(log).map((event) => "id" in event && event.id);
	assert.ok(ids.includes("late"), "the append made while the delete was prepared is kept");
	assert.ok(!ids.includes(OLD), "the thread is gone");
	assert.deepEqual(readdirSync(join(local, KATY_DIR)).filter((name) => name.endsWith(".tmp")), [], "no temp file left behind");
});

/** A line of `size` bytes (with its newline): a pilot's message `id`, its text padded with `fill`. */
function sized(id: string, size: number, fill = "x"): string {
	const bare = line({ kind: "message", id, at: "2026-12-01T00:00:00.000Z", from: "pilot", text: "", user: "x" });
	return line({ kind: "message", id, at: "2026-12-01T00:00:00.000Z", from: "pilot", text: fill.repeat(size - bare.length), user: "x" });
}

/** Writes `text` over the log in place (the same inode), its mtime set to the whole second `second` after. */
function inPlace(log: string, text: string, second: number) {
	writeFileSync(log, text);
	utimesSync(log, second, second);
}

const ids = (events: readonly KatyEvent[]) => events.map((event) => "id" in event && event.id);

test("a read sees the log edited in place: other bytes where the last read stopped, or the same length with its mtime put back", async () => {
	const { local, log } = hero();
	const channel = createKatyChannel(local, { apps: () => [] });
	const second = Math.floor(Date.now() / 1000) - 100;
	// Longer, with the same first bytes but others just before where the last read stopped (the inode kept).
	inPlace(log, sized("a", 300) + sized("b", 300), second);
	assert.deepEqual(ids(await channel.events()), ["a", "b"]);
	inPlace(log, sized("a", 300) + sized("B", 300, "y") + sized("c", 300), second);
	assert.deepEqual(ids(await channel.events()), ["a", "B", "c"], "the bytes before where it stopped differ: read whole again");

	// The same length, edited in its middle (neither its first bytes nor its last), the mtime put back: the ctime moved.
	inPlace(log, sized("a", 300) + sized("m", 300) + sized("z", 300), second);
	assert.deepEqual(ids(await channel.events()), ["a", "m", "z"]);
	inPlace(log, sized("a", 300) + sized("M", 300) + sized("z", 300), second);
	assert.equal(statSync(log).mtimeMs, second * 1000, "the mtime is as the last read found it");
	assert.deepEqual(ids(await channel.events()), ["a", "M", "z"], "the ctime moved: read whole again");
});

test("the read's known blind spot: a log edited in place in its middle that also grew is read as appended to (katy never edits it in place)", async () => {
	const { local, log } = hero();
	const channel = createKatyChannel(local, { apps: () => [] });
	inPlace(log, sized("a", 300) + sized("m", 300) + sized("z", 300), Math.floor(Date.now() / 1000));
	assert.deepEqual(ids(await channel.events()), ["a", "m", "z"]);
	// Its first bytes and those before where the read stopped are as they were; it grew, so its times say nothing.
	writeFileSync(log, sized("a", 300) + sized("M", 300) + sized("z", 300) + sized("d", 300));
	assert.deepEqual(ids(await channel.events()), ["a", "m", "z", "d"], "the middle edit is not seen: only the appended line");
	assert.deepEqual(ids(onDisk(log)), ["a", "M", "z", "d"]);
});

test("a delete is renamed in place only over the file it was made from: a same-length edit in place, its mtime put back, is kept", async () => {
	const { local, log } = hero();
	const second = Math.floor(Date.now() / 1000) - 100;
	const closed = line({ kind: "message", id: OLD, at: "2026-12-01T00:00:00.000Z", from: "pilot", text: "old", user: "x" }) + line({ kind: "thread", id: randomUUID(), at: "2026-12-01T00:00:01.000Z", thread: OLD, action: "closed", by: "pilot", user: "x" });
	inPlace(log, closed + sized("f", 300, "x"), second);
	let edited = false;
	const channel = createKatyChannel(local, {
		apps: () => [],
		// Under the lock, after the delete was made: an edit in place that keeps the inode, the length and the mtime.
		gate: async () => {
			if (edited) return;
			edited = true;
			inPlace(log, closed + sized("f", 300, "y"), second);
		},
	});
	await channel.deleteThread(OLD, PILOT);
	const after = onDisk(log);
	assert.deepEqual(ids(after).filter((id) => id !== OLD && after.find((event) => "id" in event && event.id === id)?.kind === "message"), ["f"]);
	assert.match((after.find((event) => "id" in event && event.id === "f") as { text: string }).text, /^y+$/, "the edit made while the delete waited is kept");
	assert.ok(!ids(after).includes(OLD), "the thread is gone");
	assert.deepEqual(readdirSync(join(local, KATY_DIR)).filter((name) => name.endsWith(".tmp")), [], "no temp file left behind");
});

/** A pid that was a process's and is gone now. */
async function deadPid(): Promise<number> {
	const child = spawn(process.execPath, ["-e", ""]);
	await once(child, "exit");
	return child.pid!;
}

test("a slow holder keeps its lock fresh: a waiter is never let in before it is done", async () => {
	const { local, log } = hero();
	// The holder holds 2.5 stale windows, so only its heartbeat (a touch every quarter window) keeps a waiter out; the
	// window is wide enough that a loaded machine (a full suite in parallel) never stalls a beat for a whole one. Staleness
	// is the lock's mtime against the wall clock, so a fake clock can't stand in for it.
	const stale = 1_000;
	let held!: () => void;
	const holds = new Promise<void>((resolve) => { held = resolve; });
	// The gate runs under the lock: the waiter starts only once the slow holder has it, however slow the machine.
	const slow = createKatyChannel(local, { apps: () => [], lockStaleMs: stale, gate: async () => held() });
	const waiter = createKatyChannel(local, { apps: () => [], lockStaleMs: stale });
	const holding = slow.transact(async () => {
		await new Promise((resolve) => setTimeout(resolve, stale * 2.5));
		return { append: [{ kind: "message", id: "slow", at: "2026-12-01T00:00:00.000Z", from: "pilot", text: "slow", user: "x" } as KatyEvent], result: undefined };
	});
	await holds;
	const told = await waiter.tell("after", PILOT);
	await holding;
	assert.deepEqual(ids(onDisk(log)), ["slow", told.id], "the waiter's write came after the slow holder's, never inside it");
	assert.ok(!existsSync(join(local, KATY_DIR, "log.lock")), "the lock is released");
});

test("a lock whose owner's process is gone is taken at once; one with no owner yet only by age", async () => {
	const { local, log } = hero();
	const lock = join(local, KATY_DIR, "log.lock");
	mkdirSync(lock);
	writeFileSync(join(lock, "owner"), `${await deadPid()} gone`);
	const channel = createKatyChannel(local, { apps: () => [] });
	const started = Date.now();
	await channel.tell("past a dead owner", PILOT);
	assert.ok(Date.now() - started < 2_000, "not left to go stale first");
	assert.equal(onDisk(log).length, 1);
	assert.deepEqual(readdirSync(join(local, KATY_DIR)).filter((name) => name.startsWith("log.lock")), [], "the dead one's lock is gone, and ours released");

	// No owner yet (a lock being made, or an older katy's): waited on until it goes, or until it is stale by age.
	mkdirSync(lock);
	const aged = createKatyChannel(local, { apps: () => [], lockStaleMs: 300 });
	const waited = Date.now();
	await aged.tell("past an old lock", PILOT);
	assert.ok(Date.now() - waited >= 250, "waited for it to go stale");
	assert.equal(onDisk(log).length, 2);
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The pilot's messages in the log on disk, in order. */
const texts = (log: string) => onDisk(log).flatMap((event) => event.kind === "message" ? [event.text] : []);

/** Holds the log's lock, on a channel of its own, until `release`: `has` once it holds it, `done` once it let go. */
function holder(local: string) {
	let taken!: () => void;
	let release!: () => void;
	const has = new Promise<void>((resolve) => { taken = resolve; });
	const until = new Promise<void>((resolve) => { release = resolve; });
	const done = createKatyChannel(local, { apps: () => [], gate: async () => taken() }).transact(async () => {
		await until;
		return { append: [{ kind: "message", id: randomUUID(), at: "2026-12-01T00:00:00.000Z", from: "pilot", text: "held", user: "test-pilot" } as KatyEvent], result: undefined };
	});
	return { has, release, done };
}

/** Writes `count` messages back to back on a channel of its own: each takes the lock again as soon as the last let go. */
async function hog(local: string, count: number) {
	const channel = createKatyChannel(local, { apps: () => [] });
	for (let n = 0; n < count; n++) await channel.tell(`hog ${n}`, PILOT);
}

test("the lock is fair within a process: a writer waiting for it goes before one that keeps taking it again", async () => {
	const { local, log } = hero();
	const held = holder(local);
	await held.has;
	const waiter = createKatyChannel(local, { apps: () => [] }).tell("the waiter", PILOT);
	await sleep(100);
	const hogging = hog(local, 10);
	held.release();
	await Promise.all([held.done, waiter, hogging]);
	assert.deepEqual(texts(log).slice(0, 3), ["held", "the waiter", "hog 0"], "the waiter, in line first, went next");
});

test("the lock is fair between processes: one waiting in another process goes before this one taking it again", async () => {
	const { local, log } = hero();
	const held = holder(local);
	await held.has;
	const channelUrl = new URL("./channel.ts", import.meta.url).href;
	const child = `const { createKatyChannel } = await import(process.argv[1]);
await createKatyChannel(process.argv[2], { apps: () => [] }).tell("the other process", { user: "test-pilot" });`;
	const other = run(process.execPath, ["--input-type=module", "-e", child, channelUrl, local]);
	// The other process, finding the lock held, waits its turn by a ticket.
	const queue = join(local, KATY_DIR, "log.queue");
	for (let tries = 0; !(existsSync(queue) && readdirSync(queue).length > 0); tries++) {
		assert.ok(tries < 6_000, "the other process took a ticket");
		await sleep(5);
	}
	// This process keeps taking the lock again, its next call already in line as the holder lets go.
	const hogging = hog(local, 10);
	held.release();
	await Promise.all([held.done, other, hogging]);
	assert.deepEqual(texts(log).slice(0, 3), ["held", "the other process", "hog 0"], "the other process, waiting longest, went next");
	assert.deepEqual(readdirSync(queue), [], "no ticket left behind");
});

test("a waiter waits out a lock that keeps changing hands, however long; one held that long by one process is refused busy, saying who held it", async () => {
	const { local, log } = hero();
	const lock = join(local, KATY_DIR, "log.lock");
	// Another process's turns (a live pid: the test runner's), one after another, for longer than the waiter's budget.
	mkdirSync(lock);
	writeFileSync(join(lock, "owner"), `${process.ppid} turn-0`);
	const started = Date.now();
	const waiting = createKatyChannel(local, { apps: () => [], lockWaitMs: 2_000 }).tell("after the turns", PILOT);
	for (let n = 1; Date.now() - started < 3_000; n++) {
		await sleep(100);
		writeFileSync(join(lock, "owner"), `${process.ppid} turn-${n}`);
	}
	rmSync(lock, { recursive: true });
	await waiting;
	assert.ok(Date.now() - started >= 3_000, "waited past its budget while the lock moved");
	assert.deepEqual(texts(log), ["after the turns"]);

	// One process holds it, alive and fresh, and never lets go: refused, naming it, and nothing written.
	mkdirSync(lock);
	writeFileSync(join(lock, "owner"), `${process.ppid} stuck`);
	await assert.rejects(createKatyChannel(local, { apps: () => [], lockWaitMs: 300 }).tell("never", PILOT), (error: Error & { code?: string; status?: number }) => {
		assert.deepEqual([error.code, error.status], ["busy", 503]);
		assert.match(error.message, new RegExp(`^Katy's log is locked by another process \\(pid ${process.ppid}, held \\d+\\.\\d s\\), and nothing has moved for 0\\.3 s; 0 other processes are waiting\\. Try again shortly\\.$`));
		return true;
	});
	rmSync(lock, { recursive: true });
	assert.deepEqual(texts(log), ["after the turns"]);
	assert.deepEqual(readdirSync(join(local, KATY_DIR, "log.queue")), [], "its ticket went with it");
});

test("a waiter's ticket left by a process that is gone, or untouched for the stale window, is swept: it holds no one up", async () => {
	const { local, log } = hero();
	const queue = join(local, KATY_DIR, "log.queue");
	mkdirSync(queue);
	const gone = `000000000000001-${await deadPid()}-${randomUUID()}`;
	const untouched = `000000000000002-${process.ppid}-${randomUUID()}`;
	writeFileSync(join(queue, gone), "");
	writeFileSync(join(queue, untouched), "");
	const old = Date.now() / 1000 - 60;
	utimesSync(join(queue, untouched), old, old);
	// The lock is held for a moment, so this writer looks at the queue and waits its turn.
	const held = holder(local);
	await held.has;
	const started = Date.now();
	const told = createKatyChannel(local, { apps: () => [], lockWaitMs: 5_000 }).tell("past the old tickets", PILOT);
	await sleep(50);
	held.release();
	await Promise.all([held.done, told]);
	assert.ok(Date.now() - started < 5_000, "not held up by the old tickets");
	assert.deepEqual(texts(log), ["held", "past the old tickets"]);
	assert.deepEqual(readdirSync(queue), [], "both swept");
});

test("only regular files named as tickets are tickets: anything else in the queue is neither waited on nor swept, and a linked queue is never read through", async () => {
	const { local, log } = hero();
	const queue = join(local, KATY_DIR, "log.queue");
	mkdirSync(queue);
	// Sorted before any ticket, fresh or old: a stray file, a stray directory, and a directory named like a ticket.
	const old = Date.now() / 1000 - 60;
	writeFileSync(join(queue, ".DS_Store"), "");
	writeFileSync(join(queue, ".old-note"), "");
	utimesSync(join(queue, ".old-note"), old, old);
	mkdirSync(join(queue, ".stray"));
	const dirTicket = `000000000000001-${process.ppid}-${randomUUID()}`;
	mkdirSync(join(queue, dirTicket));
	const held = holder(local);
	await held.has;
	const told = createKatyChannel(local, { apps: () => [], lockWaitMs: 1_000 }).tell("past the strays", PILOT);
	await sleep(50);
	held.release();
	await Promise.all([held.done, told]);
	assert.deepEqual(texts(log), ["held", "past the strays"], "not held up by them");
	assert.deepEqual(readdirSync(queue).sort(), [".DS_Store", ".old-note", ".stray", dirTicket].sort(), "none of them swept");

	// A queue that is a link: what it points at is never read as tickets, swept or written to.
	const elsewhere = tempDir("katy-log-lock-elsewhere-");
	const oldTicket = `000000000000001-${await deadPid()}-${randomUUID()}`;
	writeFileSync(join(elsewhere, oldTicket), "");
	utimesSync(join(elsewhere, oldTicket), old, old);
	rmSync(queue, { recursive: true });
	symlinkSync(elsewhere, queue);
	const again = holder(local);
	await again.has;
	const linked = createKatyChannel(local, { apps: () => [], lockWaitMs: 1_000 }).tell("past a linked queue", PILOT);
	await sleep(50);
	again.release();
	await Promise.all([again.done, linked]);
	assert.deepEqual(texts(log), ["held", "past the strays", "held", "past a linked queue"]);
	assert.deepEqual(readdirSync(elsewhere), [oldTicket], "the linked directory is untouched");
});

test("a waiter that gives up leaves the line: the one behind it goes next once the holder lets go", async () => {
	const { local, log } = hero();
	const held = holder(local);
	await held.has;
	const quitter = createKatyChannel(local, { apps: () => [], lockWaitMs: 200 }).tell("gave up", PILOT).then(() => "written", (error: { code?: string }) => error.code);
	await sleep(20);
	const patient = createKatyChannel(local, { apps: () => [] }).tell("waited", PILOT);
	assert.equal(await quitter, "busy");
	held.release();
	await Promise.all([held.done, patient]);
	assert.deepEqual(texts(log), ["held", "waited"]);
});

test("a rewrite sweeps the temp files of a process that died before its rename, a minute on", async () => {
	const { local } = hero();
	const dir = join(local, KATY_DIR);
	const dead = await deadPid();
	const name = (pid: number) => `log.jsonl.${pid}.${randomUUID()}.tmp`;
	const old = Date.now() / 1000 - 120;
	const files = { deadOld: name(dead), deadNew: name(dead), liveOld: name(process.ppid), other: `claim.json.${dead}.${randomUUID()}.tmp` };
	for (const file of Object.values(files)) writeFileSync(join(dir, file), "{}\n");
	for (const file of [files.deadOld, files.liveOld, files.other]) utimesSync(join(dir, file), old, old);
	await createKatyChannel(local, { apps: () => [] }).rewrite((text) => ({ text, aside: false, before: 0, after: 0 }));
	const left = new Set(readdirSync(dir));
	assert.ok(!left.has(files.deadOld), "a dead process's old temp file is swept");
	assert.ok(left.has(files.deadNew), "a fresh one is kept");
	assert.ok(left.has(files.liveOld), "a live process's is kept");
	assert.ok(left.has(files.other), "only the log's temp files");
});
