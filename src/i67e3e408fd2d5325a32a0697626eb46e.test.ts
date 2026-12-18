import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i67e3e408fd2d5325a32a0697626eb46e as impl } from "./i67e3e408fd2d5325a32a0697626eb46e.ts";

test("watch-pr --follow-effort <effort> --katy-thread <id>", async () => {
	const hero = makeHero();
	const noThread = await runImpl(impl, hero, { followEffort: "alpha", katyThread: "01a28700-0000-7000-8000-000000000001" });
	assert.deepEqual([noThread.failed, noThread.json.code], [true, "no-thread"]);
	const bad = await runImpl(impl, hero, { followEffort: "no such effort!", katyThread: "01a28700-0000-7000-8000-000000000001" });
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
});
