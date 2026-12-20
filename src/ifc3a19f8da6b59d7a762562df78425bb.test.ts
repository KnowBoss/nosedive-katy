import assert from "node:assert/strict";
import { test } from "node:test";
import { runImpl } from "../lib/katy/test-hero.ts";
import { team } from "../lib/katy/test-team.ts";
import { ifc3a19f8da6b59d7a762562df78425bb as impl } from "./ifc3a19f8da6b59d7a762562df78425bb.ts";

test("effort --new <name> [--branch <branch>] [--lead <lead>] [--pilot <pilot>] [--from <effort>]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const r = await runImpl(impl, o.main, { new: "alpha" });
		assert.deepEqual([r.json.ok, r.json.created.branch, r.json.created.pushed], [true, "nosedive/katy/effort/alpha", true]);
		const b = await runImpl(impl, o.main, { new: "beta", branch: "nosedive/katy/effort/b", pilot: "someone", from: "alpha" });
		assert.deepEqual([b.json.created.branch, b.json.created.pilot, b.json.created.base], ["nosedive/katy/effort/b", "someone", r.json.created.commit]);
		assert.equal((await runImpl(impl, o.main, { new: "alpha" })).json.code, "refused");
		// --lead names the lead; --pilot, its older alias, still does (above); both naming different leads is refused.
		const g = await runImpl(impl, o.main, { new: "gamma", lead: "sam" });
		assert.deepEqual([g.json.ok, g.json.created.lead, g.json.created.pilot], [true, "sam", "sam"]);
		const same = await runImpl(impl, o.main, { new: "delta", lead: "sam", pilot: "sam" });
		assert.equal(same.json.created.lead, "sam", "the same lead by both flags is taken");
		const clash = await runImpl(impl, o.main, { new: "epsilon", lead: "sam", pilot: "alex" });
		assert.deepEqual([clash.json.ok, clash.json.code], [false, "invalid"]);
		// A lead on more than one line would not read back as written: refused before any commit, by either flag.
		for (const flag of ["lead", "pilot"]) assert.deepEqual(((j) => [j.ok, j.code])((await runImpl(impl, o.main, { new: "zeta", [flag]: "Sam\nLee" })).json), [false, "invalid"], flag);
		assert.equal((await runImpl(impl, o.main, { new: "zeta", lead: "sam" })).json.created.lead, "sam", "nothing of the refused zeta was made");
	} finally {
		t.done();
	}
});
