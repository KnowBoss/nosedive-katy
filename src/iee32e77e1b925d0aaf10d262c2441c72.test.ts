import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Args, Ctx } from "nosedive-core";
import { rosterHero, tempDir } from "../lib/katy/test-hero.ts";
import { iee32e77e1b925d0aaf10d262c2441c72 as impl } from "./iee32e77e1b925d0aaf10d262c2441c72.ts";

// The hero has no origin, so no PR is looked up: its worktrees' PR state is unknown. lib/katy/worktrees.test.ts covers the rules.

test("worktrees --audit [--json]", async () => {
	const h = rosterHero();
	const user = tempDir("katy-user-");
	mkdirSync(join(user, "worktrees", "notes"), { recursive: true });
	writeFileSync(join(user, "worktrees", "notes.md"), "a note");
	const set = { NOSEDIVE_USER_DIR: user, NOSEDIVE_HERO: undefined, KATY_PR_PROVIDER: undefined };
	const was = Object.fromEntries(Object.keys(set).map((name) => [name, process.env[name]]));
	const apply = (values: Record<string, string | undefined>) => {
		for (const [name, value] of Object.entries(values)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	};
	apply(set);
	const run = async (args: Args) => {
		const out: string[] = [];
		const ctx = { cwd: h.a, out: (text: string) => void out.push(text), err: () => undefined, stdin: async () => "", capes: [] } as unknown as Ctx;
		await impl(args, ctx);
		assert.equal(out.length, 1);
		return out[0]!;
	};
	try {
		// A person at a shell gets the table, totals first; --json the same rows as one line.
		const table = await run({ audit: true });
		assert.match(table, /^\*\*4 entries\*\* \(3 directories, 1 loose file\): SAFE 0, KEEP 0, CHECK 4\.\n/);
		assert.match(table, /\| feats\/a \| hero@a \(no upstream\) \| hero worktree \| clean \| 1: \w{8} \| unknown \| unpushed \|  \| CHECK: 1 unpushed commit with no upstream equivalent \|/);
		assert.match(table, /\| notes \|  \| not a git work tree \|  \|  \|  \|  \|  \| CHECK: not a git work tree \|/);
		assert.match(table, /\| notes\.md \| for notes \| loose file \|/);
		const json = JSON.parse(await run({ audit: true, json: true }));
		assert.equal(json.ok, true);
		assert.equal(json.markdown, undefined, "--json gives the rows, not the table");
		assert.deepEqual(json.rows.map((r: { entry: string; verdict: string }) => [r.entry, r.verdict]), [["notes", "CHECK"], ["feats/a", "CHECK"], ["feats/b", "CHECK"], ["notes.md", "CHECK"]]);
		assert.deepEqual(json.totals, { entries: 4, dirs: 3, files: 1, safe: 0, keep: 0, check: 4 });
		// Without --audit it refuses, as JSON.
		const out: string[] = [];
		await assert.rejects(impl({}, { cwd: h.a, out: (text: string) => void out.push(text), err: () => undefined, stdin: async () => "", capes: [] } as unknown as Ctx));
		assert.equal(JSON.parse(out[0]!).code, "invalid");
	} finally {
		apply(was);
	}
});
