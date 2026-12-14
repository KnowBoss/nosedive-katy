import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort, retireEffort, retiredCtx, retiredWhy } from "../lib/katy/efforts.ts";
import { HERO_MODE } from "../lib/katy/hero-mode.ts";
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
		assert.deepEqual([r.json.mode, r.json.efforts.map((e: { name: string }) => e.name)], [HERO_MODE, ["billing-api", "billing-dashboards", "onboarding"]]);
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

test("efforts --match \"dive martixc\": a typo of a name's word is a weak match, marked fuzzy", async () => {
	const t = team(1);
	try {
		const a = t.machines[0]!;
		await createEffort(a, "device-matrix");
		await createEffort(a, "billing-api");
		const r = await runImpl(impl, a.main, { match: "dive martixc" });
		assert.equal(r.json.ok, true);
		assert.deepEqual(r.json.matches.map((m: { name: string; words: string[]; weak: boolean; fuzzy: string[] }) => [m.name, m.words, m.weak, m.fuzzy]), [["device-matrix", ["matrix"], true, ["martixc→matrix"]]]);
	} finally {
		t.done();
	}
});

test("efforts --match leaves retired roots out and lists them apart: merged with the root gone from the trunk, or the branch gone from origin with only a stale local branch", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		// billing-legacy: merged into the trunk, then retired there (its root and roots line gone from main), branch still up.
		const legacy = await createEffort(o, "billing-legacy");
		sh(o.main, "push", "-q", t.remote, `${legacy.commit}:refs/heads/main`);
		const r = await retireEffort(o, "billing-legacy", { merged: true, pr: "7" });
		sh(o.main, "push", "-q", t.remote, `${r.commit}:refs/heads/main`);
		// billing-done: merged and retired the same way, its branch then deleted on origin; its local branch, which the
		// trunk holds whole, is all that is left.
		const done = await createEffort(o, "billing-done");
		sh(o.main, "push", "-q", t.remote, `${done.commit}:refs/heads/main`);
		const r2 = await retireEffort(o, "billing-done", { merged: true, pr: "8" });
		sh(o.main, "push", "-q", t.remote, `${r2.commit}:refs/heads/main`);
		sh(o.main, "push", "-q", "origin", "--delete", "nosedive/effort/billing-done");
		await createEffort(o, "billing-live");
		sh(o.main, "fetch", "-q", "--prune", "origin");
		const res = await runImpl(impl, o.main, { match: "billing" });
		assert.equal(res.json.ok, true);
		assert.deepEqual(res.json.efforts.map((e: { name: string }) => e.name), ["billing-done", "billing-legacy", "billing-live"], "katy:efforts still lists every root it reads");
		assert.deepEqual(res.json.matches.map((m: { name: string }) => m.name), ["billing-live"]);
		assert.deepEqual(res.json.retired, [{ name: "billing-done", why: "branch-gone" }, { name: "billing-legacy", why: "merged" }]);
		// A branch whose tip on origin no longer holds the root, with no live local branch; the trunk's own effort and the
		// current one are never retired.
		const ctx = await retiredCtx(o.main, "main");
		assert.equal(await retiredWhy(o.main, { name: "billing-live", branch: "nosedive/effort/billing-live", path: "efforts/billing-live/gone.md", local: null }, ctx, null), "root-gone");
		assert.equal(await retiredWhy(o.main, { name: "billing-done", branch: "nosedive/effort/billing-done", path: "x", local: null }, ctx, "billing-done"), null, "the current effort");
		assert.equal(await retiredWhy(o.main, { name: "trunk-work", branch: "main", path: "x", local: null }, ctx, null), null, "an effort on the trunk");
	} finally {
		t.done();
	}
});

test("efforts --match keeps live efforts whose work is only local: a root not pushed to its branch yet, or a branch gone from origin with unmerged local work", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		// billing-pilot: on a branch origin already has, so effort --new commits the root locally and pushes nothing: the
		// branch's tip on origin lacks the root.
		sh(o.main, "push", "-q", "origin", "main:refs/heads/nosedive/pilot/test-pilot");
		sh(o.main, "fetch", "-q", "origin");
		await createEffort(o, "billing-pilot", { branch: "nosedive/pilot/test-pilot" });
		// billing-old: its branch deleted on origin, its local branch (named for the effort, not the branch) still ahead of the trunk.
		await createEffort(o, "billing-old");
		sh(o.main, "push", "-q", "origin", "--delete", "nosedive/effort/billing-old");
		sh(o.main, "fetch", "-q", "--prune", "origin");
		const res = await runImpl(impl, o.main, { match: "billing" });
		assert.equal(res.json.ok, true);
		assert.deepEqual(res.json.matches.map((m: { name: string }) => m.name), ["billing-old", "billing-pilot"]);
		assert.deepEqual(res.json.retired, []);
		// The same roots with no local branch to go by read as retired: the local branch is what keeps them live.
		const ctx = await retiredCtx(o.main, "main");
		const pilot = res.json.efforts.find((e: { name: string }) => e.name === "billing-pilot");
		assert.equal(await retiredWhy(o.main, { ...pilot, local: null }, ctx, null), "root-gone");
		assert.equal(await retiredWhy(o.main, { name: "billing-old", branch: "nosedive/effort/billing-old", path: "x", local: null }, ctx, null), "branch-gone");
		// Validation reads words as matching does: 2-letter words only as an effort name's segment.
		const short = await runImpl(impl, o.main, { match: "do it" });
		assert.deepEqual([short.json.ok, short.json.code], [false, "invalid"]);
	} finally {
		t.done();
	}
});

test("the playbook: an existing effort comes before a new one; a weak match is a mention; another pilot's effort means coordinate", async () => {
	const { playbookFor } = await import("../lib/katy/playbook.ts");
	const text = playbookFor(null).replace(/\s+/g, " ");
	assert.match(text, /An effort that exists comes before a new one\.\*\* .*katy:efforts --match/);
	assert.match(text, /A `weak` match \(one word of its gist, or typos alone\) is a mention in your proposal, never the recommendation; for each of its `fuzzy` pairs \(`martixc→matrix`\), ask "did you mean matrix\?"/);
	assert.match(text, /name it and its pilot, and ask whether to start a new one anyway or coordinate with them/);
});
