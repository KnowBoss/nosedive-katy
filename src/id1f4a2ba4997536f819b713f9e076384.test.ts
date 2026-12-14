import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { id1f4a2ba4997536f819b713f9e076384 as impl } from "./id1f4a2ba4997536f819b713f9e076384.ts";

test("pr --attach <number> [--effort <name>] [--as-lead]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		assert.equal((await runImpl(impl, o.main, { attach: "x1" })).json.code, "invalid");
		assert.equal((await runImpl(impl, o.main, { attach: "4" })).json.code, "missing", "no current effort, none named");
	} finally {
		t.done();
	}
});
