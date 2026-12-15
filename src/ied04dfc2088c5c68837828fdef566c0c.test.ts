import assert from "node:assert/strict";
import { test } from "node:test";
import { agentHero, runImpl } from "../lib/katy/test-hero.ts";
import { i733410b3387f5120b45c7ae2eb5f10d5 as own } from "./i733410b3387f5120b45c7ae2eb5f10d5.ts";
import { ied04dfc2088c5c68837828fdef566c0c as impl } from "./ied04dfc2088c5c68837828fdef566c0c.ts";

test("agent-push [--worktree <path>] [--allow-dirty]", async () => {
	const h = agentHero();
	try {
		assert.equal((await runImpl(impl, h.dir, { worktree: h.dir })).json.code, "not-agent-worktree", "the hero's checkout is katy's");
		assert.equal((await runImpl(impl, h.dir, { worktree: h.a })).json.code, "not-agent-worktree", "a worktree katy didn't make an agent's own");
		const home = (await runImpl(own, h.dir, { name: "ada-stone", own: "hero", target: "work/x" })).json;
		h.git(home.worktree, "commit", "-q", "--allow-empty", "-m", "agent work");
		const { json, failed } = await runImpl(impl, h.dir, { worktree: home.worktree });
		assert.equal(failed, false, json.error);
		assert.deepEqual([json.agent, json.branch, json.target, json.pushed, json.forced, json.old], ["ada-stone", home.branch, "work/x", true, false, null]);
		assert.equal(h.tip(home.branch), json.new, "its own branch only");
		assert.equal(h.tip("work/x"), h.tip("main"), "the target and main untouched");
	} finally {
		h.restore();
		h.done();
	}
});
