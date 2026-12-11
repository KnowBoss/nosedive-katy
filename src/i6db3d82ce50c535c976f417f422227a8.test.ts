import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i6db3d82ce50c535c976f417f422227a8 as impl } from "./i6db3d82ce50c535c976f417f422227a8.ts";

test("effort-switch <to> --pilot <user> [--from <name>] [--branch <branch>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	// From a shell it waits for the switchover: main, in a hero with no origin, is ready with what is local.
	const done = (await runImpl(impl, hero, { to: "main", from: "main", pilot: "test-pilot" })).json;
	assert.deepEqual([done.ok, done.state, done.to, done.branch], [true, "ready", "main", "main"]);
	const got = await setup.wait();
	assert.deepEqual(got.map((item) => [item.kind, item.to, item.state, item.thread]), [["effort", "main", "preparing", done.thread], ["effort", "main", "ready", done.thread]]);
	// An effort katy can't check (no pilot doc names this checkout's email) is refused before any thread opens.
	const refused = (await runImpl(impl, hero, { to: "brij", pilot: "test-pilot" })).json;
	assert.deepEqual([refused.ok, refused.code], [false, "no-pilot"]);
});
