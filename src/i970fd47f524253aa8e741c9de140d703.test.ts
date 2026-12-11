import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { i970fd47f524253aa8e741c9de140d703 as note } from "./i970fd47f524253aa8e741c9de140d703.ts";

test("build note <id> <what> <text>... [--by <who>] [--ref <ref>] [--state <state>] [--proof <url>] [--check <result>] [--owner <cape>] [--fix <url>] [--why <reason>]", async () => {
	const hero = makeHero();
	const { id } = (await runCommand("build", { step: "start", thing: "x" }, { cwd: hero })).build as { id: string };
	const decided = (await runImpl(note, hero, { id, what: "decision", text: ["name", "it", "hello"], by: "Test Pilot" })).json;
	assert.equal(decided.key, "d1");
	assert.deepEqual([decided.build.decisions[0].text, decided.build.decisions[0].by], ["name it hello", "Test Pilot"]);
	const f = (await runImpl(note, hero, { id, what: "friction", text: "seed leaves a stale scaffold", owner: "nosedive-core" })).json;
	assert.equal(f.key, "f1");
	const fixed = (await runImpl(note, hero, { id, what: "friction", text: "f1", fix: "https://github.com/o/r/pull/2" })).json;
	assert.deepEqual([fixed.build.friction[0].text, fixed.build.friction[0].fix], ["seed leaves a stale scaffold", "https://github.com/o/r/pull/2"]);
	assert.equal((await runImpl(note, hero, { id, what: "friction", text: "f9", fix: "x" })).json.code, "missing");
	assert.equal((await runImpl(note, hero, { id, what: "colour", text: "red" })).json.code, "invalid");
	assert.equal((await runImpl(note, hero, { id, what: "status", text: "sleeping" })).json.code, "invalid");
	assert.equal((await runImpl(note, hero, { id, what: "status", text: "checking" })).json.build.status, "checking");
});
