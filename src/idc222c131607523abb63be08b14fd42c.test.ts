import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { idc222c131607523abb63be08b14fd42c as impl } from "./idc222c131607523abb63be08b14fd42c.ts";

test("pr --ready-check [--effort <name>]: in the hero mode with no PR named, there is no current effort to check", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { readyCheck: true });
		assert.deepEqual([r.failed, r.json.ok, r.json.code], [true, false, "hero-mode"]);
	} finally {
		t.done();
	}
});
