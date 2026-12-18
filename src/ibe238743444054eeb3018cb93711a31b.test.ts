import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { UNSORTED_THREAD } from "../lib/katy/channel.ts";
import { ibe238743444054eeb3018cb93711a31b as impl } from "./ibe238743444054eeb3018cb93711a31b.ts";

test("thread-title <thread> <title> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const { runCommand } = await import("../lib/katy/commands.ts");
	// Any thread: one katy started, titled as katy chose.
	const said = await runCommand("say", { session: "s1", text: "Here is the plan.", title: "Plan" }, { cwd: hero });
	const thread = said.thread as string;
	const { json } = await runImpl(impl, hero, { thread, title: "Release plan for Friday", pilot: "test-pilot", device: "d1", via: "brij" });
	assert.deepEqual([json.ok, json.title, json.changed], [true, "Release plan for Friday", true]);
	assert.equal((await setup.thread(thread) as Record<string, unknown>).title, "Release plan for Friday");
	assert.deepEqual(await setup.wait(), [], "not handed to katy: it reads the new title with the thread");
	// Recorded in the thread's history: the log's `title` event, by the pilot through brij.
	const { readFile } = await import("node:fs/promises");
	const { join } = await import("node:path");
	const log = (await readFile(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
	const event = log.find((one) => one.kind === "title");
	assert.deepEqual([event.thread, event.title, event.by, event.user, event.via, event.at], [thread, "Release plan for Friday", "pilot", "test-pilot", "brij", json.at]);

	assert.equal((await runImpl(impl, hero, { thread: "01a26084-0000-7000-8000-000000000001", title: "x", pilot: "test-pilot" })).json.code, "missing");
	assert.equal((await runImpl(impl, hero, { thread: "not-an-id", title: "x", pilot: "test-pilot" })).json.code, "invalid");
	// The Unsorted thread keeps its title.
	const unsorted = (await runImpl(impl, hero, { thread: UNSORTED_THREAD, title: "Mine", pilot: "test-pilot" })).json;
	assert.deepEqual([unsorted.ok, unsorted.code], [false, "invalid"]);
	assert.match(unsorted.error as string, /keeps its title/);
});
