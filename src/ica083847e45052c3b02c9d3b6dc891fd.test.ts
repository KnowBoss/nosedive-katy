import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ica083847e45052c3b02c9d3b6dc891fd as impl } from "./ica083847e45052c3b02c9d3b6dc891fd.ts";

test("close <thread> --pilot <user> [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("enough");
	await setup.wait();
	assert.equal((await runImpl(impl, hero, { thread: told, pilot: "test-pilot", via: "brij" })).json.ok, true);
	assert.deepEqual((await setup.wait()).map((item) => item.action), ["closed"]);
});
