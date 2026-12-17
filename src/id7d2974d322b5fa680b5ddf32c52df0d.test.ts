import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionCall, Args, Ctx } from "nosedive-core";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i01a28208c9ee7e0f92cbdf28bd60a09b as park } from "./i01a28208c9ee7e0f92cbdf28bd60a09b.ts";
import { id7d2974d322b5fa680b5ddf32c52df0d as impl } from "./id7d2974d322b5fa680b5ddf32c52df0d.ts";

/** The park action as nosedive calls it (`katy:park …`): its entrypoint, routing a usage by its id. */
const asAction = (usage: string) => (args: Args, ctx: Ctx) => park({ usage, args, ctx } as ActionCall);

test("park <session> <thread>", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("an idea for later");
	await setup.wait();
	const { json } = await runImpl(impl, hero, { session: "s1", thread: told });
	assert.deepEqual([json.ok, json.thread, json.parked, json.changed], [true, told, true, true]);
	// What a Sweep reads: the thread list marks it parked, by katy, so the Sweep leaves it out of its rows.
	const shown = await setup.thread(told) as Record<string, unknown>;
	assert.deepEqual([shown.parked, shown.parkedAt, shown.parkedBy, shown.state], [true, json.at, "katy", "open"]);
	assert.deepEqual(await setup.wait(), [], "a park is the thread's state, not a request for katy");
	const again = (await runImpl(impl, hero, { session: "s1", thread: told })).json;
	assert.deepEqual([again.ok, again.changed, again.at], [true, false, json.at], "idempotent");
});

test("park: the action routes both usages; a closed thread doesn't park, nor another session's", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("a spec kept for later");
	await setup.wait();
	const byKaty = (await runImpl(asAction("ud7d2974d322b5fa680b5ddf32c52df0d"), hero, { session: "s1", thread: told })).json;
	assert.deepEqual([byKaty.ok, byKaty.parked], [true, true]);
	const byPilot = (await runImpl(asAction("u37ad44d5316755b887449457a0ba9ef9"), hero, { thread: told, pilot: "test-pilot", via: "brij" })).json;
	assert.deepEqual([byPilot.ok, byPilot.changed], [true, false]);
	await assert.rejects(park({ usage: "unone", args: {}, ctx: {} as Ctx }), /park has no impl for unone/);

	const other = (await runImpl(impl, hero, { session: "s2", thread: told })).json;
	assert.deepEqual([other.ok, other.code], [false, "taken-over"]);
	const closed = await setup.tell("done already");
	const { runCommand } = await import("../lib/katy/commands.ts");
	await runCommand("close", { thread: closed, pilot: "test-pilot", via: "brij" }, { cwd: hero });
	const refused = await runImpl(impl, hero, { session: "s1", thread: closed });
	assert.deepEqual([refused.json.ok, refused.json.code, refused.failed], [false, "invalid", true]);
});
