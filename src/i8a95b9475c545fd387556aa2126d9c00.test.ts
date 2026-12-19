import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createEffort, switchEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { commit, sh, team } from "../lib/katy/test-team.ts";
import { i8a95b9475c545fd387556aa2126d9c00 as impl } from "./i8a95b9475c545fd387556aa2126d9c00.ts";

test("effort --migrate <name> [--dry-run]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const path = sh(o.main, "ls-files", "efforts");
		commit(o.main, "feat(alpha): an older root", { [path]: readFileSync(join(o.main, path), "utf8").replace(/\nmeta:\n/, "\nmeta:\n  iteration: 2\n  hero-pr: https://github.com/o/hero/pull/12\n") });
		const dry = await runImpl(impl, o.main, { migrate: "alpha", dryRun: true });
		assert.equal(dry.failed, false, JSON.stringify(dry.json));
		assert.deepEqual([dry.json.migration.migrated, dry.json.migration.dryRun], [false, true]);
		const r = await runImpl(impl, o.main, { migrate: "alpha" });
		assert.deepEqual([r.json.ok, r.json.migration.migrated], [true, true]);
		assert.match(readFileSync(join(o.main, path), "utf8"), /^ {2}current-iteration: 2\n {2}iterations:\n {4}- n: 2\n {6}hero-pr: https:\/\/github\.com\/o\/hero\/pull\/12\n/m);
		const again = await runImpl(impl, o.main, { migrate: "alpha" });
		assert.deepEqual([again.json.migration.migrated, again.json.migration.already], [false, true]);
	} finally {
		t.done();
	}
});
