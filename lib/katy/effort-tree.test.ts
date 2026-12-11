import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { coreNext, parseTreeDoc, readMarker, withTree, type EffortTree } from "./effort-tree.ts";
import { createEffort } from "./efforts.ts";
import { findHero } from "./hero.ts";
import { planSwitch, prepareSwitch } from "./switchover.ts";
import { commit, sh, team } from "./test-team.ts";

// Issue #113: on a switch to an effort, katy reads its root doc and feat tree into BRAIN.md: a fresh brain opens with a
// summary, a kept one with what changed since it was parked; main mode adds nothing. Every remote is a temp bare repo,
// and nosedive's `next` is a fake.

const GOAL = "01a26000-0000-7000-8000-00000000000a";
const CHILD = "01a26000-0000-7000-8000-00000000000b";
const LATER = "01a26000-0000-7000-8000-00000000000c";
const DIVE = "01a26000-0000-7000-8000-0000000000d1";
const OLD_DIVE = "01a26000-0000-7000-8000-0000000000d2";
const QUESTION = "01a26000-0000-7000-8000-0000000000e1";
const MEMO = "01a26000-0000-7000-8000-0000000000f1";

const doc = (kind: string, id: string, name: string, gist: string, extra = "") => `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: "${gist}"\n${extra}---\n\n# ${name}\n`;
const links = (...l: [string, string][]) => `links:\n${l.map(([id, rel]) => `  - kb/${id}.md:\n      rel: ${rel}\n`).join("")}`;

/** The effort's tree, committed on its local branch (the checkout goes back to where it was). */
function seed(main: string, rootPath: string, rootId: string, goalRel: "packed" | "landed", more: Record<string, string> = {}) {
	sh(main, "switch", "-q", "alpha");
	commit(main, "the tree", {
		[rootPath]: doc("katy:effort", rootId, "alpha", "Make the widgets load in under a second", `meta:\n  pilot: test-pilot\n  branch: nosedive/effort/alpha\n  stage: implement\n${links([GOAL, "goals.feat"])}`),
		[`kb/${GOAL}.md`]: doc("goal", GOAL, "widget-speed", "Widgets load fast", links([DIVE, `${goalRel}.dive`])),
		[`kb/${CHILD}.md`]: doc("goal", CHILD, "widget-cache", "Cache widget data", `meta:\n  owner: ada-stone\n${links([GOAL, "parent.feat"], [OLD_DIVE, "landed.dive"])}`),
		[`kb/${DIVE}.md`]: doc("dive", DIVE, "d1.widget-speed", "Profile the widget load", `meta:\n  feat: ${GOAL}\n  diver: ada@example.com#0123456789ab\n`),
		[`kb/${QUESTION}.md`]: doc("question", QUESTION, "cache-ttl.widget-cache", "How long may a cached widget live?", `meta:\n  category: work\n${links([CHILD, "about.feat"])}`),
		[`kb/${MEMO}.md`]: doc("memo", MEMO, "notes.widget-speed", "Notes, not a feat", links([GOAL, "parent.feat"])),
		...more,
	});
	sh(main, "switch", "-q", "main");
}

const brain = (main: string) => readFileSync(join(main, ".nosedive", "local", "BRAIN.md"), "utf8");
const fakeNext = async () => `team  kb/x.md\n  goal widget-speed  kb/${GOAL}.md\n  goal elsewhere  kb/y.md\n`;

test("a switch to a fresh effort opens BRAIN.md with its summary; back to main adds nothing; back again adds what changed since", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
		const rootId = made.path.match(/([0-9a-f-]{36})\.md$/)![1]!;
		seed(o.main, made.path, rootId, "packed");
		const hero = findHero(o.main);

		const into = await prepareSwitch(hero, await planSwitch(o, "alpha"), { next: fakeNext });
		assert.equal(into.state, "ready", into.text);
		assert.match(into.text, /a fresh one, opening with the effort's summary/);
		const fresh = brain(o.main);
		const lines = fresh.split("\n");
		assert.equal(lines[0], `## alpha: what katy read on the switch (${new Date().toISOString().slice(0, 10)})`);
		// Purpose, stage, the root linked.
		assert.match(fresh, new RegExp(`- Root: \\[alpha\\]\\(\\.\\./\\.\\./${made.path}\\) \`${rootId}\`, stage implement, branch \`nosedive/effort/alpha\`, no PR yet: Make the widgets load in under a second`));
		// Open feats: the goal and its child (owner, parent); never the memo.
		assert.match(fresh, /- Open feats \(2\):/);
		assert.match(fresh, new RegExp(`  - \\[widget-speed\\]\\(\\.\\./\\.\\./kb/${GOAL}\\.md\\) \`${GOAL}\` goal\n`));
		assert.match(fresh, new RegExp(`  - \\[widget-cache\\]\\(\\.\\./\\.\\./kb/${CHILD}\\.md\\) \`${CHILD}\` goal, ada-stone, under widget-speed`));
		assert.doesNotMatch(fresh, /notes\.widget-speed/);
		// Open dives with their owner; the landed one counted.
		assert.match(fresh, /- Open dives \(1; 1 landed, 0 bailed\):\n/);
		assert.match(fresh, new RegExp(`  - \\[d1\\.widget-speed\\]\\(\\.\\./\\.\\./kb/${DIVE}\\.md\\) \`${DIVE}\` packed, widget-speed, ada@example\\.com`));
		// What waits on the pilot, and next's lines for this tree.
		assert.match(fresh, new RegExp(`- Waits on you: 1 question\n  - \\[cache-ttl\\.widget-cache\\]\\(\\.\\./\\.\\./kb/${QUESTION}\\.md\\)`));
		assert.match(fresh, new RegExp(`- nosedive next \\(\`--at ${rootId}\`\\):\n  \`\`\`\n    goal widget-speed  kb/${GOAL}\\.md\n  \`\`\``));
		assert.doesNotMatch(fresh, /elsewhere/);
		assert.match(fresh, /katy started this brain for effort alpha\.\n$/);
		assert.ok(lines.length < 30, `the summary stays short: ${lines.length} lines`);
		const snap = readMarker(fresh)!;
		assert.deepEqual([snap.stage, [...snap.feats].sort(), Object.fromEntries(snap.dives)], ["implement", [GOAL, CHILD].sort(), { [DIVE]: "packed", [OLD_DIVE]: "landed" }]);
		// Never a doc edited: the tree read writes nothing in the checkout.
		assert.equal(sh(o.main, "status", "--porcelain"), "");
		appendFileSync(join(o.main, ".nosedive", "local", "BRAIN.md"), "katy's own note\n");

		// Main mode: a fresh brain, nothing read into it.
		const toMain = await prepareSwitch(hero, await planSwitch(o, "main"), { next: async () => assert.fail("main mode runs no next") });
		assert.equal(toMain.state, "ready", toMain.text);
		assert.match(brain(o.main), /^\d{4}-\d\d-\d\d: katy started this brain for main mode\.\n$/);

		// Meanwhile: the dive landed, a feat was added.
		seed(o.main, made.path, rootId, "landed", { [`kb/${LATER}.md`]: doc("goal", LATER, "widget-prefetch", "Prefetch widgets", links([GOAL, "parent.feat"])) });
		const back = await prepareSwitch(hero, await planSwitch(o, "alpha"), { next: fakeNext });
		assert.equal(back.state, "ready", back.text);
		assert.match(back.text, /this machine's copy, opening with what changed since you were last here/);
		const kept = brain(o.main);
		assert.match(kept, /^## Since you were last here \(\d{4}-\d\d-\d\d to \d{4}-\d\d-\d\d\)\n\n/);
		assert.match(kept, new RegExp(`- Feats added \\(1\\):\n  - \\[widget-prefetch\\]\\(\\.\\./\\.\\./kb/${LATER}\\.md\\) \`${LATER}\``));
		assert.match(kept, new RegExp(`- Dives landed \\(1\\):\n  - \\[d1\\.widget-speed\\]\\(\\.\\./\\.\\./kb/${DIVE}\\.md\\)`));
		assert.doesNotMatch(kept, /Feats dropped|Dives added|Dives dropped/);
		// The brain it left is all still there, under the section, with one snapshot: the new one.
		assert.ok(kept.includes(fresh.replace(/^<!-- katy:tree [^\n]*-->\n/m, "")), "the kept brain follows");
		assert.match(kept, /katy's own note\n$/);
		assert.equal(kept.match(/<!-- katy:tree /g)!.length, 1);
		assert.equal(readMarker(kept)!.dives.get(DIVE), "landed");
	} finally {
		t.done();
	}
});

test("a kept brain with no snapshot opens with the summary; an unchanged tree says so", () => {
	const tree: EffortTree = {
		at: "2026-12-11T10:00:00.000Z",
		root: { id: "01a26000-0000-7000-8000-000000000001", name: "beta", path: "efforts/beta/x.md", gist: "Beta", stage: "design", branch: "nosedive/effort/beta", heroPr: 7 },
		feats: [{ id: GOAL, name: "g", kind: "goal", path: `kb/${GOAL}.md`, parent: null, owner: null }],
		dives: [{ id: DIVE, name: "d", path: null, feat: GOAL, state: "on deck", owner: null }],
		questions: [],
		next: null,
		names: new Map(),
	};
	const first = withTree("an old brain\n", tree);
	assert.match(first, /^## beta: what katy read on the switch \(2026-12-11\)\n/);
	assert.match(first, /branch `nosedive\/effort\/beta`, PR #7: Beta/);
	assert.match(first, /- Waits on you: no open question in the tree\n- nosedive next: didn't answer\n/);
	assert.match(first, /an old brain\n$/);
	const again = withTree(first, { ...tree, at: "2026-12-12T10:00:00.000Z" });
	assert.match(again, /^## Since you were last here \(2026-12-11 to 2026-12-12\)\n\n- No feat or dive added, landed or dropped\.\n<!-- katy:tree 2026-12-12T10:00:00\.000Z stage:design /);
	assert.equal(readMarker(again)!.dives.get(DIVE), "on deck");
});

test("the tree's doc parser reads links by id and meta; next runs core at the effort's root in the hero", async () => {
	const d = parseTreeDoc(doc("nosedive-legacy:dive", DIVE, "d", "g", `meta:\n  feat: ${GOAL}\n${links([GOAL, "parent.feat"], [CHILD, "landed.dive"])}`), `kb/${DIVE}.md`)!;
	assert.deepEqual([d.kind, d.meta.feat, d.links], ["nosedive-legacy:dive", GOAL, [{ id: GOAL, rel: "parent.feat" }, { id: CHILD, rel: "landed.dive" }]]);
	assert.equal(parseTreeDoc("no front matter", "x.md"), null);
	const calls: unknown[] = [];
	const next = coreNext("/hero", async (cmd, args, options) => {
		calls.push([cmd, args, options?.cwd, options?.env?.NOSEDIVE_HERO]);
		return { code: 0, stdout: "line\n", stderr: "" };
	});
	assert.equal(await next("root-id"), "line\n");
	assert.deepEqual(calls, [["npx", ["-y", "nosedive@dev", "--at", "root-id", "next"], "/hero", "/hero"]]);
	const failing = coreNext("/hero", async () => ({ code: 1, stdout: "", stderr: "no" }));
	assert.equal(await failing("root-id"), null);
});
