import assert from "node:assert/strict";
import { test } from "node:test";
import { agentHero, runImpl } from "../lib/katy/test-hero.ts";
import { i733410b3387f5120b45c7ae2eb5f10d5 as impl } from "./i733410b3387f5120b45c7ae2eb5f10d5.ts";

test("agent <name> --own <repo> [--target <branch>] [--private] [--feat <id>] [--dive <id>] [--pr <url>]", async () => {
	const h = agentHero();
	try {
		assert.equal((await runImpl(impl, h.dir, { name: "ada-stone", own: "hero" })).json.code, "no-target", "the hero mode has no effort to adopt into");
		assert.equal((await runImpl(impl, h.dir, { name: "ada-stone", own: "hero", target: "main" })).json.code, "trunk");
		const { json, failed } = await runImpl(impl, h.dir, { name: "ada-stone", own: "hero", target: "work/x" });
		assert.equal(failed, false, json.error);
		assert.match(json.branch, /^nosedive\/katy\/agent\/ada-stone\.[0-9a-f]{6}$/);
		assert.deepEqual([json.assigned, json.target, json.home.created, json.home.public], [true, "work/x", true, false]);
		h.git(json.worktree, "commit", "-q", "--allow-empty", "-m", "x");
		const bare = h.git(json.worktree, "push", "-q");
		assert.equal(bare.status, 0, bare.stderr);
		assert.equal(h.tip(json.branch), h.git(json.worktree, "rev-parse", "HEAD").stdout.trim(), "a bare push reaches its own branch");
		assert.equal(h.tip("work/x"), h.tip("main"), "never the target");
		const again = (await runImpl(impl, h.dir, { name: "ada-stone", own: "hero", target: "work/x" })).json;
		assert.deepEqual([again.worktree, again.home.created], [json.worktree, false], "kept between jobs");
	} finally {
		h.restore();
		h.done();
	}
});
