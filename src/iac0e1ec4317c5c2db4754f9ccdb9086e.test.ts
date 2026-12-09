import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { iac0e1ec4317c5c2db4754f9ccdb9086e as impl } from "./iac0e1ec4317c5c2db4754f9ccdb9086e.ts";

test("find-work-categories [--effort <name>]", async () => {
	const hero = makeHero();
	const { json } = await runImpl(impl, hero);
	assert.deepEqual([json.mode, json.categories.map((c: { key: string }) => c.key)], ["main", ["tidy"]], "on the trunk: main mode");
	assert.equal((await runImpl(impl, hero, { effort: "main" })).json.mode, "main");
	const unknown = await runImpl(impl, hero, { effort: "nope" });
	assert.deepEqual([unknown.failed, unknown.json.code], [true, "missing"]);
});
