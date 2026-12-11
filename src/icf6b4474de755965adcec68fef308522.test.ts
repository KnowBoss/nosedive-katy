import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { icf6b4474de755965adcec68fef308522 as impl } from "./icf6b4474de755965adcec68fef308522.ts";

test("push-request --pilot <user> [--effort <name>] [--branch <branch>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	assert.equal((await runImpl(impl, hero, { pilot: "test-pilot", effort: "brij", branch: "work/x" })).json.ok, true);
	const [got] = await setup.wait();
	assert.deepEqual([got!.kind, got!.action, got!.effort, got!.branch], ["request", "push", "brij", "work/x"]);
});
