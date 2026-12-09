import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i7b82416f27b35e408a6cfde0ca4fe52f as impl } from "./i7b82416f27b35e408a6cfde0ca4fe52f.ts";

test("pr --upload <file>", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { upload: "flow.png" });
		assert.deepEqual([r.failed, r.json.code], [true, "main-mode"]);
	} finally {
		t.done();
	}
});
