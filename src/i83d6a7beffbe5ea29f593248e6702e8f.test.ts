import assert from "node:assert/strict";
import { test } from "node:test";
import type { ActionCall, Args, Ctx } from "nosedive-core";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i01a28530bc9675189c54efeb5a0167cc as threadTitle } from "./i01a28530bc9675189c54efeb5a0167cc.ts";
import { i83d6a7beffbe5ea29f593248e6702e8f as impl } from "./i83d6a7beffbe5ea29f593248e6702e8f.ts";

/** The thread-title action as nosedive calls it (`katy:thread-title …`): its entrypoint, routing a usage by its id. */
const asAction = (usage: string) => (args: Args, ctx: Ctx) => threadTitle({ usage, args, ctx } as ActionCall);

test("thread-title <session> <thread> <title>", async () => {
	const { hero, ...setup } = await hookedHero();
	const { runCommand } = await import("../lib/katy/commands.ts");
	// A thread katy started with no --title: titled by its first sentence, which says so.
	const said = await runCommand("say", { session: "s1", text: "So, about that thing from earlier. It needs a look." }, { cwd: hero });
	const thread = said.thread as string;
	assert.equal((await setup.thread(thread) as Record<string, unknown>).titleDerived, true);
	const before = (await setup.thread(thread) as Record<string, unknown>).updatedAt;
	// Keeping the derived title's text is a change once: it confirms it, no longer derived; again, it is no change.
	const derived = (await setup.thread(thread) as Record<string, unknown>).title as string;
	const kept = (await runImpl(impl, hero, { session: "s1", thread, title: derived })).json;
	assert.deepEqual([kept.changed, (await setup.thread(thread) as Record<string, unknown>).titleDerived], [true, undefined]);
	assert.equal((await runImpl(impl, hero, { session: "s1", thread, title: derived })).json.changed, false);

	const { json } = await runImpl(impl, hero, { session: "s1", thread, title: "  Flaky login\n test  " });
	assert.deepEqual([json.ok, json.thread, json.title, json.changed], [true, thread, "Flaky login test", true], "one line, trimmed");
	const shown = await setup.thread(thread) as Record<string, unknown>;
	assert.deepEqual([shown.title, shown.titleDerived, shown.updatedAt], ["Flaky login test", undefined, before], "the new title, not derived; not activity");
	assert.deepEqual(await setup.wait(), [], "a retitle is the thread's name, not a request for katy");

	const again = (await runImpl(impl, hero, { session: "s1", thread, title: "Flaky login test" })).json;
	assert.deepEqual([again.ok, again.changed], [true, false], "idempotent");
	// A long title is clipped to 120 code points; an empty one is refused.
	assert.equal(((await runImpl(impl, hero, { session: "s1", thread, title: "x".repeat(200) })).json.title as string).length, 120);
	assert.equal((await runImpl(impl, hero, { session: "s1", thread, title: "   " })).json.code, "invalid");
});

test("thread-title: the action routes both usages; a closed thread retitles, a deleted one and another session's don't", async () => {
	const { hero, ...setup } = await hookedHero();
	const { runCommand } = await import("../lib/katy/commands.ts");
	const told = await setup.tell("hey so");
	await setup.wait();
	const byKaty = (await runImpl(asAction("u83d6a7beffbe5ea29f593248e6702e8f"), hero, { session: "s1", thread: told, title: "Dark mode" })).json;
	assert.deepEqual([byKaty.ok, byKaty.title], [true, "Dark mode"]);
	await assert.rejects(threadTitle({ usage: "unone", args: {}, ctx: {} as Ctx }), /thread-title has no impl for unone/);

	assert.equal((await runImpl(impl, hero, { session: "s2", thread: told, title: "Mine" })).json.code, "taken-over");
	await runCommand("close", { thread: told, pilot: "test-pilot", via: "brij" }, { cwd: hero });
	const closed = (await runImpl(impl, hero, { session: "s1", thread: told, title: "Dark mode, shipped" })).json;
	assert.deepEqual([closed.ok, (await setup.thread(told) as Record<string, unknown>).title], [true, "Dark mode, shipped"]);
	// The pilot's usage: saving katy's very text makes the title theirs (katy-rpc 1.28.2), and katy's is refused after.
	const byPilot = (await runImpl(asAction("ube238743444054eeb3018cb93711a31b"), hero, { thread: told, title: "Dark mode, shipped", pilot: "test-pilot", via: "brij" })).json;
	assert.deepEqual([byPilot.ok, byPilot.changed, (await setup.thread(told) as Record<string, unknown>).titledBy], [true, true, "pilot"]);
	assert.equal((await runImpl(impl, hero, { session: "s1", thread: told, title: "Dark mode" })).json.code, "pilot-titled");
	await runCommand("delete", { thread: told, pilot: "test-pilot", via: "brij" }, { cwd: hero });
	const refused = await runImpl(impl, hero, { session: "s1", thread: told, title: "Back" });
	assert.deepEqual([refused.json.ok, refused.json.code, refused.failed], [false, "invalid", true]);
	assert.equal((await runImpl(impl, hero, { session: "s1", thread: "01a26084-0000-7000-8000-000000000001", title: "None" })).json.code, "missing");
});
