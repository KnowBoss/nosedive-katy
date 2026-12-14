import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort, readEfforts } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { sh, team } from "../lib/katy/test-team.ts";
import { i4ab936423c1858c7bdbfa830944a28ac as impl } from "./i4ab936423c1858c7bdbfa830944a28ac.ts";

test("effort <name> --lead <pilot> [--dry-run] [--as-lead]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const dry = await runImpl(impl, o.main, { name: "alpha", lead: "other-pilot", dryRun: true });
		assert.deepEqual([dry.json.lead.from, dry.json.lead.to, dry.json.lead.commit], [o.pilot, "other-pilot", null]);
		const r = await runImpl(impl, o.main, { name: "alpha", lead: "other-pilot" });
		assert.match(r.json.lead.command, /push origin [0-9a-f]{40}:refs\/heads\/nosedive\/effort\/alpha$/);
		// Only meta.pilot changes, and nothing switched.
		const root = (await readEfforts(o)).find((e) => e.name === "alpha")!.path;
		assert.deepEqual(sh(o.main, "diff", "--name-only", `${r.json.lead.commit}~1`, r.json.lead.commit), root);
		assert.match(sh(o.main, "diff", `${r.json.lead.commit}~1`, r.json.lead.commit), /^-  pilot: test-pilot\n\+  pilot: other-pilot$/m);
		assert.equal(sh(o.main, "branch", "--show-current"), "main");
		const bad = await runImpl(impl, o.main, { name: "nope", lead: "other-pilot" });
		assert.deepEqual([bad.failed, bad.json.code], [true, "missing"]);
	} finally {
		t.done();
	}
});
