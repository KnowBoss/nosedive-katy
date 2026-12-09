import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i8506f2276d5b5402826558811355be54 as impl } from "./i8506f2276d5b5402826558811355be54.ts";

test("pr [--refresh]", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { refresh: true });
		assert.deepEqual([r.json.ok, r.json.mode, r.json.pr], [true, "main", null]);
	} finally {
		t.done();
	}
});
