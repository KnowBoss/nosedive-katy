import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { if4bc93aafa075cdfbd9ff3ae492c2499 as onboard } from "./if4bc93aafa075cdfbd9ff3ae492c2499.ts";

test("onboard [--session <id>] [--harness <name>]", async () => {
	const hero = makeHero();
	const { json } = await runImpl(onboard, hero, { session: "s1", harness: "claude-code" });
	assert.equal(json.ok, true);
	assert.equal(json.hero.name, "testhero");
	assert.equal(json.you, "not-connected");
	assert.match(json.playbook, /You are katy/);
	assert.deepEqual(json.next[0], "nosedive katy:connect s1 --harness claude-code");
	assert.ok(json.commands.some((c: { command: string }) => c.command === "nosedive katy:wait"));
	assert.ok(!json.commands.some((c: { command: string }) => c.command === "nosedive katy:tell"), "app-side commands are not taught to katy");
});
