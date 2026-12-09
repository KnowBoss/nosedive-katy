import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i33e8a1a396885570a8b2efc5432f3847 as impl } from "./i33e8a1a396885570a8b2efc5432f3847.ts";

test("efforts", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const r = await runImpl(impl, o.main, {});
		assert.equal(r.json.ok, true);
		assert.deepEqual([r.json.mode, r.json.efforts.map((e: { name: string }) => e.name), r.json.findWork.categories.map((c: { key: string }) => c.key)], ["main", ["alpha"], ["tidy"]]);
	} finally {
		t.done();
	}
});
