import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { i943f0f86ebcf534b8f57b741c217ee10 as ready } from "./i943f0f86ebcf534b8f57b741c217ee10.ts";

test("build ready <id>", async () => {
	const hero = makeHero();
	const run = (params: Record<string, unknown>) => runCommand("build", params, { cwd: hero });
	const { id } = (await run({ step: "start", thing: "x" })).build as { id: string };
	const refused = (await runImpl(ready, hero, { id })).json;
	assert.equal(refused.code, "not-ready");
	assert.ok(refused.details.missing.some((item: string) => item.startsWith("no PR yet")));
	await run({ step: "note", id, what: "pr", text: "https://github.com/o/r/pull/1", state: "draft", proof: "inline", check: "pass: checker, no findings" });
	await run({ step: "note", id, what: "friction", text: "slow step", owner: "katy", state: "wontfix" });
	assert.deepEqual((await runImpl(ready, hero, { id })).json.details.missing, [`friction f1 is wontfix with no reason (\`katy:build note ${id} friction f1 --why <reason>\`)`, `no summary of what to look at (\`katy:build note ${id} look <text>\`)`]);
	await run({ step: "note", id, what: "friction", text: "f1", why: "one-off" });
	await run({ step: "note", id, what: "look", text: "the new command's output" });
	const { json } = await runImpl(ready, hero, { id });
	assert.equal(json.build.status, "ready");
	assert.match(json.report, /^\*\*Ready for you to look at: x\*\*/);
	assert.match(json.report, /won't fix: one-off/);
});
