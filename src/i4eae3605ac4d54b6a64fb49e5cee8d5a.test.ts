import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i4eae3605ac4d54b6a64fb49e5cee8d5a as impl } from "./i4eae3605ac4d54b6a64fb49e5cee8d5a.ts";

test("pr --attach <number> [--effort <name>]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		assert.equal((await runImpl(impl, o.main, { attach: "x1" })).json.code, "invalid");
		assert.equal((await runImpl(impl, o.main, { attach: "4" })).json.code, "missing", "no current effort, none named");
	} finally {
		t.done();
	}
});
