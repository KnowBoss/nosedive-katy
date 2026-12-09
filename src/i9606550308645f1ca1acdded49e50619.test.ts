import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i9606550308645f1ca1acdded49e50619 as impl } from "./i9606550308645f1ca1acdded49e50619.ts";

test("approval <approval> <outcome> --command <command> [--pilot <user>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	assert.equal((await runImpl(impl, hero, { approval: "card-1", outcome: "allow", command: "nosedive land" })).json.ok, true);
	const [got] = await setup.wait();
	assert.deepEqual([got!.kind, got!.approval, got!.outcome, got!.command], ["approval", "card-1", "allow", "nosedive land"]);
});
