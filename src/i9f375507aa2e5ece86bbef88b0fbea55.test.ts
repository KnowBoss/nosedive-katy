import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i9f375507aa2e5ece86bbef88b0fbea55 as importEvents } from "./i9f375507aa2e5ece86bbef88b0fbea55.ts";

test("import <source> --events <file> [--heard <ids>] [--drop <paths>]", async () => {
	const hero = makeHero();
	const id = "0a000000-0000-4000-8000-000000000001";
	const file = join(mkdtempSync(join(tmpdir(), "katy-import-")), "events.json");
	writeFileSync(file, JSON.stringify([{ kind: "message", id, at: "2026-12-08T10:00:00.000Z", from: "pilot", text: "from the bridge", user: "dan" }]));
	const { json } = await runImpl(importEvents, hero, { source: "bridge", events: file, heard: id, drop: "bridge-chat.json" });
	assert.deepEqual([json.ok, json.added, json.heard, json.drop], [true, 1, 1, ["bridge-chat.json"]]);
	const { items } = (await runCommand("thread", {}, { cwd: hero })) as { items: { id: string; status: string }[] };
	assert.equal(items.find((item) => item.id === id)?.status, "heard");
	assert.equal((await runImpl(importEvents, hero, { source: "bridge", events: file })).json.added, 0);
	assert.equal((await runImpl(importEvents, hero, { source: "bridge", events: join(tmpdir(), "no-such-events.json") })).json.code, "missing");
});
