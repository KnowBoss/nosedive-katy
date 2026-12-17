import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createKatyChannel, fold, type KatyChannel, type KatyEvent } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { readLogIndex, readSegment, writeSegment } from "./log-archive.ts";
import { planRotation, rotateAtRest, rotateLog, threadHistory, unarchived, ROTATE_EVERY_MS } from "./rotate.ts";
import { CONVERSATION, saveState, stateConfig } from "./state.ts";
import { findHero, heroChannel } from "./hero.ts";
import { rotatedText, windDownStep } from "./winddown.ts";
import { makeHero, tempDir } from "./test-hero.ts";

// Katy's log rotates (katy-rpc 1.26.79): whole closed threads, quiet for more than a few days, move to a dated archive
// beside the live log; nothing is lost, and an archived thread comes back live when anything acts on it.

const DAY = 24 * 3_600_000;
const T0 = Date.parse("2026-12-01T09:00:00.000Z");
const NOW = T0 + 10 * DAY;
const iso = (ms: number) => new Date(ms).toISOString();
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
const pilot = { user: "test-pilot" };

const say = (n: number, at: number, thread?: string, title?: string): KatyEvent => ({ kind: "message", id: id(n), at: iso(at), from: "katy", text: `katy ${n}`, session: "s1", ...(thread ? { thread } : {}), ...(title ? { title } : {}) });
const tell = (n: number, at: number, thread?: string): KatyEvent => ({ kind: "message", id: id(n), at: iso(at), from: "pilot", text: `pilot ${n}`, user: "test-pilot", ...(thread ? { thread } : {}) });
const close = (n: number, at: number, thread: string): KatyEvent => ({ kind: "thread", id: id(n), at: iso(at), thread, action: "closed", by: "katy", session: "s1" });
const heard = (at: number, ...ids: string[]): KatyEvent[] => [{ kind: "read", at: iso(at), ids, link: "l1" }, { kind: "ack", at: iso(at), ids, session: "s1", via: "wait", link: "l1" }];

/** A thread katy started, the pilot answered (heard), and katy closed: everything about it settled. */
const settled = (n: number, at: number): KatyEvent[] => [say(n, at, undefined, `thread ${n}`), tell(n + 1, at + 60_000, id(n)), ...heard(at + 61_000, id(n + 1)), say(n + 2, at + 62_000, id(n)), close(n + 3, at + 120_000, id(n))];

const text = (events: readonly KatyEvent[]) => events.map((event) => JSON.stringify(event) + "\n").join("");
const lines = (body: string) => body.split("\n").filter(Boolean);

function channelWith(events: readonly KatyEvent[], now = NOW): { channel: KatyChannel; local: string; file: string } {
	const local = tempDir("katy-rotate-");
	mkdirSync(join(local, "katy"), { recursive: true });
	const file = join(local, "katy", "log.jsonl");
	writeFileSync(file, text(events));
	return { channel: createKatyChannel(local, { now: () => now, apps: () => [] }), local, file };
}

/** The log the selection tests use: one thread of each kind, A and H the only ones due. */
function mixedLog(): KatyEvent[] {
	const D = id(400);
	const E = id(500);
	return [
		{ kind: "connect", at: iso(T0), session: "s1", harness: "claude-code", host: "h", link: "l1" },
		// A: closed ten days ago, settled: moves, with the read and ack of its own items.
		...settled(100, T0),
		// H: the same, later: moves too.
		...settled(800, T0 + DAY),
		// B: closed a day ago: too recent.
		...settled(200, NOW - DAY),
		// C: old, but open (a parked thread is open too).
		say(300, T0, undefined, "still open"),
		// D: closed with its Decide unanswered.
		{ kind: "question", id: D, at: iso(T0), text: "which?", options: [{ id: id(401), label: "this" }, { id: id(402), label: "that" }], session: "s1", title: "a decide" },
		close(403, T0 + 60_000, D),
		// E: the pilot's message katy never heard, closed by the pilot.
		tell(500, T0),
		{ kind: "thread", id: id(501), at: iso(T0 + 60_000), thread: E, action: "closed", by: "pilot", user: "test-pilot" },
		// F: a deleted thread's tombstone.
		{ kind: "thread", id: id(600), at: iso(T0), thread: id(601), action: "deleted", by: "pilot", count: 3, user: "test-pilot" },
		// In no thread: an approval card, the pilot's presence.
		{ kind: "signal", id: id(700), at: iso(T0), type: "approval-request", data: { approval: id(701), expiresAt: iso(T0 + 60_000) } },
		{ kind: "signal", id: id(702), at: iso(T0), type: "presence", data: { presence: "here", from: "here" }, user: "test-pilot" },
		// A read naming A's item and E's: E stays, so it stays.
		{ kind: "read", at: iso(T0 + 3 * 60_000), ids: [id(101), E], link: "l1" },
		// I: its close, its last event, a minute over 3 days ago: due.
		...settled(900, NOW - 3 * DAY - 3 * 60_000),
	];
}

test("selection: only closed, settled threads quiet for more than the days move, whole, with the reads and acks all of whose items move", () => {
	const events = mixedLog();
	const plan = planRotation(text(events), { now: NOW });
	assert.deepEqual([...plan.threads.keys()].sort(), [id(100), id(800), id(900)].sort(), "A and H, and one closed just over 3 days ago");
	const moved = lines(plan.moved).map((line) => JSON.parse(line) as KatyEvent);
	const kept = lines(plan.kept).map((line) => JSON.parse(line) as KatyEvent);
	assert.equal(moved.length + kept.length, events.length, "every line is in one or the other");
	assert.deepEqual([plan.events.moved, plan.events.kept], [moved.length, kept.length]);
	for (const n of [100, 101, 102, 103, 800, 801, 802, 803]) assert.ok(moved.some((event) => "id" in event && event.id === id(n)), `${n} moves`);
	assert.equal(moved.filter((event) => event.kind === "read" || event.kind === "ack").length, 6, "each settled thread's own read and ack");
	for (const n of [200, 300, 400, 403, 500, 501, 600, 700, 702]) assert.ok(kept.some((event) => "id" in event && event.id === id(n)), `${n} stays`);
	assert.ok(kept.some((event) => event.kind === "read" && event.ids.includes(id(500))), "a read naming a staying item stays");
	assert.ok(kept.some((event) => event.kind === "connect"));
	// The lines are the log's own, unchanged and in order.
	const all = lines(text(events));
	const out = new Set(lines(plan.moved));
	assert.equal(plan.kept, all.filter((line) => !out.has(line)).map((line) => `${line}\n`).join(""));
	assert.equal(plan.moved, all.filter((line) => out.has(line)).map((line) => `${line}\n`).join(""));
	assert.deepEqual([...planRotation(text(events), { now: NOW, days: 0 }).threads.keys()].sort(), [id(100), id(200), id(800), id(900)].sort(), "--days 0: every settled closed thread");
	assert.equal(planRotation(text(events), { now: NOW, days: 30 }).threads.size, 0);
});

test("a thread once parked moves whole: its park and unpark go with it, and a parked thread never moves", () => {
	const A = id(100);
	const C = id(300);
	const park = (n: number, at: number, thread: string, parked: boolean): KatyEvent => ({ kind: "park", id: id(n), at: iso(at), thread, parked, by: "pilot", user: "test-pilot" } as KatyEvent);
	const events = [say(100, T0, undefined, "parked a while"), park(104, T0 + 1_000, A, true), park(105, T0 + 2_000, A, false), close(106, T0 + 3_000, A), say(300, T0, undefined, "still parked"), park(301, T0 + 1_000, C, true)];
	const plan = planRotation(text(events), { now: NOW });
	assert.deepEqual([...plan.threads.keys()], [A]);
	for (const n of [104, 105]) assert.ok(plan.moved.includes(id(n)), `A's park ${n} moves with it`);
	assert.ok(plan.kept.includes(id(301)) && plan.kept.includes(id(300)), "the parked thread stays");
});

test("a log with a line that isn't JSON is refused; a last line cut short is kept as it is, last", () => {
	assert.throws(() => planRotation(`${text(settled(100, T0))}{oops\n${text([say(1, T0)])}`, { now: NOW }), /isn't JSON/);
	const plan = planRotation(`${text(settled(100, T0))}{"kind":"mess`, { now: NOW });
	assert.equal(plan.threads.size, 1);
	assert.equal(plan.kept, `{"kind":"mess`);
});

test("rotate writes a dated segment of the exact lines, read back, then the live log without them; nothing due writes nothing", async () => {
	const events = mixedLog();
	const { channel, local, file } = channelWith(events);
	const before = readFileSync(file, "utf8");
	const plan = planRotation(before, { now: NOW });
	const first = await rotateLog(channel);
	assert.deepEqual([first.threads, first.events, first.before.events, first.after.events], [3, plan.events.moved, events.length, events.length - plan.events.moved]);
	assert.ok(first.archive?.endsWith("katy/archive/log-2026-12-11.jsonl"), first.archive ?? "no archive");
	const archive = join(local, "katy", "archive");
	assert.equal(readFileSync(join(archive, "log-2026-12-11.jsonl"), "utf8"), plan.moved, "the segment holds the moved lines as they were");
	assert.equal(readFileSync(file, "utf8"), plan.kept, "the live log keeps the rest as it was");
	assert.ok(first.after.bytes < first.before.bytes);
	const index = readLogIndex(join(local, "katy"));
	assert.deepEqual(Object.keys(index.threads).sort(), [id(100), id(800), id(900)].sort());
	assert.equal(index.threads[id(100)]!.segment, "log-2026-12-11.jsonl");
	assert.equal(index.rotatedAt, iso(NOW));
	// The folded conversation of what stays is as it was.
	const folded = fold(await channel.events());
	assert.deepEqual([...folded.threads.keys()].sort(), [...fold(events).threads.keys()].filter((t) => ![id(100), id(800), id(900)].includes(t)).sort());

	const again = await rotateLog(channel);
	assert.deepEqual([again.threads, again.archive], [0, null]);
	assert.deepEqual(readdirSync(archive).filter((name) => name.endsWith(".jsonl")), ["log-2026-12-11.jsonl"], "no empty segment");

	// A second rotation the same day with something due: a new segment, the first never touched.
	const later = createKatyChannel(local, { now: () => NOW + 3_600_000, apps: () => [] });
	const B = await rotateLog(later, { days: 0 });
	assert.equal(B.threads, 1);
	assert.deepEqual(readdirSync(archive).filter((name) => name.endsWith(".jsonl")).sort(), ["log-2026-12-11-2.jsonl", "log-2026-12-11.jsonl"]);
	assert.equal(readFileSync(join(archive, "log-2026-12-11.jsonl"), "utf8"), plan.moved);
});

test("never loses an append: one made after the snapshot is kept, and a thread it touches doesn't move", async () => {
	const A = id(100);
	const H = id(800);
	const { channel, local, file } = channelWith([...settled(100, T0), ...settled(800, T0)]);
	let late: { id: string } | undefined;
	let fresh: { id: string } | undefined;
	// Between the snapshot (outside the lock) and the rewrite (under it), the pilot writes in A and starts a thread.
	const racing: KatyChannel = {
		...channel,
		rewrite: async (change) => {
			late = await channel.tell("a late word in A", pilot, { thread: A }) as { id: string };
			fresh = await channel.tell("a new thread", pilot) as { id: string };
			return channel.rewrite(change);
		},
	};
	const result = await rotateLog(racing);
	assert.deepEqual([result.threads, readLogIndex(join(local, "katy")).threads[H]?.segment], [1, "log-2026-12-11.jsonl"], "H moved, planned again under the lock");
	const live = readFileSync(file, "utf8");
	assert.ok(live.includes(late!.id) && live.includes(fresh!.id), "both appends survive");
	for (const n of [100, 101, 102, 103]) assert.ok(live.includes(id(n)), `A's ${n} stays live: the late word reopened it`);
	assert.ok(!live.includes(id(801)), "H's moved");
});

test("never loses an append: appends racing a rotation all land, and every event is live or archived exactly once", async () => {
	const settledLog = Array.from({ length: 40 }, (_, n) => settled(1000 + n * 10, T0 + n * 60_000)).flat();
	const { channel, local, file } = channelWith(settledLog);
	const writes = Array.from({ length: 30 }, (_, n) => channel.tell(`racing ${n}`, pilot));
	const [rotated, ...told] = await Promise.all([rotateLog(channel), ...writes]);
	const live = lines(readFileSync(file, "utf8"));
	const archived = readdirSync(join(local, "katy", "archive")).filter((name) => name.endsWith(".jsonl")).flatMap((name) => lines(readFileSync(join(local, "katy", "archive", name), "utf8")));
	for (const each of told as { id: string }[]) assert.equal(live.filter((line) => line.includes(each.id)).length, 1, `${each.id} is live once`);
	assert.equal(rotated.threads, 40);
	const all = [...live, ...archived];
	assert.equal(all.length, settledLog.length + 30, "every line, live or archived");
	assert.equal(new Set(all).size, all.length, "no line twice");
	for (const event of settledLog) assert.equal(all.filter((line) => line === JSON.stringify(event)).length, 1);
});

test("history by id after rotation: the archived thread is read from its segment, read only; lists drop it", async () => {
	const { channel, local } = channelWith(mixedLog());
	await rotateLog(channel);
	const A = id(100);
	assert.ok(!(await channel.threads()).some((thread) => thread.id === A), "the list reads the live log");
	const history = await threadHistory(channel, A);
	assert.ok(history.archived?.endsWith("katy/archive/log-2026-12-11.jsonl"), history.archived ?? "not archived");
	assert.ok(existsSync(join(local, "katy", "archive", "log-2026-12-11.jsonl")));
	assert.deepEqual([history.thread.state, history.thread.title], ["resolved", "thread 100"]);
	assert.deepEqual(history.items.map((item) => "id" in item ? item.id : item.kind), [id(100), id(101), id(102), id(103)]);
	const pilotsWord = history.items.find((item) => "id" in item && item.id === id(101));
	assert.equal(pilotsWord && "status" in pilotsWord ? pilotsWord.status : null, "heard", "its read and ack came along");
	assert.ok(!(await channel.threads()).some((thread) => thread.id === A), "reading brought nothing back");
	const live = await threadHistory(channel, id(300));
	assert.equal(live.archived, null);
	await assert.rejects(threadHistory(channel, id(9999)), /no such thread/);
});

test("reopening an archived thread brings its events back, placed by time, its items still heard; the index forgets it", async () => {
	const { channel, local, file } = channelWith(mixedLog());
	await rotateLog(channel);
	const A = id(100);
	const reopened = await channel.reopen(A, pilot) as { action: string; thread: string };
	assert.deepEqual([reopened.action, reopened.thread], ["reopened", A]);
	const thread = (await channel.threads()).find((each) => each.id === A)!;
	assert.deepEqual([thread.state, thread.title], ["open", "thread 100"]);
	const word = (await channel.items()).find((item) => "id" in item && item.id === id(101));
	assert.equal(word && "status" in word ? word.status : null, "heard", "katy isn't handed the pilot's old word again");
	assert.equal(Object.hasOwn(readLogIndex(join(local, "katy")).threads, A), false);
	// Placed by time: A's events in their order, before the reopen, which is last.
	const live = lines(readFileSync(file, "utf8")).map((line) => JSON.parse(line) as KatyEvent);
	const order = live.flatMap((event, at) => "id" in event && [id(100), id(101), id(102), id(103)].includes(event.id) ? [at] : []);
	assert.deepEqual(order, [...order].sort((x, y) => x - y));
	assert.equal(order.length, 4);
	const last = live.at(-1)!;
	assert.deepEqual([last.kind, last.kind === "thread" ? last.action : null], ["thread", "reopened"]);
	assert.ok(order.at(-1)! < live.length - 1);
	assert.equal((await threadHistory(channel, A)).archived, null);

	// Katy's word in another archived thread, by id, brings it back too.
	await channel.connect("s1", "claude-code");
	const H = id(800);
	await channel.say("s1", "back to this", { thread: H });
	const h = (await channel.threads()).find((each) => each.id === H)!;
	assert.deepEqual([h.title, h.state], ["thread 800", "resolved"], "its title and history are back; katy's word alone doesn't reopen it");
	assert.equal((await threadHistory(channel, H)).items.length, 5);
});

test("a restore leaves out threads archived here, unless the state has newer activity in them", () => {
	const local = tempDir("katy-rotate-");
	const katy = join(local, "katy");
	const ref = [...settled(100, T0), ...settled(200, T0), say(300, T0)];
	const index = { threads: { [id(100)]: { segment: "log-2026-12-11.jsonl", last: iso(T0 + 120_000) }, [id(200)]: { segment: "log-2026-12-11.jsonl", last: iso(T0 + 120_000) } } };
	mkdirSync(join(katy, "archive"), { recursive: true });
	writeFileSync(join(katy, "archive", "log-index.json"), JSON.stringify(index));
	const taken = [...ref, tell(250, NOW, id(200))];
	const kept = unarchived(katy, taken);
	assert.ok(!kept.some((event) => "id" in event && [id(100), id(101), id(102), id(103)].includes(event.id)), "A stays archived");
	assert.ok(!kept.some((event) => (event.kind === "read" || event.kind === "ack") && event.ids.includes(id(101))), "its read and ack too");
	for (const n of [200, 201, 202, 203, 250, 300]) assert.ok(kept.some((event) => "id" in event && event.id === id(n)), `${n}: B was taken up again elsewhere, so it comes back whole`);
	assert.deepEqual(unarchived(join(local, "none"), ref), ref, "no archive: everything");
});

const sh = (dir: string, ...args: string[]) => {
	const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(res.status, 0, res.stderr);
	return res.stdout.trim();
};

test("state: a save keeps archived threads on the ref; a restore doesn't bring them back, but brings back one taken up elsewhere", async () => {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = tempDir("katy-hero-b-");
	assert.equal(spawnSync("git", ["clone", "-q", remote, b], { encoding: "utf8" }).status, 0);
	for (const dir of [a, b]) {
		sh(dir, "config", "user.email", "pilot@example.com");
		sh(dir, "config", "user.name", "Pilot");
	}
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" };
	const on = (dir: string, now = NOW) => (name: string, params: Record<string, unknown> = {}) => runCommand(name, params, { cwd: dir, env, now: () => now });
	const logOf = (dir: string) => readFileSync(join(dir, ".nosedive", "local", "katy", "log.jsonl"), "utf8");
	mkdirSync(join(a, ".nosedive", "local", "katy"), { recursive: true });
	writeFileSync(join(a, ".nosedive", "local", "katy", "log.jsonl"), text([...settled(100, T0), ...settled(200, T0), say(300, NOW - 60_000, undefined, "today's")]));
	await on(a)("save-state");
	const rotated = (await on(a)("log", { rotate: true })).rotated as { threads: number };
	assert.equal(rotated.threads, 2);
	assert.equal((await on(a)("save-state")).error, undefined, "a save after rotation isn't refused");
	const onRef = sh(remote, "show", `refs/nosedive/pilot/test-pilot/state:${CONVERSATION}`);
	assert.ok(onRef.includes(id(101)) && onRef.includes(id(201)), "the ref keeps the archived threads");
	await on(a)("restore-state");
	assert.ok(!logOf(a).includes(id(101)) && !logOf(a).includes(id(201)), "a restore here leaves them archived");

	// Another machine has them all, and takes B up again; this machine's next restore brings B back, whole.
	await on(b)("restore-state");
	assert.ok(logOf(b).includes(id(101)));
	await on(b, NOW + 60_000)("reopen", { thread: id(200), pilot: "test-pilot" });
	await on(b, NOW + 60_000)("save-state");
	await on(a, NOW + 120_000)("restore-state");
	const back = logOf(a);
	for (const n of [200, 201, 202, 203]) assert.ok(back.includes(id(n)), `B's ${n} is live again`);
	assert.ok(!back.includes(id(101)), "A stays archived");
	assert.equal((await on(a)("log", { thread: id(200) })).archived, null);
});

test("state: a thread rotated before any save still goes on the ref, and a fresh machine's restore has it", async () => {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = tempDir("katy-hero-b-");
	assert.equal(spawnSync("git", ["clone", "-q", remote, b], { encoding: "utf8" }).status, 0);
	for (const dir of [a, b]) {
		sh(dir, "config", "user.email", "pilot@example.com");
		sh(dir, "config", "user.name", "Pilot");
	}
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" };
	const on = (dir: string) => (name: string, params: Record<string, unknown> = {}) => runCommand(name, params, { cwd: dir, env, now: () => NOW });
	const logOf = (dir: string) => readFileSync(join(dir, ".nosedive", "local", "katy", "log.jsonl"), "utf8");
	mkdirSync(join(a, ".nosedive", "local", "katy"), { recursive: true });
	writeFileSync(join(a, ".nosedive", "local", "katy", "log.jsonl"), text([...settled(100, T0), say(300, NOW - 60_000, undefined, "today's")]));
	// Rotated first: A was never on the ref, and is in no live log anywhere now.
	assert.equal(((await on(a)("log", { rotate: true })).rotated as { threads: number }).threads, 1);
	assert.ok(!logOf(a).includes(id(101)));
	assert.equal((await on(a)("save-state")).error, undefined);
	const onRef = sh(remote, "show", `refs/nosedive/pilot/test-pilot/state:${CONVERSATION}`);
	for (const n of [100, 101, 102, 103, 300]) assert.ok(onRef.includes(id(n)), `${n} is on the ref`);
	// Another machine, fresh: its restore has A, live, and its history.
	await on(b)("restore-state");
	for (const n of [100, 101, 102, 103, 300]) assert.ok(logOf(b).includes(id(n)), `${n} restored`);
	const history = await on(b)("log", { thread: id(100) }) as { archived: string | null; items: unknown[] };
	assert.deepEqual([history.archived, history.items.length], [null, 4]);
	// A second save here adds nothing twice; this machine's restore still leaves A archived.
	assert.equal((await on(a)("save-state")).error, undefined);
	assert.equal(sh(remote, "show", `refs/nosedive/pilot/test-pilot/state:${CONVERSATION}`).split(id(101)).length - 1, 3, "A's pilot word, and its read and ack, once each");
	await on(a)("restore-state");
	assert.ok(!logOf(a).includes(id(101)));
});

test("state: a save reads the live log and the archive as one snapshot, so a revive between the reads can't drop the thread", async () => {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	sh(a, "config", "user.email", "pilot@example.com");
	sh(a, "config", "user.name", "Pilot");
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" };
	const file = join(a, ".nosedive", "local", "katy", "log.jsonl");
	mkdirSync(join(a, ".nosedive", "local", "katy"), { recursive: true });
	writeFileSync(file, text([...settled(100, T0), say(300, NOW - 60_000, undefined, "today's")]));
	// Rotated before any save: A is only in this machine's archive.
	assert.equal(((await runCommand("log", { rotate: true }, { cwd: a, env, now: () => NOW })).rotated as { threads: number }).threads, 1);
	const hero = findHero(a, { NOSEDIVE_HERO: "" });
	const config = await stateConfig(hero, { KATY_STATE_PILOT: "test-pilot" });
	const A = id(100);
	// The pilot reopens A just after the save read the live log: started outside the save's lock (its own async context).
	let go!: () => void;
	const asked = new Promise<void>((resolve) => (go = resolve));
	const reviving = asked.then(() => heroChannel(hero).reopen(A, pilot));
	let revivedBetween: boolean | undefined;
	const saved = await saveState(hero, heroChannel(hero), config, "racing", {
		afterLogRead: async () => {
			go();
			revivedBetween = await Promise.race([reviving.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300))]);
		},
	});
	assert.equal(saved.error, undefined);
	const onRef = sh(remote, "show", `refs/nosedive/pilot/test-pilot/state:${CONVERSATION}`);
	for (const n of [100, 101, 102, 103, 300]) assert.ok(onRef.includes(id(n)), `${n} is on the ref`);
	assert.equal(revivedBetween, false, "the revive waited for the save's lock");
	// The revive ran once the lock was free: A is live here again, and out of the archive.
	await reviving;
	assert.ok(readFileSync(file, "utf8").includes(id(101)));
	assert.equal(Object.hasOwn(readLogIndex(join(a, ".nosedive", "local", "katy")).threads, A), false);
});

test("log --rotate is a guarded write: refused to a stray caller while katy is claimed; log and log --thread stay open", async () => {
	const hero = makeHero();
	const file = join(hero, ".nosedive", "local", "katy", "log.jsonl");
	mkdirSync(join(hero, ".nosedive", "local", "katy"), { recursive: true });
	writeFileSync(file, text(settled(100, Date.now() - 10 * DAY)));
	const env = { cwd: hero, env: { ...process.env, NOSEDIVE_HERO: "" } };
	await runCommand("connect", { session: "s1", harness: "claude-code" }, env);
	await assert.rejects(runCommand("log", { rotate: true }, { ...env, writer: {} }), { code: "not-katy" });
	assert.ok(readFileSync(file, "utf8").includes(id(101)), "nothing moved");
	assert.equal(((await runCommand("log", {}, { ...env, writer: {} })) as { log: { events: number } }).log.events > 0, true);
	assert.equal(((await runCommand("log", { thread: id(100) }, { ...env, writer: {} })) as { archived: string | null }).archived, null);
	assert.equal(((await runCommand("log", { rotate: true }, { ...env, writer: { session: "s1" } })).rotated as { threads: number }).threads, 1, "katy's own session rotates");
});

test("assign brings an archived thread back only for katy's session, under its lock", async () => {
	const { channel, local, file } = channelWith(mixedLog());
	await rotateLog(channel);
	const A = id(100);
	await channel.connect("s1", "claude-code");
	const word = await channel.tell("file me", pilot) as { id: string };
	await assert.rejects(channel.assign("s2", word.id, { thread: A }), { code: "taken-over" });
	assert.ok(Object.hasOwn(readLogIndex(join(local, "katy")).threads, A), "a stranger's assign leaves it archived");
	assert.ok(!readFileSync(file, "utf8").includes(id(102)));
	const filed = await channel.assign("s1", word.id, { thread: A });
	assert.deepEqual([filed.thread, filed.changed], [A, true]);
	assert.ok(!Object.hasOwn(readLogIndex(join(local, "katy")).threads, A));
	assert.ok(readFileSync(file, "utf8").includes(id(102)), "katy's own assign brought it back");
});

test("a segment line that isn't JSON is skipped with a warning naming the segment, never silently", () => {
	const local = tempDir("katy-rotate-");
	const katy = join(local, "katy");
	const name = writeSegment(katy, `${text([say(1, T0)])}{oops\n${text([say(2, T0)])}`, "2026-12-11");
	const warned: string[] = [];
	const events = readSegment(katy, name, (line) => warned.push(line));
	assert.equal(events.length, 2);
	assert.equal(warned.length, 1);
	assert.match(warned[0]!, /log-2026-12-11\.jsonl has 1 line that isn't JSON \(line 2\): skipped/);
	assert.deepEqual(readSegment(katy, writeSegment(katy, text([say(3, T0)]), "2026-12-11"), (line) => warned.push(line)).length, 1);
	assert.equal(warned.length, 1, "a whole segment warns of nothing");
});

test("an index that isn't a JSON object is read as empty with a warning naming it, once per content; none missing says nothing", () => {
	const katy = join(tempDir("katy-rotate-"), "katy");
	const warned: string[] = [];
	const warn = (line: string) => warned.push(line);
	assert.deepEqual(readLogIndex(katy, warn), { threads: {} });
	assert.equal(warned.length, 0, "no archive yet: nothing to warn of");
	mkdirSync(join(katy, "archive"), { recursive: true });
	writeFileSync(join(katy, "archive", "log-index.json"), "{oops");
	assert.deepEqual(readLogIndex(katy, warn), { threads: {} });
	assert.deepEqual(readLogIndex(katy, warn), { threads: {} });
	assert.equal(warned.length, 1, "a clock reading it every tick warns once");
	assert.match(warned[0]!, /log-index\.json isn't a JSON object: read as empty/);
	writeFileSync(join(katy, "archive", "log-index.json"), "null");
	readLogIndex(katy, warn);
	assert.equal(warned.length, 2, "damaged differently: warned again");
});

test("Rest rotates the log, from the wind-down step, at most once in 12 hours; Ship doesn't", async () => {
	const hero = makeHero();
	const local = join(hero, ".nosedive", "local");
	mkdirSync(join(local, "katy"), { recursive: true });
	const file = join(local, "katy", "log.jsonl");
	writeFileSync(file, text([...settled(100, Date.now() - 10 * DAY), ...settled(200, Date.now() - 10 * DAY)]));
	const cwd = { cwd: hero, env: { ...process.env, NOSEDIVE_HERO: "" } };
	await runCommand("presence", { presence: "ship", pilot: "test-pilot" }, cwd);
	assert.ok(readFileSync(file, "utf8").includes(id(101)), "Ship rotates nothing");
	await runCommand("presence", { presence: "rest", pilot: "test-pilot" }, cwd);
	assert.ok(!readFileSync(file, "utf8").includes(id(101)), "Rest moved the old closed threads");
	// Safe to switch tells the pilot what moved, and how to find it.
	const safe = lines(readFileSync(file, "utf8")).map((line) => JSON.parse(line) as KatyEvent).find((event) => event.kind === "message" && event.from === "katy" && event.winddown?.step === "safe");
	assert.match(safe && safe.kind === "message" ? safe.text : "", /Katy's log rotated: 2 closed threads quiet for over 3 days moved to the archive[^\n]*katy:log --thread <id>/);
	const stats = await runCommand("log", {}, cwd) as { archive: { threads: number; segments: { archive: string }[]; rotatedAt: string | null } };
	assert.equal(stats.archive.threads, 2);
	assert.match(stats.archive.segments[0]!.archive, /^\.nosedive\/local\/katy\/archive\/log-\d{4}-\d{2}-\d{2}\.jsonl$/);

	// Twice a day at most: a rotation 12 hours later runs; one sooner doesn't.
	const channel = createKatyChannel(local, { apps: () => [] });
	const events = await channel.events();
	assert.equal(await rotateAtRest(channel, events, Date.parse(stats.archive.rotatedAt!) + ROTATE_EVERY_MS - 1), null);
	assert.notEqual(await rotateAtRest(channel, events, Date.parse(stats.archive.rotatedAt!) + ROTATE_EVERY_MS), null);
});

test("Wrap up for me's Tidy rotates as Rest does; Tidy set by hand doesn't", async () => {
	const tidy = (by: string): KatyEvent => ({ kind: "signal", id: id(5), at: iso(NOW - 60_000), type: "presence", data: { presence: "away", from: "here" }, user: by });
	for (const [by, rotates] of [["wrap-up", true], ["test-pilot", false]] as const) {
		const events = [...settled(100, T0), tidy(by)];
		const { channel } = channelWith(events);
		const result = await rotateAtRest(channel, events);
		assert.equal(result?.threads ?? 0, rotates ? 1 : 0, by);
	}
});

test("Wrap up for me's rotation tells the pilot in the End of day thread, with Safe to switch's notice; Tidy by hand tells nothing", async () => {
	const X = id(9);
	const wrapping: KatyEvent = { kind: "message", id: X, at: iso(NOW - 120_000), from: "katy", text: "Wrapping up for you", session: "s1", attention: "fyi", title: "End of day", breaktime: { day: iso(NOW - 9 * 3_600_000), step: "wrap-up" } };
	const tidy = (by: string): KatyEvent => ({ kind: "signal", id: id(5), at: iso(NOW - 60_000), type: "presence", data: { presence: "away", from: "here", ...(by === "wrap-up" ? { by } : {}) }, user: by });
	for (const [by, tells] of [["wrap-up", true], ["test-pilot", false]] as const) {
		const a = makeHero();
		const file = join(a, ".nosedive", "local", "katy", "log.jsonl");
		mkdirSync(join(a, ".nosedive", "local", "katy"), { recursive: true });
		writeFileSync(file, text([...settled(100, T0), ...settled(200, T0), wrapping, tidy(by)]));
		const hero = findHero(a, { NOSEDIVE_HERO: "" });
		await windDownStep(hero, heroChannel(hero, () => NOW), { now: () => NOW, running: () => [] });
		const told = lines(readFileSync(file, "utf8")).map((line) => JSON.parse(line) as KatyEvent).filter((event) => event.kind === "message" && event.text === rotatedText(2));
		assert.equal(told.length, tells ? 1 : 0, by);
		if (tells) assert.equal(told[0]!.kind === "message" ? told[0]!.thread : null, X, "in the End of day thread");
		// The next step rotates nothing, so tells nothing again.
		await windDownStep(hero, heroChannel(hero, () => NOW), { now: () => NOW, running: () => [] });
		assert.equal(lines(readFileSync(file, "utf8")).filter((line) => line.includes("Katy's log rotated")).length, tells ? 1 : 0);
	}
});

test("a 15k-event log: rotation keeps only the last few days live", async (t) => {
	// Three weeks of work: 1,000 threads of 15 events each, one every half hour; one in fifty still open.
	const events: KatyEvent[] = [];
	const start = NOW - 21 * DAY;
	for (let n = 0; n < 1000; n++) {
		const at = start + n * 30 * 60_000;
		const base = 10_000 + n * 20;
		const thread = id(base);
		events.push(say(base, at, undefined, `thread ${n}`));
		for (let k = 1; k <= 4; k++) {
			events.push({ ...tell(base + k * 2, at + k * 60_000, thread), text: `the pilot's word ${k} in thread ${n}: ${"x".repeat(200)}` } as KatyEvent);
			events.push(heard(at + k * 60_000 + 1_000, id(base + k * 2))[1]!);
			events.push({ ...say(base + k * 2 + 1, at + k * 60_000 + 2_000, thread), text: `katy's answer ${k} in thread ${n}: ${"y".repeat(300)}` } as KatyEvent);
		}
		events.push(say(base + 18, at + 8 * 60_000, thread), n % 50 === 0 ? say(base + 19, at + 9 * 60_000, thread) : close(base + 19, at + 9 * 60_000, thread));
	}
	assert.equal(events.length, 15_000);
	const { channel, file } = channelWith(events);
	const result = await rotateLog(channel);
	t.diagnostic(`before: ${result.before.events} events, ${result.before.bytes} bytes; after: ${result.after.events} events, ${result.after.bytes} bytes; ${result.threads} threads (${result.events} events) archived`);
	assert.equal(readFileSync(file, "utf8").length, result.after.bytes);
	assert.ok(result.after.bytes < result.before.bytes / 5, "the live log is under a fifth of what it was");
	assert.equal(result.before.events - result.after.events, result.events);
	assert.ok(existsSync(join(channel.dir, "archive", "log-2026-12-11.jsonl")));
});
