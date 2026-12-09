import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ib12cde518c725073b6b4aa654fc0c87e as impl } from "./ib12cde518c725073b6b4aa654fc0c87e.ts";

test("propose <session> <text> --thread <id>", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("find me work");
	const { json } = await runImpl(impl, hero, { session: "s1", text: "Fix the flaky test", thread: told });
	assert.equal(json.thread, told);
	assert.equal((await runImpl(impl, hero, { session: "s1", text: "x" })).json.code, "invalid");
});
