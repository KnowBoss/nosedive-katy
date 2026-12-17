import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionCall, Ctx } from "nosedive-core";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i01a28208dfa27a3191223a2fa7fc26a1 as unpark } from "./i01a28208dfa27a3191223a2fa7fc26a1.ts";
import { id7d2974d322b5fa680b5ddf32c52df0d as park } from "./id7d2974d322b5fa680b5ddf32c52df0d.ts";
import { i4b7a8e53bdc85d7baba7908574e4e350 as impl } from "./i4b7a8e53bdc85d7baba7908574e4e350.ts";

test("unpark <session> <thread>", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("an idea for later");
	await setup.wait();
	await runImpl(park, hero, { session: "s1", thread: told });
	assert.equal((await setup.thread(told) as Record<string, unknown>).parked, true);
	const { json } = await runImpl(impl, hero, { session: "s1", thread: told });
	assert.deepEqual([json.ok, json.parked, json.changed], [true, false, true]);
	// A Sweep reviews it again: the thread list no longer marks it parked.
	const shown = await setup.thread(told) as Record<string, unknown>;
	assert.deepEqual([shown.parked, shown.parkedAt, shown.parkedBy], [undefined, undefined, undefined]);
	assert.equal((await runImpl(impl, hero, { session: "s1", thread: told })).json.changed, false, "idempotent");
});

test("unpark: the action routes both usages", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("a spec kept for later");
	await setup.wait();
	await runImpl(park, hero, { session: "s1", thread: told });
	const byKaty = (await runImpl((args, ctx) => unpark({ usage: "u4b7a8e53bdc85d7baba7908574e4e350", args, ctx } as ActionCall), hero, { session: "s1", thread: told })).json;
	assert.deepEqual([byKaty.ok, byKaty.changed], [true, true]);
	const byPilot = (await runImpl((args, ctx) => unpark({ usage: "ubb882d28ed6958668ff43c80b271fd59", args, ctx } as ActionCall), hero, { thread: told, pilot: "test-pilot", via: "brij" })).json;
	assert.deepEqual([byPilot.ok, byPilot.changed], [true, false]);
	await assert.rejects(unpark({ usage: "unone", args: {}, ctx: {} as Ctx }), /unpark has no impl for unone/);
});
