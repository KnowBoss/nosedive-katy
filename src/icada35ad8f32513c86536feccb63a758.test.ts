import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort, retireEffort, retiredWhy } from "../lib/katy/efforts.ts";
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
		const filler = await runImpl(impl, b.main, { match: "fix a new effort for the" });
		assert.deepEqual([filler.json.ok, filler.json.code], [false, "invalid"]);
		// A bare --match (core passes true) is refused, never searched for as "true".
		const bare = await runImpl(impl, b.main, { match: true });
		assert.deepEqual([bare.json.ok, bare.json.code], [false, "invalid"]);
	} finally {
		t.done();
	}
});

test("efforts --match leaves retired roots out and lists them apart: merged with the root gone from the trunk, or the branch gone from origin", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		// billing-legacy: merged into the trunk, then retired there (its root and roots line gone from main), branch still up.
		const legacy = await createEffort(o, "billing-legacy");
		sh(o.main, "push", "-q", t.remote, `${legacy.commit}:refs/heads/main`);
		const r = await retireEffort(o, "billing-legacy", { merged: true, pr: "7" });
		sh(o.main, "push", "-q", t.remote, `${r.commit}:refs/heads/main`);
		// billing-old: its branch deleted on origin; only a stale local branch still holds its root.
		await createEffort(o, "billing-old");
		sh(o.main, "push", "-q", "origin", "--delete", "nosedive/effort/billing-old");
		await createEffort(o, "billing-live");
		sh(o.main, "fetch", "-q", "--prune", "origin");
		const res = await runImpl(impl, o.main, { match: "billing" });
		assert.equal(res.json.ok, true);
		assert.deepEqual(res.json.efforts.map((e: { name: string }) => e.name), ["billing-legacy", "billing-live", "billing-old"], "katy:efforts still lists every root it reads");
		assert.deepEqual(res.json.matches.map((m: { name: string }) => m.name), ["billing-live"]);
		assert.deepEqual(res.json.retired, [{ name: "billing-legacy", why: "merged" }, { name: "billing-old", why: "branch-gone" }]);
		// A branch whose tip no longer holds the root; the trunk's own effort and the current one are never retired.
		const live = { name: "billing-live", branch: "nosedive/effort/billing-live" };
		assert.equal(await retiredWhy(o.main, { ...live, path: "efforts/billing-live/gone.md" }, "main", null), "root-gone");
		assert.equal(await retiredWhy(o.main, { name: "billing-old", branch: "nosedive/effort/billing-old", path: "x" }, "main", "billing-old"), null, "the current effort");
		assert.equal(await retiredWhy(o.main, { name: "trunk-work", branch: "main", path: "x" }, "main", null), null, "an effort on the trunk");
	} finally {
		t.done();
	}
});

test("the playbook: an existing effort comes before a new one; a weak match is a mention; another pilot's effort means coordinate", async () => {
	const { playbookFor } = await import("../lib/katy/playbook.ts");
	const text = playbookFor(null).replace(/\s+/g, " ");
	assert.match(text, /An effort that exists comes before a new one\.\*\* .*katy:efforts --match/);
	assert.match(text, /A `weak` match \(one word of its gist\) is a mention in your proposal, never the recommendation/);
	assert.match(text, /name it and its pilot, and ask whether to start a new one anyway or coordinate with them/);
});
