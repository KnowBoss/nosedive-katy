import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { ib694afc3d4a15914a7b782b83afa61c3 as impl } from "./ib694afc3d4a15914a7b782b83afa61c3.ts";

test("effort --new <name> [--branch <branch>] [--pilot <pilot>] [--from <effort>]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const r = await runImpl(impl, o.main, { new: "alpha" });
		assert.deepEqual([r.json.ok, r.json.created.branch, r.json.created.pushed], [true, "nosedive/effort/alpha", true]);
		const b = await runImpl(impl, o.main, { new: "beta", branch: "nosedive/effort/b", pilot: "someone-else", from: "alpha" });
		assert.deepEqual([b.json.created.branch, b.json.created.pilot, b.json.created.base], ["nosedive/effort/b", "someone-else", r.json.created.commit]);
		// A pilot with no kind: pilot doc: refused, missing.
		assert.equal((await runImpl(impl, o.main, { new: "gamma", pilot: "someone" })).json.code, "missing");
		assert.equal((await runImpl(impl, o.main, { new: "alpha" })).json.code, "refused");
	} finally {
		t.done();
	}
});
