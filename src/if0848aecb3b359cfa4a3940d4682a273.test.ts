import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { if0848aecb3b359cfa4a3940d4682a273 as say } from "./if0848aecb3b359cfa4a3940d4682a273.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

test("say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]", async () => {
	const hero = makeHero();
	assert.equal((await runImpl(say, hero, { session: "s1", text: "hi" })).json.code, "not-connected");
	await runImpl(connect, hero, { session: "s1" });
	const said = await runImpl(say, hero, { session: "s1", text: "Good morning" });
	assert.equal(said.json.ok, true);
	const items = (await runImpl(thread, hero)).json.items;
	assert.equal(items.at(-1).from, "katy");
	assert.equal(items.at(-1).text, "Good morning");
	assert.equal((await runImpl(say, hero, { session: "s1", text: "x", thread: "nope" })).json.code, "invalid");
	assert.equal((await runImpl(say, hero, { session: "s1", text: "x", feat: "01a25000-0000-7000-8000-00000000dead" })).json.code, "no-feat", "a feat names a doc the hero holds");
	assert.deepEqual((await runImpl(say, hero, { session: "s1", text: "About the hero.", feat: "01a25325-0000-7000-8000-000000000001" })).json.feat, { id: "01a25325-0000-7000-8000-000000000001", name: "testhero" });
	// A plan answers the pilot's ✓ (a carry-on): with no --reply-to, or replying to anything else, it is refused.
	assert.equal((await runImpl(say, hero, { session: "s1", text: "plan", thread: said.json.thread, plan: true })).json.code, "invalid");
});

test("say --thread naming no thread is refused as missing, as --reply-to is, and writes nothing", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	const started = await runImpl(say, hero, { session: "s1", text: "Good morning." });
	const unknown = await runImpl(say, hero, { session: "s1", text: "Hello there.", thread: "01a26000-0000-7000-8000-000000000abd" });
	assert.deepEqual([unknown.failed, unknown.json.code], [true, "missing"]);
	const view = await runCommand("thread", {}, { cwd: hero });
	assert.equal((view.threads as { id: string }[]).some((one) => one.id === "01a26000-0000-7000-8000-000000000abd"), false, "no stray thread");
	assert.equal((view.items as { text?: string }[]).some((item) => item.text === "Hello there."), false, "no message");
	const known = await runImpl(say, hero, { session: "s1", text: "Still here.", thread: started.json.thread });
	assert.deepEqual([known.json.ok, known.json.thread], [true, started.json.thread], "a thread that exists still takes it");
});

test("say into a deleted thread is refused as deleted, by --thread or --reply-to, and writes nothing; a closed thread still takes it (#263)", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await (await import("../lib/katy/test-hero.ts")).hookedHero();
	const pilot = { pilot: "test-pilot", via: "brij" };
	const told = await setup.tell("tidy this up");
	const kept = await setup.tell("and this");
	await runCommand("close", { thread: told, ...pilot }, { cwd: hero });
	await runCommand("close", { thread: kept, ...pilot }, { cwd: hero });
	await runCommand("delete", { thread: told, ...pilot }, { cwd: hero });
	const before = (await runCommand("thread", {}, { cwd: hero })).items as unknown[];
	for (const where of [{ thread: told }, { "reply-to": told }, { thread: told, "reply-to": told }]) {
		const refused = await runImpl(say, hero, { session: "s1", text: "Done.", ...where });
		assert.deepEqual([refused.failed, refused.json.code], [true, "deleted"], JSON.stringify(where));
		assert.match(refused.json.error, new RegExp(`Thread ${told} was deleted.*start a new thread`));
	}
	assert.equal(((await runCommand("thread", {}, { cwd: hero })).items as unknown[]).length, before.length, "nothing written");
	const closed = await runImpl(say, hero, { session: "s1", text: "One more thing.", thread: kept });
	assert.deepEqual([closed.json.ok, closed.json.thread], [true, kept], "a closed thread that isn't deleted still takes it");
});

test("say that starts a thread without --title names it from its first sentence; --title, --thread and --reply-to get none derived (katy-thread-titles)", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await (await import("../lib/katy/test-hero.ts")).hookedHero();
	const threadsOf = async () => (await runCommand("thread", {}, { cwd: hero })).threads as { id: string; title?: string; titleDerived?: true }[];
	const pick = (one?: { title?: string; titleDerived?: true }) => [one?.title, one?.titleDerived];
	const started = await runImpl(say, hero, { session: "s1", text: "**PR #66 is green** and ready for you. It has proof." });
	assert.equal(started.json.ok, true, started.json.error);
	assert.deepEqual([started.json.title, started.json.titleDerived], ["PR #66 is green and ready for you", true]);
	assert.deepEqual(pick((await threadsOf()).find((one) => one.id === started.json.thread)), ["PR #66 is green and ready for you", true], "the thread carries it, marked derived");
	const titled = await runImpl(say, hero, { session: "s1", text: "Long text here.", title: "Status" });
	assert.deepEqual([titled.json.title, titled.json.titleDerived], ["Status", undefined], "a given title is kept");
	assert.deepEqual(pick((await threadsOf()).find((one) => one.id === titled.json.thread)), ["Status", undefined], "a given title isn't marked derived");
	const inThread = await runImpl(say, hero, { session: "s1", text: "Follow-up.", thread: started.json.thread });
	assert.deepEqual([inThread.json.title, inThread.json.titleDerived], [undefined, undefined]);
	assert.equal((await threadsOf()).find((one) => one.id === started.json.thread)?.title, "PR #66 is green and ready for you", "a message in the thread doesn't rename it");
	const thread = await setup.tell("why no titles?");
	const told = ((await runCommand("thread", {}, { cwd: hero })).items as Record<string, any>[]).find((item) => item.kind === "message" && item.from === "pilot" && item.text === "why no titles?")!;
	const reply = await runImpl(say, hero, { session: "s1", text: "Because I left --title off.", "reply-to": told.id });
	assert.deepEqual([reply.json.ok, reply.json.thread, reply.json.title], [true, thread, undefined], "text with --title in it binds whole; a reply names nothing");
	// A garbled id (the right head, another id's tail): refused as missing, naming the pilot's item it starts like.
	const garbled = `${told.id.split("-")[0]}-9c23-40b9-80f8-8f3a5853879f`;
	const missing = await runImpl(say, hero, { session: "s1", text: "x", "reply-to": garbled });
	assert.deepEqual([missing.failed, missing.json.code], [true, "missing"]);
	assert.match(missing.json.error, new RegExp(`Did you mean ${told.id}\\?`));
});
