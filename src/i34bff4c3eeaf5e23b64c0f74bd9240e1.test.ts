import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i34bff4c3eeaf5e23b64c0f74bd9240e1 as impl } from "./i34bff4c3eeaf5e23b64c0f74bd9240e1.ts";

test("effort <name>", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const r = await runImpl(impl, o.main, { name: "alpha" });
		// The switchover's answer (katy-effort-switchover): its thread, the state, and how to find work.
		assert.deepEqual([r.json.ok, r.json.state, r.json.to, r.json.branch, r.json.findWork.stage], [true, "ready", "alpha", "alpha", "design"]);
		assert.ok(r.json.thread);
		const back = await runImpl(impl, o.main, { name: "main" });
		assert.deepEqual([back.json.from, back.json.to], ["alpha", "main"]);
		const bad = await runImpl(impl, o.main, { name: "nope" });
		assert.deepEqual([bad.failed, bad.json.code], [true, "missing"]);
	} finally {
		t.done();
	}
});
