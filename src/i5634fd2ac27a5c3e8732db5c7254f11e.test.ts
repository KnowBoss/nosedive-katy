import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { i27a614706ca2511b82754911a13c64da as tell } from "./i27a614706ca2511b82754911a13c64da.ts";
import { i5634fd2ac27a5c3e8732db5c7254f11e as status } from "./i5634fd2ac27a5c3e8732db5c7254f11e.ts";

test("status", async () => {
	const hero = makeHero();
	const before = (await runImpl(status, hero)).json;
	assert.equal(before.katy.state, "disconnected");
	assert.equal(before.hero.branch, "main");
	const wt = join(tempDir("katy-wt-"), "feat-x");
	spawnSync("git", ["-C", hero, "worktree", "add", "-q", "-b", "feat-x", wt]);
	await runImpl(connect, hero, { session: "s1", harness: "claude-code" });
	await runImpl(tell, hero, { text: "hi", pilot: "dan" });
	const after = (await runImpl(status, wt)).json;
	assert.equal(realpathSync.native(after.hero.dir), realpathSync.native(hero), "a worktree's session reaches the main checkout's katy");
	assert.equal(after.katy.state, "busy");
	assert.equal(after.queue.unread, 1);
	assert.equal(after.worktrees.length, 1);
	assert.equal(after.worktrees[0].branch, "feat-x");
});
