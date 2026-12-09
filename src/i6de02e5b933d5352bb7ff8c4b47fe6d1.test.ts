import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i6de02e5b933d5352bb7ff8c4b47fe6d1 as impl } from "./i6de02e5b933d5352bb7ff8c4b47fe6d1.ts";

test("asker --cwd <dir> [--session <id>] [--agent-id <id>] [--agent-type <type>] [--dive <id>]", async () => {
	const hero = makeHero();
	const { json, failed } = await runImpl(impl, hero, { cwd: hero, agentId: "a04ed4ad38ae96b74", agentType: "Explore" });
	assert.equal(failed, false, json.error);
	assert.deepEqual([json.name, json.kind, json.worktree], ["a subagent of KATY", "subagent", hero]);
	assert.equal((await runImpl(impl, hero, {})).json.code, "invalid", "--cwd is required");
});
