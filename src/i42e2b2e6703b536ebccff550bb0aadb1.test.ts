import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { i42e2b2e6703b536ebccff550bb0aadb1 as impl } from "./i42e2b2e6703b536ebccff550bb0aadb1.ts";

test("effort --check <dive>", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const r = await runImpl(impl, o.main, { check: "01a25000-0000-7000-8000-0000000000d1" });
		assert.equal(r.json.ok, true);
		assert.match(r.json.verdict.lines.join("\n"), /which no effort root claims: nothing to check/);
	} finally {
		t.done();
	}
});
