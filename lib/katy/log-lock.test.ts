import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createKatyChannel, KATY_DIR, type KatyEvent } from "./channel.ts";

/**
 * The log's lock is held briefly (the log read and folded before it is taken, only what was appended meanwhile read under
 * it), and still a rewrite never loses an append: appenders in this process and in others race a thread delete.
 */
const PILOT = { user: "test-pilot" };
const run = promisify(execFile);
const OLD = "0e0e0e0e-0000-4000-8000-000000000001";

function hero(t: { after: (fn: () => void) => void }) {
	const local = mkdtempSync(join(tmpdir(), "katy-log-lock-"));
	t.after(() => rmSync(local, { recursive: true, force: true }));
	mkdirSync(join(local, KATY_DIR), { recursive: true });
	return { local, log: join(local, KATY_DIR, "log.jsonl") };
}

/** The log as it is on disk, read afresh (no process's cache). */
function onDisk(log: string): KatyEvent[] {
	return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as KatyEvent);
}

const line = (event: Record<string, unknown>) => JSON.stringify(event) + "\n";

test("a rewrite never loses an append: parallel appenders, here and in other processes, race thread deletes", async (t) => {
	const { local, log } = hero(t);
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
	// In other processes: each appends with no cache of this one's.
	const channelUrl = new URL("./channel.ts", import.meta.url).href;
	const child = `const { createKatyChannel } = await import(process.argv[1]);
const channel = createKatyChannel(process.argv[2], { apps: () => [] });
const ids = [];
for (let n = 0; n < 15; n++) { await new Promise((resolve) => setTimeout(resolve, 3)); ids.push((await channel.tell("process " + process.argv[3] + " message " + n, { user: "test-pilot" })).id); }
console.log(JSON.stringify(ids));`;
	const there = Array.from({ length: 3 }, (_, writer) => run(process.execPath, ["--input-type=module", "-e", child, channelUrl, local, String(writer)]).then(({ stdout }) => JSON.parse(stdout) as string[]));
	// The rewriter, until every appender is done: the thread deletes, then raw rewrites (a state restore's), each dropping one
	// filler line, so the whole log is rewritten again and again while the appends go on.
	let appending = true;
	let dropped = 0;
	const rewriter = (async () => {
		const channel = createKatyChannel(local, { apps: () => [] });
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
	assert.equal(told.length + fromThere.flat().length, 6 * 15 + 3 * 15);
	const tags = new Set(events.flatMap((event) => event.kind === "tag" ? [event.thread] : []));
	assert.deepEqual(tagged.filter((id) => !tags.has(id)), [], "every tag is in the log");
	for (const id of closed) {
		assert.ok(!events.some((event) => "id" in event && event.id === id), `${id}'s message went with its thread`);
		assert.equal(events.filter((event) => event.kind === "thread" && event.thread === id && event.action === "deleted").length, 1, `${id} has one tombstone`);
	}
	assert.equal(events.filter((event) => event.kind === "signal" && event.type === "activity").length, 2_000 - dropped, "the rest of the log is kept");
	assert.equal(new Set(events.flatMap((event) => "id" in event ? [event.id] : [])).size, events.filter((event) => "id" in event).length, "nothing doubled");
	// A fresh process's read and this one's cached read agree.
	assert.deepEqual(await createKatyChannel(local, { apps: () => [] }).events(), events);
});

test("a read parses only what was appended since, and sees a rewrite, a line finished later and a lost log", async (t) => {
	const { local, log } = hero(t);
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

test("a delete prepared before the lock is made again when the log moved on meanwhile, and its first file is cleaned up", async (t) => {
	const { local, log } = hero(t);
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
