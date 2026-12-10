import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { id7918a8ad59e58e0b7c4b427eb43ff9e as list } from "./id7918a8ad59e58e0b7c4b427eb43ff9e.ts";

test("build list [--all]", async () => {
	const hero = makeHero();
	assert.deepEqual((await runImpl(list, hero)).json.builds, []);
	const a = (await runCommand("build", { step: "start", thing: "one" }, { cwd: hero })).build as { id: string };
	await runCommand("build", { step: "start", thing: "two" }, { cwd: hero });
	await runCommand("build", { step: "close", id: a.id, reason: "merged" }, { cwd: hero });
	assert.deepEqual((await runImpl(list, hero)).json.builds.map((b: { thing: string }) => b.thing), ["two"]);
	assert.equal((await runImpl(list, hero, { all: true })).json.builds.length, 2);
});
