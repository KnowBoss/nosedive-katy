import assert from "node:assert/strict";
import { test } from "node:test";
import { worktreeAgent } from "../lib/katy/roster.ts";
import { rosterHero, runImpl } from "../lib/katy/test-hero.ts";
import { i43726ee25e35542b973579f2df716ba2 as assignImpl } from "./i43726ee25e35542b973579f2df716ba2.ts";
import { if4641c6fc5e3503d8d00b5b5d76a7917 as impl } from "./if4641c6fc5e3503d8d00b5b5d76a7917.ts";

test("agent <name> --done", async () => {
	const h = rosterHero();
	try {
		await runImpl(assignImpl, h.dir, { name: "ada-stone", worktree: h.a });
		assert.deepEqual((await runImpl(impl, h.dir, { name: "ada-stone", done: true })).json, { ok: true, agent: "ada-stone", released: h.a });
		assert.equal(worktreeAgent(h.a).agent, null);
		assert.deepEqual((await runImpl(impl, h.dir, { name: "ada-stone", done: true })).json, { ok: true, agent: "ada-stone", released: null }, "idle: nothing to release");
		assert.equal((await runImpl(impl, h.dir, { name: "zed-moss", done: true })).json.code, "missing");
	} finally {
		h.done();
	}
});
