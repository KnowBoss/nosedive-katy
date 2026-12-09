import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i6db3d82ce50c535c976f417f422227a8 as impl } from "./i6db3d82ce50c535c976f417f422227a8.ts";

test("effort-switch <to> --pilot <user> [--from <name>] [--branch <branch>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	assert.equal((await runImpl(impl, hero, { to: "brij", from: "main", pilot: "dan" })).json.ok, true);
	const [got] = await setup.wait();
	assert.deepEqual([got!.kind, got!.from, got!.to], ["effort", "main", "brij"]);
});
