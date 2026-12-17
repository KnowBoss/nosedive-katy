import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ic029a0ea0bca5ad1a317a54b58f8b8c1 as impl } from "./ic029a0ea0bca5ad1a317a54b58f8b8c1.ts";

test("close-iteration-request --next <next> --pilot <user> [--effort <name>] [--branch <branch>] [--device <id>] [--via <app>]", async () => {
	const { hero, ...setup } = await hookedHero();
	const asked = await runImpl(impl, hero, { next: "done", pilot: "test-pilot", effort: "brij", branch: "work/x.2" });
	assert.equal(asked.json.ok, true);
	const [got] = await setup.wait();
	assert.deepEqual([got!.kind, got!.action, got!.next, got!.effort, got!.branch, got!.thread], ["request", "close-iteration", "done", "brij", "work/x.2", asked.json.thread]);
	// What follows the merge is iteration or done, nothing else: refused, nothing written.
	const refused = await runImpl(impl, hero, { next: "later", pilot: "test-pilot", effort: "brij" });
	assert.deepEqual([refused.json.ok, refused.json.code], [false, "invalid"]);
	assert.deepEqual(await setup.wait(), []);
});
