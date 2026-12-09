import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i97001357faef5d36813461d632b46ad5 as impl } from "./i97001357faef5d36813461d632b46ad5.ts";

test("pr --list", async () => {
	const t = team(1);
	try {
		const r = await runImpl(impl, t.machines[0]!.main, { list: true });
		assert.deepEqual([r.json.ok, r.json.mode, r.json.prs], [true, "main", []]);
	} finally {
		t.done();
	}
});
