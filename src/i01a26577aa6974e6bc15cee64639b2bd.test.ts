import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i01a26577aa6974e6bc15cee64639b2bd as impl } from "./i01a26577aa6974e6bc15cee64639b2bd.ts";

test("pr --ready-check [--effort <name>]: in main mode with no PR named, there is no current effort to check", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { readyCheck: true });
		assert.deepEqual([r.failed, r.json.ok, r.json.code], [true, false, "main-mode"]);
	} finally {
		t.done();
	}
});
