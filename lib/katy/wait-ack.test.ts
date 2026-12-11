import assert from "node:assert/strict";
import { test } from "node:test";
import { createKatyChannel } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { hookedHero } from "./test-hero.ts";

/**
 * katy:wait marks what it returns heard, in the same locked step (katy-rpc 1.26.8). Synthetic
 * messages only; the clock is real, the waits are zero-second.
 */
const statusOf = async (cwd: { cwd: string }, id: string) =>
	((await runCommand("thread", {}, cwd)).items as { id: string; status?: string }[]).find((item) => item.id === id)?.status;

async function setup() {
	const h = await hookedHero();
	const cwd = { cwd: h.hero };
	const first = await runCommand("tell", { text: "Please tidy the release notes", pilot: "pat", via: "brij" }, cwd);
	return { ...h, cwd, id: first.id as string };
}

test("a returned item is marked heard by the wait itself (unheard to heard)", async () => {
	const { cwd, id } = await setup();
	assert.equal(await statusOf(cwd, id), "queued", "before the wait: sent, not heard yet");
	const got = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual((got.inbound as { id: string }[]).map((item) => item.id), [id]);
	assert.equal(got.acked, true);
	assert.equal(await statusOf(cwd, id), "heard", "after the wait: heard, with no katy:ack");
	assert.match(String(got.hint), /no katy:ack needed/);
	const again = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual(again.inbound, [], "not handed over again");
});

test("--no-ack only looks: the item is delivered, not heard, and comes again", async () => {
	const { cwd, id } = await setup();
	const got = await runCommand("wait", { session: "s1", timeout: 0, "no-ack": true }, cwd);
	assert.deepEqual((got.inbound as { id: string }[]).map((item) => item.id), [id]);
	assert.equal(got.acked, false);
	assert.equal(await statusOf(cwd, id), "delivered");
	await runCommand("connect", { session: "s1", harness: "codex", mode: "hook", "take-over": true }, cwd);
	const next = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual((next.inbound as { id: string; redelivered?: boolean }[]).map((item) => [item.id, item.redelivered]), [[id, true]]);
	assert.equal(await statusOf(cwd, id), "heard");
});

test("two concurrent waits hand each item over once and lose none", async () => {
	const { cwd, hero } = await setup();
	for (const text of ["second note", "third note"]) await runCommand("tell", { text, pilot: "pat", via: "brij" }, cwd);
	const waits = await Promise.all([1, 2, 3, 4].map(() => runCommand("wait", { session: "s1", timeout: 0 }, cwd)));
	const ids = waits.flatMap((got) => (got.inbound as { id: string }[]).map((item) => item.id));
	assert.equal(ids.length, 3, "all three handed over");
	assert.equal(new Set(ids).size, 3, "none handed over twice");
	const items = (await runCommand("thread", {}, { cwd: hero })).items as { kind: string; status?: string }[];
	assert.deepEqual(items.filter((item) => item.kind === "message").map((item) => item.status), ["heard", "heard", "heard"]);
});

test("an empty wait changes nothing in the log", async () => {
	const { cwd, hero, id } = await setup();
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	const channel = createKatyChannel(`${hero}/.nosedive/local`);
	const before = (await channel.events()).length;
	assert.ok((await channel.events()).filter((event) => ["read", "ack"].includes(event.kind)).length > 0, "the log the commands write: the first wait's read and ack are in it");
	const got = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual(got.inbound, []);
	assert.equal("acked" in got, false);
	assert.equal((await channel.events()).length, before, "nothing appended");
	assert.equal(await statusOf(cwd, id), "heard");
});

test("a crash after the wait: the item stays in the log, heard and not answered, until katy replies", async () => {
	const { cwd, id } = await setup();
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	// Katy's session dies here; its successor reads the thread: the message is there, heard, not answered.
	assert.equal(await statusOf(cwd, id), "heard");
	await runCommand("say", { session: "s1", text: "Done", "reply-to": id }, cwd);
	assert.equal(await statusOf(cwd, id), "answered");
});

test("a plain wait closes the Retract window (withdraw: read); a --no-ack wait leaves it, and katy gets a retract", async () => {
	const { cwd, id } = await setup();
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	await assert.rejects(runCommand("withdraw", { id }, cwd), { code: "read" });
	const next = await runCommand("tell", { text: "Take this back", pilot: "pat", via: "brij" }, cwd);
	await runCommand("wait", { session: "s1", timeout: 0, "no-ack": true }, cwd);
	assert.equal((await runCommand("withdraw", { id: next.id }, cwd)).retracted, true);
	const got = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual((got.inbound as { kind: string; message: string }[]).map((item) => [item.kind, item.message]), [["retract", next.id]]);
});

test("connect and onboard list what a lost wait result left: heard, not answered (messages and requests)", async () => {
	const { cwd, id } = await setup();
	const asked = await runCommand("thread-request", { thread: id, kind: "status", pilot: "pat", via: "brij" }, cwd);
	// The wait takes both and its output is lost with the process: nothing reads it.
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	const listed = async () => {
		const connected = await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, cwd);
		const onboarded = await runCommand("onboard", { session: "s1" }, cwd);
		assert.deepEqual(connected.unhandled, onboarded.unhandled, "the same list from both");
		return (onboarded.unhandled as { id: string; kind: string }[]).map((item) => [item.kind, item.id]);
	};
	assert.deepEqual(await listed(), [["message", id], ["request", asked.id]]);
	await runCommand("ack", { session: "s1", ids: [id] }, cwd);
	assert.deepEqual(await listed(), [["request", asked.id]], "katy's own ack takes an item off the list");
	await runCommand("say", { session: "s1", text: "On it", "reply-to": asked.id }, cwd);
	assert.deepEqual(await listed(), [], "so does a reply");
});

test("a --no-ack wait puts nothing on the unhandled list (it is redelivered instead)", async () => {
	const { cwd } = await setup();
	await runCommand("wait", { session: "s1", timeout: 0, "no-ack": true }, cwd);
	assert.deepEqual((await runCommand("onboard", { session: "s1" }, cwd)).unhandled, []);
});

const unhandledOf = async (cwd: { cwd: string }) =>
	((await runCommand("onboard", { session: "s1" }, cwd)).unhandled as { id: string; kind: string; action?: string }[]).map((item) => [item.kind, item.action ?? null, item.id]);

test("unhandled leaves out what needs no word: a snooze and the pilot's answer", async () => {
	const { cwd, id } = await setup();
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	const asked = await runCommand("ask", { session: "s1", question: "Which file?", options: ["A", "B"], thread: id }, cwd);
	assert.deepEqual(await unhandledOf(cwd), [], "katy's question in the message's thread handles the message");
	await runCommand("answer", { question: asked.id, option: (asked.options as { id: string }[])[0]!.id, pilot: "pat", via: "brij" }, cwd);
	await runCommand("thread-request", { thread: id, kind: "snooze", until: new Date(Date.now() + 3_600_000).toISOString(), pilot: "pat", via: "brij" }, cwd);
	const got = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual((got.inbound as { kind: string; action?: string }[]).map((item) => [item.kind, item.action ?? null]), [["answer", null], ["request", "snooze"]]);
	assert.deepEqual(await unhandledOf(cwd), [], "an answer (acted on through katy:word) and a snooze want no reply");
});

test("a push request is handled by any word of katy's in its thread, no --reply-to needed", async () => {
	const { cwd, id } = await setup();
	const pushed = await runCommand("push-request", { effort: "notes", branch: "feature/notes", pilot: "pat", via: "brij" }, cwd);
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual(await unhandledOf(cwd), [["message", null, id], ["request", "push", pushed.id]]);
	await runCommand("say", { session: "s1", text: "Pushed: feature/notes", thread: pushed.thread }, cwd);
	assert.deepEqual(await unhandledOf(cwd), [["message", null, id]], "katy's word in the push's thread settles it");
	await runCommand("ask", { session: "s1", question: "Which section first?", options: ["Fixes", "Features"], thread: id }, cwd);
	assert.deepEqual(await unhandledOf(cwd), [], "so does a question in the message's thread");
});

test("katy's clocks and scripted work in a thread do not take its items off the list (only katy's own word does)", async () => {
	const { cwd, hero, id } = await setup();
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	const channel = createKatyChannel(`${hero}/.nosedive/local`);
	// An effort switch's note (scripted, no session).
	await channel.note("Switching: standing by", id);
	assert.deepEqual(await unhandledOf(cwd), [["message", null, id]], "an effort-switch note");
	// The idle timer's question and its follow-up note, and the End of day's reminder, all under katy's session.
	await channel.transact(async (_events, { mint, iso }) => {
		const warning = mint();
		return {
			append: [
				{ kind: "question", id: warning, at: iso(), session: "s1", thread: id, attention: "decide", text: "You look away", options: [{ id: mint(), label: "Defer" }], takeover: { deadline: iso() } },
				{ kind: "message", id: mint(), at: iso(), from: "katy", text: "Deferred.", thread: id, session: "s1", attention: "fyi", takeover: { question: warning, outcome: "deferred" } },
			],
			result: null,
		};
	});
	assert.deepEqual(await unhandledOf(cwd), [["message", null, id]], "the idle timer");
	await channel.transact(async (_events, { mint, iso }) => ({
		append: [
			{ kind: "question", id: mint(), at: iso(), session: "s1", thread: id, attention: "fyi", text: "Time to stop?", options: [{ id: mint(), label: "I'm done" }], breaktime: { day: "2026-01-05", step: "remind" } },
			{ kind: "message", id: mint(), at: iso(), from: "katy", text: "Still here.", thread: id, session: "s1", attention: "fyi", breaktime: { day: "2026-01-05", step: "remind" } },
		],
		result: null,
	}));
	assert.deepEqual(await unhandledOf(cwd), [["message", null, id]], "the End of day reminder");
	await runCommand("say", { session: "s1", text: "On it", thread: id }, cwd);
	assert.deepEqual(await unhandledOf(cwd), [], "katy's own word does");
});

test("unhandled holds what went on the current link or the last earlier one a wait handed items over on", async () => {
	const { cwd, id } = await setup();
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, cwd);
	await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, cwd);
	assert.deepEqual(await unhandledOf(cwd), [["message", null, id]], "connects that handed nothing over do not push it out");
});

test("unhandled holds what went on the current link or the last earlier link a wait handed items over on", async () => {
	const { cwd, id } = await setup();
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, cwd);
	assert.deepEqual(await unhandledOf(cwd), [["message", null, id]], "the link before this one: listed");
	const next = await runCommand("tell", { text: "And the changelog", pilot: "pat", via: "brij" }, cwd);
	await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, cwd);
	assert.deepEqual(await unhandledOf(cwd), [["message", null, next.id]], "two connects back: no longer listed");
});
