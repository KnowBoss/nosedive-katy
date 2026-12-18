import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { Args, Ctx } from "nosedive-core";
import { rosterHero, tempDir } from "../lib/katy/test-hero.ts";
import { i1f2ac156ec9259b0bb68e5bebe9f56b2 as impl } from "./i1f2ac156ec9259b0bb68e5bebe9f56b2.ts";

// The folders here hold no git repos, so no PR is looked up. lib/katy/worktrees.test.ts covers clones and their verdicts.

test("worktrees <dirs>... --audit [--json]", async () => {
	const h = rosterHero();
	const user = tempDir("katy-user-");
	mkdirSync(join(user, "worktrees"), { recursive: true });
	const scratch = tempDir("katy-scratch-");
	mkdirSync(join(scratch, "old-notes"));
	writeFileSync(join(scratch, "old-notes.md"), "a note");
	const set = { NOSEDIVE_USER_DIR: user, NOSEDIVE_HERO: undefined, KATY_PR_PROVIDER: undefined };
	const was = Object.fromEntries(Object.keys(set).map((name) => [name, process.env[name]]));
	const apply = (values: Record<string, string | undefined>) => {
		for (const [name, value] of Object.entries(values)) {
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	};
	apply(set);
	const ctx = (out: string[]) => ({ cwd: h.a, out: (text: string) => void out.push(text), err: () => undefined, stdin: async () => "", capes: [] }) as unknown as Ctx;
	const run = async (args: Args) => {
		const out: string[] = [];
		await impl(args, ctx(out));
		assert.equal(out.length, 1);
		return out[0]!;
	};
	try {
		// The folder's entries are rows beside the usual places', named for the folder; --json gives the same rows.
		const folder = scratch.split("/").pop()!;
		const table = await run({ audit: true, dirs: [scratch] });
		assert.match(table, new RegExp(`\\| ${folder}/old-notes \\|  \\| not a git work tree \\|`));
		assert.match(table, new RegExp(`\\| ${folder}/old-notes\\.md \\| for ${folder}/old-notes \\| loose file \\|`));
		const json = JSON.parse(await run({ audit: true, dirs: [scratch], json: true }));
		assert.equal(json.ok, true);
		assert.deepEqual(json.rows.map((r: { entry: string }) => r.entry), [`${folder}/old-notes`, "feats/a", "feats/b", `${folder}/old-notes.md`]);
		// A directory that isn't there is refused, as JSON.
		const out: string[] = [];
		await assert.rejects(impl({ audit: true, dirs: [join(scratch, "missing")] }, ctx(out)));
		assert.equal(JSON.parse(out[0]!).code, "invalid");
	} finally {
		apply(was);
	}
});
