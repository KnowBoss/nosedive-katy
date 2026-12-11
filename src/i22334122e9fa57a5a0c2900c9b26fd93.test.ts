import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { rosterHero, runImpl } from "../lib/katy/test-hero.ts";
import { i22334122e9fa57a5a0c2900c9b26fd93 as impl } from "./i22334122e9fa57a5a0c2900c9b26fd93.ts";

const FEAT = "01a24214-0000-7000-8000-0000000000f5";

test("agents", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
		h.git(h.b, "config", "--worktree", "nosedive.agent", "milo-hart");
		h.git(h.b, "config", "--worktree", "nosedive.feat", FEAT);
		// From a worktree too: the roster is the main checkout's.
		const { json, failed } = await runImpl(impl, h.a);
		assert.equal(failed, false);
		assert.deepEqual(json.roster.map((r: { name: string; busy: boolean }) => [r.name, r.busy]), [["milo-hart", true], ["ada-voss", false]]);
		assert.deepEqual([json.roster[0].worktree.branch, json.roster[0].worktree.feat], ["b", FEAT]);
		assert.equal(json.worktreeConfig, true);
		assert.deepEqual(json.generated, []);
	} finally {
		h.done();
	}
});
