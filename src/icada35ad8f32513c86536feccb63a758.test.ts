import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { sh, team } from "../lib/katy/test-team.ts";
import { icada35ad8f32513c86536feccb63a758 as impl } from "./icada35ad8f32513c86536feccb63a758.ts";

test("efforts --match <words>: the roots whose name matches, best first, an effort on another machine's branch included", async () => {
	const t = team(2);
	try {
		const [a, b] = [t.machines[0]!, t.machines[1]!];
		// Made (and pushed) on one machine: the other sees it only on origin's effort branch.
		await createEffort(a, "billing-dashboards");
		await createEffort(a, "billing-api");
		await createEffort(a, "onboarding");
		sh(b.main, "fetch", "-q", "origin");
		const r = await runImpl(impl, b.main, { match: "the billing dashboards for finance" });
		assert.equal(r.json.ok, true);
		assert.deepEqual(r.json.matches.map((m: { name: string; score: number; words: string[] }) => [m.name, m.score, m.words]), [["billing-dashboards", 6, ["billing", "dashboard"]], ["billing-api", 3, ["billing"]]]);
		const top = r.json.matches[0];
		assert.deepEqual([top.branch, top.mine, top.current, typeof top.gist], ["nosedive/effort/billing-dashboards", true, false, "string"]);
		// The usual answer is all there too.
		assert.deepEqual([r.json.mode, r.json.efforts.map((e: { name: string }) => e.name)], ["main", ["billing-api", "billing-dashboards", "onboarding"]]);
		const none = await runImpl(impl, b.main, { match: "telemetry" });
		assert.deepEqual(none.json.matches, []);
		const filler = await runImpl(impl, b.main, { match: "a new effort for the" });
		assert.deepEqual([filler.json.ok, filler.json.code], [false, "invalid"]);
	} finally {
		t.done();
	}
});
