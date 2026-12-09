import assert from "node:assert/strict";
import { test } from "node:test";
import { worktreeAgent } from "../lib/katy/roster.ts";
import { rosterHero, runImpl } from "../lib/katy/test-hero.ts";
import { i821e0f4b22525ea0866c1d059d7c63f7 as impl } from "./i821e0f4b22525ea0866c1d059d7c63f7.ts";

const FEAT = "01a24214-83bf-7339-a6c1-1f5480329875";
const DIVE = "01a24214-83bf-7339-a6c1-1f54803298d1";

test("agent <name> --worktree <path> [--feat <id>] [--dive <id>]", async () => {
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
