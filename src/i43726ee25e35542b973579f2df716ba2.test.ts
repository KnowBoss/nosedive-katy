import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { worktreeAgent } from "../lib/katy/roster.ts";
import { rosterHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { i43726ee25e35542b973579f2df716ba2 as impl } from "./i43726ee25e35542b973579f2df716ba2.ts";

const FEAT = "01a24214-83bf-7339-a6c1-1f5480329875";
const DIVE = "01a24214-83bf-7339-a6c1-1f54803298d1";

test("agent <name> --worktree <path> [--feat <id>] [--dive <id>] [--pr <url>]", async () => {
	const h = rosterHero();
	try {
		const { json, failed } = await runImpl(impl, h.dir, { name: "ada-stone", worktree: h.a, feat: FEAT, dive: DIVE });
		assert.equal(failed, false, json.error);
		assert.deepEqual([json.agent, json.worktree, json.branch, json.feat, json.dive], ["ada-stone", h.a, "a", FEAT, DIVE]);
		assert.equal(worktreeAgent(h.a).agent, "ada-stone");
		const off = await runImpl(impl, h.dir, { name: "milo-hart", worktree: h.b });
		assert.deepEqual([off.failed, off.json.code], [true, "missing"], "off the roster");
		assert.equal((await runImpl(impl, h.dir, { name: "ada-stone", worktree: h.b })).json.code, "busy");
		assert.equal((await runImpl(impl, h.dir, { name: "ada-stone" })).json.code, "invalid", "no worktree");
	} finally {
		h.done();
	}
});

test("agent --worktree takes a git work tree outside the hero, with its repo, branch and --pr", async () => {
	const h = rosterHero();
	const clone = tempDir("katy-cape-");
	const git = (...args: string[]) => spawnSync("git", ["-C", clone, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	git("init", "-q", "-b", "work/x");
	git("remote", "add", "origin", "git@github.com:KnowBoss/nosedive-brij.git");
	git("commit", "-q", "--allow-empty", "-m", "x");
	const pr = "https://github.com/KnowBoss/nosedive-brij/pull/16";
	const { json, failed } = await runImpl(impl, h.dir, { name: "ada-stone", worktree: clone, pr });
	assert.equal(failed, false, json.error);
	assert.deepEqual([json.worktree, json.branch, json.repo, json.pr, json.external], [clone, "work/x", "git@github.com:KnowBoss/nosedive-brij.git", pr, true]);
	assert.equal(git("config", "--get", "nosedive.agent").stdout, "", "nothing is written in that repo");
	assert.equal((await runImpl(impl, h.dir, { name: "ada-stone", worktree: clone, pr: "12" })).json.code, "invalid", "--pr is a URL");
});
