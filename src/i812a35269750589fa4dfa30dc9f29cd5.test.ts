import assert from "node:assert/strict";
import { test } from "node:test";
import { createEffort } from "../lib/katy/efforts.ts";
import { runImpl } from "../lib/katy/test-hero.ts";
import { commit, team } from "../lib/katy/test-team.ts";
import { i812a35269750589fa4dfa30dc9f29cd5 as impl } from "./i812a35269750589fa4dfa30dc9f29cd5.ts";

test("effort --assign <dash> [--dry-run] [--as-lead]", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		commit(o.main, "dash", { "kb/dash.md": "---\nkind: memo\nid: d\nname: dash\nmeta:\n  efforts:\n    alpha: other-pilot\n---\n" });
		const dry = await runImpl(impl, o.main, { assign: "kb/dash.md", dryRun: true });
		assert.deepEqual(dry.json.assigned.map((a: { effort: string; to: string; commit: null }) => [a.effort, a.to, a.commit]), [["alpha", "other-pilot", null]]);
		const r = await runImpl(impl, o.main, { assign: "kb/dash.md" });
		assert.match(r.json.assigned[0].command, /push origin [0-9a-f]{40}:refs\/heads\/nosedive\/effort\/alpha$/);
	} finally {
		t.done();
	}
});
