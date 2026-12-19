import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createKatyChannel, type KatyChannel, type KatyInbound } from "./channel.ts";
import { tempDir } from "./test-hero.ts";
import { HOLD_WINDOW_DEFAULT_MS, HOLD_WINDOW_MAX_MS, HOLD_WINDOW_MIN_MS, holdWindowFrom, parseHoldDuration } from "./hold-window.ts";

/**
 * The pilot's ✓ and its hold (goal brij-thread-ack): each transition of a thread's `carried`, the refusals, the hold
 * window on katy's clock, and what katy's hook-mode wait is handed. The clock is the test's: `at` moves it.
 */
const PILOT = { user: "test-pilot", via: "brij" };
const START = Date.parse("2026-12-10T17:30:00.000Z");

async function setup(o: { katyMd?: string } = {}) {
	const local = tempDir("katy-ack-");
	if (o.katyMd !== undefined) writeFileSync(join(local, "KATY.md"), o.katyMd);
	let clock = START;
	const app = { name: "brij", pid: process.pid, port: 47123, since: null, url: "http://127.0.0.1:47123/" };
	const channel: KatyChannel = createKatyChannel(local, { now: () => clock, apps: () => [app] });
	/** The channel as an app's keyed call opens it (one idempotency key per call). */
	const keyed = (key: string): KatyChannel => createKatyChannel(local, { now: () => clock, apps: () => [app], key });
	await channel.connect("s1", "claude-code", false, "hook");
	const at = (ms: number) => { clock = START + ms; };
	const wait = (): Promise<KatyInbound[]> => channel.wait("s1", 0);
	const thread = async (id: string) => (await channel.threads()).find((each) => each.id === id)!;
	const told = await channel.tell("Tidy the release notes for 0.4", PILOT);
	await wait();
	return { local, channel, keyed, at, wait, thread, id: told.thread! };
}

const req = (list: KatyInbound[], action: string) => list.find((each) => each.kind === "request" && (each as { action?: string }).action === action) as Record<string, any> | undefined;

test("✓ → plan → go → finding: planning, holding, going, then null; the go closes the thread and doesn't reopen it", async () => {
	const { channel, at, wait, thread, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	assert.equal((ack as { kind: string }).kind, "carry-on");
	assert.deepEqual((await thread(id)).carried, { id: ack.id, at: (ack as { at: string }).at, state: "planning" });
	assert.equal((await thread(id)).asked, "carry-on", "brij shows katy is planning…");
	const got = await wait();
	const carryOn = req(got, "carry-on")!;
	assert.equal(carryOn.thread, id);
	assert.equal(carryOn.about, "thread");
	assert.equal(carryOn.history.at(-1).text, "Tidy the release notes for 0.4", "the thread's history comes with it");

	at(5_000);
	const plan = await channel.say("s1", "1. Fix the typos in NOTES.md\n2. I'll ask you before I push", { replyTo: ack.id, plan: true });
	assert.equal(plan.thread, id);
	assert.equal(plan.plan!.holdUntil, new Date(START + 5_000 + HOLD_WINDOW_DEFAULT_MS).toISOString(), "two minutes by default");
	assert.equal(plan.plan!.windowSeconds, 120);
	const holding = (await thread(id)).carried!;
	assert.equal(holding.state, "holding");
	assert.equal(holding.plan, "1. Fix the typos in NOTES.md\n2. I'll ask you before I push");
	assert.equal(holding.holdUntil, plan.plan!.holdUntil);
	assert.equal((await thread(id)).asked, null);
	const item = (await channel.items()).find((each) => "id" in each && each.id === plan.id) as { plan?: unknown };
	assert.deepEqual(item.plan, { request: ack.id, holdUntil: plan.plan!.holdUntil }, "the plan's item carries its window");

	// Reading the thread before the window ends changes nothing; the go comes on katy's clock, not the page's.
	at(5_000 + HOLD_WINDOW_DEFAULT_MS - 1);
	assert.deepEqual(await wait(), []);
	assert.equal((await thread(id)).state, "open");
	at(5_000 + HOLD_WINDOW_DEFAULT_MS);
	const goes = await wait();
	const go = req(goes, "go")!;
	assert.equal(go.request, ack.id);
	assert.equal(go.plan, "1. Fix the typos in NOTES.md\n2. I'll ask you before I push");
	assert.equal(go.planMessage, plan.id);
	assert.equal(go.holdUntil, plan.plan!.holdUntil);
	const going = await thread(id);
	assert.equal(going.state, "resolved", "katy's clock closed it");
	assert.equal(going.carried!.state, "going");
	const closed = (await channel.items()).filter((each) => each.kind === "thread" && each.thread === id && each.action === "closed");
	assert.equal(closed.length, 1);
	assert.equal((closed[0] as { by: string }).by, "katy");

	// katy's finding: the thread stays closed, isn't New, and carried clears.
	await channel.say("s1", "Fixed 3 typos; the push waits for your word.", { replyTo: go.id });
	const done = await thread(id);
	assert.equal(done.state, "resolved");
	assert.equal(done.new, false);
	assert.equal(done.carried, null);
	// A second read doesn't give a second go.
	at(10 * 60_000);
	assert.deepEqual(await wait(), []);
});

test("plan → hold before the window ends: held, the thread stays open, no go; the pilot's word clears it", async () => {
	const { channel, at, wait, thread, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "I'll rebase the branch", { replyTo: ack.id, plan: true });
	at(60_000);
	const hold = await channel.threadRequest(id, "hold", PILOT);
	assert.equal((hold as { request: string }).request, ack.id);
	const held = await thread(id);
	assert.equal(held.state, "open");
	assert.equal(held.carried!.state, "held");
	assert.equal(held.carried!.plan, "I'll rebase the branch");
	const got = await wait();
	const inbound = req(got, "hold")!;
	assert.equal(inbound.request, ack.id);
	assert.equal(inbound.plan, "I'll rebase the branch", "the hold names the plan it stops");
	// Long past the window: still no go, still open.
	at(30 * 60_000);
	assert.deepEqual(await wait(), []);
	assert.equal((await thread(id)).state, "open");
	// A second hold changes nothing; a plan after the hold is refused.
	assert.equal((await channel.threadRequest(id, "hold", PILOT) as { already?: boolean }).already, true);
	await assert.rejects(channel.say("s1", "new plan", { replyTo: ack.id, plan: true }), { code: "invalid" });
	// katy says it's held: still held. The pilot speaks there: carried clears.
	await channel.say("s1", "Held: nothing ran.", { replyTo: inbound.id });
	assert.equal((await thread(id)).carried!.state, "held");
	await channel.tell("ok, wait for Mia's review first", PILOT, { thread: id });
	assert.equal((await thread(id)).carried, null);
});

test("a hold after the window ran out is too-late, even before any reader gave the go", async () => {
	const { channel, at, wait, thread, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "I'll close the stale PRs", { replyTo: ack.id, plan: true });
	// Nothing read the log since the window ran out: the hold's own lock gives the go first, then refuses the hold.
	at(HOLD_WINDOW_DEFAULT_MS + 1);
	await assert.rejects(channel.threadRequest(id, "hold", PILOT), { code: "too-late" });
	const going = await thread(id);
	assert.equal(going.state, "resolved");
	assert.equal(going.carried!.state, "going");
	const got = await wait();
	assert.ok(req(got, "go"));
	assert.equal(req(got, "hold"), undefined, "the refused hold wrote nothing");
	// After katy's finding, still too late (not merely invalid).
	await channel.say("s1", "Closed 2 PRs as drafts.", { replyTo: req(got, "go")!.id });
	await assert.rejects(channel.threadRequest(id, "hold", PILOT), { code: "too-late" });
	// A plan after the go is refused too.
	await assert.rejects(channel.say("s1", "late plan", { replyTo: ack.id, plan: true }), { code: "invalid" });
});

test("a second plan before the window ends replaces the first and restarts the window", async () => {
	const { channel, at, wait, thread, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "Plan A", { replyTo: ack.id, plan: true });
	at(100_000);
	const second = await channel.say("s1", "Plan B", { replyTo: ack.id, plan: true });
	assert.equal(second.plan!.holdUntil, new Date(START + 100_000 + HOLD_WINDOW_DEFAULT_MS).toISOString());
	at(HOLD_WINDOW_DEFAULT_MS + 1);
	assert.deepEqual(await wait(), [], "the first plan's window no longer counts");
	assert.equal((await thread(id)).carried!.plan, "Plan B");
	at(100_000 + HOLD_WINDOW_DEFAULT_MS);
	const go = req(await wait(), "go")!;
	assert.equal(go.plan, "Plan B");
	assert.equal(go.planMessage, second.id);
});

test("refusals: closed, a pending Drop it, already, a hold on a thread not acked, a plan for no ✓, a deleted thread", async () => {
	const { channel, wait, thread, id } = await setup();
	await assert.rejects(channel.threadRequest(id, "hold", PILOT), { code: "invalid" }, "nothing to hold");
	await assert.rejects(channel.say("s1", "a plan", { replyTo: id, plan: true }), { code: "invalid" }, "a plan answers a carry-on");
	await assert.rejects(channel.say("s1", "a plan", { thread: id, plan: true }), { code: "invalid" }, "a plan needs --reply-to");
	await channel.threadRequest(id, "drop", PILOT);
	await assert.rejects(channel.threadRequest(id, "carry-on", PILOT), { code: "invalid" }, "a pending Drop it");
	await wait();
	await channel.say("s1", "Dropped: nothing ran.", { thread: id });
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await assert.rejects(channel.threadRequest(id, "carry-on", PILOT), { code: "already" }, "planning");
	await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	await assert.rejects(channel.threadRequest(id, "carry-on", PILOT), { code: "already" }, "holding");

	const other = (await channel.tell("Second thing", PILOT)).thread!;
	await channel.closeByPilot(other, PILOT);
	await assert.rejects(channel.threadRequest(other, "carry-on", PILOT), { code: "closed" });
	await channel.deleteThread(other, PILOT);
	await assert.rejects(channel.threadRequest(other, "carry-on", PILOT), { code: "closed" }, "a deleted thread is closed for good");
	await assert.rejects(channel.threadRequest(other, "hold", PILOT), { code: "invalid" });
	assert.equal((await thread(id)).carried!.state, "holding");
});

test("a ✓ clears a snooze; a snooze or Drop it during the window takes the ✓ back, and no go comes", async () => {
	const { channel, at, wait, thread, id } = await setup();
	await channel.threadRequest(id, "snooze", PILOT, { until: new Date(START + 3_600_000).toISOString() });
	assert.ok((await thread(id)).snoozed);
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	assert.equal((await thread(id)).snoozed, null, "the ✓ wakes it");
	await wait();
	await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	await channel.threadRequest(id, "drop", PILOT);
	assert.equal((await thread(id)).carried, null);
	at(HOLD_WINDOW_DEFAULT_MS * 2);
	assert.equal(req(await wait(), "go"), undefined);
	// The pilot's own close during the window takes it back too.
	const other = (await channel.tell("Another", PILOT)).thread!;
	const ack2 = await channel.threadRequest(other, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "plan", { replyTo: ack2.id, plan: true });
	await channel.closeByPilot(other, PILOT);
	assert.equal((await thread(other)).carried, null);
	at(HOLD_WINDOW_DEFAULT_MS * 4);
	assert.equal(req(await wait(), "go"), undefined);
});

test("an Ack is not an answer: the open question stays open and the carry-on names it, with its recommendation", async () => {
	const { channel, wait, thread, id } = await setup();
	const asked = await channel.ask("s1", "Squash before the PR?", ["Squash", "Keep commits"], { thread: id, recommended: "Squash" });
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	const carryOn = req(await wait(), "carry-on")!;
	assert.equal(carryOn.about, "question");
	assert.equal(carryOn.message, asked.id);
	assert.equal(carryOn.recommended, "Squash");
	assert.equal(carryOn.open, true);
	assert.deepEqual(carryOn.options.map((each: { label: string }) => each.label), ["Squash", "Keep commits"]);
	const question = (await channel.items()).find((each) => each.kind === "question" && each.id === asked.id) as { answer?: string };
	assert.equal(question.answer, undefined, "not answered by the ✓");
	assert.equal((await thread(id)).carried!.id, ack.id);
});

test("a question after the go reopens the thread; the hold is handed over ahead of the rest of the same wait", async () => {
	const { channel, at, wait, thread, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	at(HOLD_WINDOW_DEFAULT_MS);
	const go = req(await wait(), "go")!;
	await channel.ask("s1", "The build failed: retry or stop?", ["Retry", "Stop"], { replyTo: go.id, attention: "decide" });
	const reopened = await thread(id);
	assert.equal(reopened.state, "open");
	assert.equal(reopened.new, true);
	assert.equal(reopened.carried, null, "katy's word after the go");

	// Holds first: a message and a hold queued for the same wait come hold first.
	const other = (await channel.tell("Third", PILOT)).thread!;
	const ack2 = await channel.threadRequest(other, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "plan", { replyTo: ack2.id, plan: true });
	await channel.tell("also, one more thing", PILOT, { thread: id });
	await channel.threadRequest(other, "hold", PILOT);
	const got = await wait();
	assert.equal(got.length, 2);
	assert.equal((got[0] as { action?: string }).action, "hold");
	assert.equal(got[1]!.kind, "message");
});

test("presence stop: the ✓, the plan and the go still run (katy reads only; it says it starts once the pilot leaves Stop)", async () => {
	const { channel, at, wait, thread, id } = await setup();
	await channel.setPresence("stop", PILOT);
	await wait();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	assert.ok(req(await wait(), "carry-on"));
	await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	at(HOLD_WINDOW_DEFAULT_MS);
	assert.ok(req(await wait(), "go"));
	assert.equal((await channel.pilotPresence()).presence, "stop");
	assert.equal((await thread(id)).carried!.state, "going");
});

test("the window comes from the pilot's KATY.md, kept between 30 s and 30 min", async () => {
	const { channel, wait, id } = await setup({ katyMd: "# My rules\n\n- **Hold window**: 45s\n" });
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	const plan = await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	assert.equal(plan.plan!.windowSeconds, 45);
	assert.equal(plan.plan!.holdUntil, new Date(START + 45_000).toISOString());

	const short = await setup({ katyMd: "Hold window: 5s\n" });
	const ack2 = await short.channel.threadRequest(short.id, "carry-on", PILOT);
	await short.wait();
	const kept = await short.channel.say("s1", "plan", { replyTo: ack2.id, plan: true });
	assert.equal(kept.plan!.windowSeconds, 30);
	assert.match(kept.plan!.warning!, /between 30s and 30m/);
});

test("a keyed app call that runs katy's clock never lends its key to the go: a resent late hold is too-late again, not the go", async () => {
	const { local, channel, keyed, at, wait, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	at(HOLD_WINDOW_DEFAULT_MS + 1);
	await assert.rejects(keyed("page-hold-1").threadRequest(id, "hold", PILOT), { code: "too-late" });
	await assert.rejects(keyed("page-hold-1").threadRequest(id, "hold", PILOT), { code: "too-late" }, "the resend: still refused, never the go as a duplicate");
	// A keyed ✓ on another thread that ripens this one's go: the go is katy's, the ✓ keeps its key.
	const other = (await channel.tell("Another", PILOT)).thread!;
	const ack2 = await channel.threadRequest(other, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "plan", { replyTo: ack2.id, plan: true });
	at(HOLD_WINDOW_DEFAULT_MS * 3);
	const third = (await channel.tell("Third", PILOT)).thread!;
	const made = await keyed("page-ack-3").threadRequest(third, "carry-on", PILOT) as { id: string; duplicate?: boolean };
	assert.equal(made.duplicate, undefined);
	const again = await keyed("page-ack-3").threadRequest(third, "carry-on", PILOT) as { id: string; duplicate?: boolean };
	assert.deepEqual([again.id, again.duplicate], [made.id, true], "the resend finds the ✓, not the go");
	const log = readFileSync(join(local, "katy", "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
	const goes = log.filter((event) => event.kind === "signal" && event.data.action === "go");
	assert.equal(goes.length, 2);
	assert.ok(goes.every((event) => event.key === undefined), "no go carries a key");
	assert.ok(log.filter((event) => event.kind === "thread" && event.by === "katy").every((event) => event.key === undefined));
	assert.equal(log.find((event) => event.id === made.id).key, "page-ack-3");
});

test("a pilot message in the thread during the window holds it: no go comes; their next word clears it", async () => {
	const { channel, at, wait, thread, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	await channel.tell("wait, also bump the version", PILOT, { thread: id });
	assert.equal((await thread(id)).carried!.state, "held");
	at(HOLD_WINDOW_DEFAULT_MS * 2);
	const got = await wait();
	assert.equal(req(got, "go"), undefined);
	assert.deepEqual(got.map((each) => each.kind), ["message"]);
	assert.equal((await thread(id)).state, "open");
	await assert.rejects(channel.say("s1", "plan B", { replyTo: ack.id, plan: true }), { code: "invalid" }, "a new plan waits for a new ✓");
	// During planning too.
	const other = (await channel.tell("Another", PILOT)).thread!;
	await channel.threadRequest(other, "carry-on", PILOT);
	await channel.tell("actually, hold on", PILOT, { thread: other });
	assert.deepEqual([(await thread(other)).carried!.state, (await thread(other)).asked], ["held", null]);
});

test("a plain read that can't get the log's lock while a go is due answers what it read, never busy", async () => {
	const { local, channel, at, wait, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	at(HOLD_WINDOW_DEFAULT_MS);
	mkdirSync(join(local, "katy", "log.lock"));
	const threads = await channel.threads();
	assert.equal(threads.find((each) => each.id === id)!.carried!.state, "holding", "read as it was; the next read gives the go");
	rmdirSync(join(local, "katy", "log.lock"));
	// The lock is free, but another process waits its turn for it (a live ticket): the read doesn't go ahead of it.
	const queue = join(local, "katy", "log.queue");
	const ticket = join(queue, `${String(Date.now()).padStart(15, "0")}-${process.ppid}-${randomUUID()}`);
	mkdirSync(queue, { recursive: true });
	writeFileSync(ticket, "");
	assert.equal((await channel.threads()).find((each) => each.id === id)!.carried!.state, "holding", "a read never skips a waiting process");
	rmSync(ticket);
	assert.equal((await channel.threads()).find((each) => each.id === id)!.carried!.state, "going");
});

test("hold window: parsing and bounds", () => {
	assert.equal(parseHoldDuration("90s"), 90_000);
	assert.equal(parseHoldDuration("1m30s"), 90_000);
	assert.equal(parseHoldDuration("1m 30s"), 90_000);
	assert.equal(holdWindowFrom("- **Hold window**: 2m15s").ms, 135_000);
	assert.equal(parseHoldDuration("2m"), 120_000);
	assert.equal(parseHoldDuration("1.5 minutes"), 90_000);
	assert.equal(parseHoldDuration("**3 min**"), 180_000);
	assert.equal(parseHoldDuration("soon"), null);
	assert.deepEqual(holdWindowFrom(null), { ms: HOLD_WINDOW_DEFAULT_MS, source: "default" });
	assert.deepEqual(holdWindowFrom("# Rules\n- never push\n"), { ms: HOLD_WINDOW_DEFAULT_MS, source: "default" });
	assert.equal(holdWindowFrom("- Hold window: 10m").ms, 600_000);
	assert.equal(holdWindowFrom("* __Hold window__: 1h").warning?.includes("isn't a duration"), true);
	assert.equal(holdWindowFrom("- Hold window: 1s").ms, HOLD_WINDOW_MIN_MS);
	assert.equal(holdWindowFrom("- Hold window: 90m").ms, HOLD_WINDOW_MAX_MS);
	assert.equal(HOLD_WINDOW_DEFAULT_MS, 120_000);
});

test("the log holds the ✓ as request signals and the plan as a katy message with plan: nothing new to import or save", async () => {
	const { local, channel, at, wait, id } = await setup();
	const ack = await channel.threadRequest(id, "carry-on", PILOT);
	await wait();
	await channel.say("s1", "plan", { replyTo: ack.id, plan: true });
	at(HOLD_WINDOW_DEFAULT_MS);
	await wait();
	const lines = readFileSync(join(local, "katy", "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
	const kinds = lines.filter((event) => event.thread === id || event.id === id).map((event) => event.kind === "signal" ? `signal:${event.data.action}` : event.kind === "thread" ? `thread:${event.action}:${event.by}` : `${event.kind}:${event.from ?? ""}${event.plan ? ":plan" : ""}`);
	assert.deepEqual(kinds, ["message:pilot", "signal:carry-on", "message:katy:plan", "signal:go", "thread:closed:katy"]);
});
