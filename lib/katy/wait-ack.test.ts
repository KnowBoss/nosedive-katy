import assert from "node:assert/strict";
import { test } from "node:test";
import { createKatyChannel } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { hookedHero } from "./test-hero.ts";

/**
 * katy:wait marks what it returns heard, in the same locked step (katy-rpc 1.26.x, number to settle). Synthetic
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
	const channel = createKatyChannel(`${hero}/.nosedive/local/katy`);
	const before = (await channel.events()).filter((event) => ["read", "ack"].includes(event.kind)).length;
	const got = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	assert.deepEqual(got.inbound, []);
	assert.equal("acked" in got, false);
	assert.equal((await channel.events()).filter((event) => ["read", "ack"].includes(event.kind)).length, before);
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
