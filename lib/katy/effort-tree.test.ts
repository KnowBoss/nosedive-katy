import assert from "node:assert/strict";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { coreNext, parseTreeDoc, readEffortTree, readMarker, treeMarker, treeSummary, withTree, type EffortTree } from "./effort-tree.ts";
import { createEffort, parseEffort } from "./efforts.ts";
import { freshBrain } from "./live-state.ts";
import { findHero } from "./hero.ts";
import { HERO_MODE } from "./hero-mode.ts";
import { planSwitch, prepareSwitch } from "./switchover.ts";
import { commit, sh, team } from "./test-team.ts";

// Issue #113: on a switch to an effort, katy reads its root doc and feat tree into BRAIN.md: a fresh brain opens with a
// summary, a kept one with what changed since it was parked; the hero mode adds nothing. Every remote is a temp bare repo,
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
const fakeNext = async () => ({ out: `team  kb/x.md\n  goal widget-speed  kb/${GOAL}.md\n  goal elsewhere  kb/y.md\n`, behind: false });

test("a switch to a fresh effort opens BRAIN.md with its summary; back to the hero adds nothing; back again adds what changed since", async () => {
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

		// The hero mode: a fresh brain, linking alpha's, nothing read into it.
		const toHero = await prepareSwitch(hero, await planSwitch(o, HERO_MODE), { next: async () => assert.fail("the hero mode runs no next") });
		assert.equal(toHero.state, "ready", toHero.text);
		assert.match(brain(o.main), /^\d{4}-\d\d-\d\d: katy started this brain for the hero\.\n\nReplaced effort alpha's brain, parked at [^\n]*\n$/);
		assert.doesNotMatch(brain(o.main), /katy:tree|what katy read/);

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
		// The since section replaced the summary; the rest of the brain is all still there, with one snapshot: the new one.
		assert.doesNotMatch(kept, /what katy read on the switch/);
		assert.match(kept, /\n<!-- katy:tree [^\n]*-->\n\n\d{4}-\d\d-\d\d: katy started this brain for effort alpha\.\nkaty's own note\n$/);
		assert.equal(kept.match(/<!-- katy:tree /g)!.length, 1);
		assert.equal(readMarker(kept)!.dives.get(DIVE), "landed");

		// Back again with nothing changed: no new section, the brain as it was.
		await prepareSwitch(hero, await planSwitch(o, HERO_MODE), { next: fakeNext });
		const same = await prepareSwitch(hero, await planSwitch(o, "alpha"), { next: fakeNext });
		assert.match(same.text, /its tree hasn't changed since you were last here/);
		assert.equal(brain(o.main), kept);
	} finally {
		t.done();
	}
});

test("a kept brain with no snapshot opens with the summary; an unchanged tree keeps it as it is; a change replaces it", () => {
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
	assert.equal(first.how, "summary");
	assert.match(first.text, /^## beta: what katy read on the switch \(2026-12-11\)\n/);
	assert.match(first.text, /branch `nosedive\/effort\/beta`, PR #7: Beta/);
	assert.match(first.text, /- Waits on you: no open question in the tree\n- nosedive next: didn't answer\n/);
	assert.match(first.text, /an old brain\n$/);
	const again = withTree(first.text, { ...tree, at: "2026-12-12T10:00:00.000Z" });
	assert.deepEqual(again, { text: first.text, how: "unchanged" });
	const moved = withTree(first.text, { ...tree, at: "2026-12-12T10:00:00.000Z", root: { ...tree.root, stage: "implement" } });
	assert.equal(moved.how, "since");
	assert.match(moved.text, /^## Since you were last here \(2026-12-11 to 2026-12-12\)\n\n- Stage: design to implement\n<!-- katy:tree 2026-12-12T10:00:00\.000Z stage:implement f:/);
	assert.equal(moved.text.replace(/^[\s\S]*?-->\n\n/, ""), "an old brain\n", "the summary it replaced is gone, the rest kept");
	assert.equal(readMarker(moved.text)!.dives.get(DIVE), "on deck");
});

const EMPTY: EffortTree = {
	at: "2026-12-11T10:00:00.000Z",
	root: { id: "01a26000-0000-7000-8000-000000000002", name: "gamma", path: "efforts/gamma/x.md", gist: "Gamma", stage: "design", branch: "nosedive/effort/gamma", heroPr: null },
	feats: [],
	dives: [],
	questions: [],
	next: [],
	names: new Map(),
};

test("an empty tree's snapshot reads back: switching in and out keeps one section", () => {
	assert.equal(treeMarker(EMPTY), "<!-- katy:tree 2026-12-11T10:00:00.000Z stage:design -->");
	assert.deepEqual(readMarker(treeMarker(EMPTY)), { at: EMPTY.at, stage: "design", feats: new Set(), dives: new Map() });
	let text = `${freshBrain("gamma", null, new Date(EMPTY.at), EMPTY)}a note\n`;
	for (const day of ["12", "13", "14"]) {
		const out = withTree(text, { ...EMPTY, at: `2026-12-${day}T10:00:00.000Z` });
		assert.equal(out.how, "unchanged");
		text = out.text;
	}
	assert.equal(text.match(/what katy read on the switch/g)!.length, 1);
	assert.equal(text.match(/<!-- katy:tree /g)!.length, 1);
	// A stage change replaces that section with a since, still one.
	const moved = withTree(text, { ...EMPTY, at: "2026-12-15T10:00:00.000Z", root: { ...EMPTY.root, stage: "build" } });
	assert.equal(moved.how, "since");
	assert.doesNotMatch(moved.text, /what katy read on the switch/);
	assert.match(moved.text, /<!-- katy:tree 2026-12-15T10:00:00\.000Z stage:build -->\n\n2026-12-11: katy started this brain for effort gamma\.\na note\n$/);
	const later = withTree(moved.text, { ...EMPTY, at: "2026-12-16T10:00:00.000Z", root: { ...EMPTY.root, stage: "done" } });
	assert.equal(later.text.match(/^## /gm)!.length, 1);
	assert.match(later.text, /- Stage: build to done\n/);
});

test("a snapshot is read only at a line's start: a gist quoting one is no snapshot, and is kept", () => {
	const fake = "<!-- katy:tree 2020-01-01T00:00:00.000Z stage:fake f:01a26000-0000-7000-8000-0000000000ff -->";
	const tree = { ...EMPTY, root: { ...EMPTY.root, gist: `see ${fake}` } };
	const fresh = freshBrain("gamma", null, new Date(EMPTY.at), tree);
	assert.deepEqual(readMarker(fresh), { at: EMPTY.at, stage: "design", feats: new Set(), dives: new Map() });
	assert.equal(readMarker(`a note quoting ${fake}\n`), null);
	// The first line-start snapshot wins; a stray one further down is stripped with the section.
	const stacked = `${fresh}${treeMarker({ ...EMPTY, at: "2019-01-01T00:00:00.000Z", root: { ...EMPTY.root, stage: "old" } })}\n`;
	assert.equal(readMarker(stacked)!.stage, "design");
	const moved = withTree(stacked, { ...tree, at: "2026-12-12T10:00:00.000Z", root: { ...tree.root, stage: "build" } });
	assert.equal(moved.text.match(/^<!-- katy:tree /gm)!.length, 1);
	assert.match(moved.text, /- Stage: design to build\n/);
});

test("next names only this tree's docs, behind trunk noted; nothing of it says so", () => {
	const at = (next: string[] | null, nextBehind?: boolean) => treeSummary({ ...EMPTY, next, ...(nextBehind ? { nextBehind } : {}) });
	assert.match(at([]), new RegExp(`- nosedive next \\(\`--at ${EMPTY.root.id}\`\\): no next steps name this effort's docs\n`));
	assert.match(at([`goal x  kb/${GOAL}.md`], true), new RegExp(`- nosedive next \\(\`--at ${EMPTY.root.id}\`, behind trunk\\):\n  \`\`\`\n  goal x  kb/${GOAL}\\.md\n`));
	assert.match(at(null), /- nosedive next: didn't answer\n/);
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
	assert.deepEqual(await next("root-id"), { out: "line\n", behind: false });
	assert.deepEqual(calls, [["npx", ["-y", "nosedive@dev", "--at", "root-id", "next"], "/hero", "/hero"]]);
	const failing = coreNext("/hero", async () => ({ code: 1, stdout: "", stderr: "no" }));
	assert.equal(await failing("root-id"), null);
	const timedOut = coreNext("/hero", async () => ({ code: "ETIMEDOUT", stdout: "half a li", stderr: "" }));
	assert.equal(await timedOut("root-id"), null);
	// Core exits 1 when the hero is behind its trunk, but still prints the list on stdout.
	const behind = coreNext("/hero", async () => ({ code: 1, stdout: "  goal g  kb/x.md\n", stderr: "warning: the hero lacks 1 commits origin's trunk has: rebase onto origin/main before trusting this list\nnosedive: the hero is behind origin/main\n" }));
	assert.deepEqual(await behind("root-id"), { out: "  goal g  kb/x.md\n", behind: true });
});

const PARENT = "01a26000-0000-7000-8000-000000000010";
const KID = "01a26000-0000-7000-8000-000000000011";
const PACKED = "01a26000-0000-7000-8000-0000000000d3";
const ANSWERED = "01a26000-0000-7000-8000-0000000000e2";

test("the tree follows child.feat, reads a null diver as none (the packer owns it), leaves answered questions out, and quotes only next's lines naming it", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
		const rootId = made.path.match(/([0-9a-f-]{36})\.md$/)![1]!;
		seed(o.main, made.path, rootId, "packed", {
			[`kb/${PARENT}.md`]: doc("goal", PARENT, "widget-parent", "Has a child", links([GOAL, "parent.feat"], [KID, "child.feat"], [PACKED, "packed.dive"])),
			[`kb/${KID}.md`]: doc("goal", KID, "widget-kid", "Linked only from its parent", ""),
			[`kb/${PACKED}.md`]: doc("dive", PACKED, "d3.widget-parent", "Put down", `meta:\n  feat: ${PARENT}\n  diver: null\n  packer: bo@example.com#0123456789ab\n  outcome: ~\n`),
			[`kb/${ANSWERED}.md`]: doc("question", ANSWERED, "answered.widget-speed", "Already decided", `meta:\n  category: work\n  chosen: yes\n${links([GOAL, "about.feat"])}`),
		});
		sh(o.main, "switch", "-q", "alpha");
		const effort = parseEffort(readFileSync(join(o.main, made.path), "utf8"), made.path)!;
		const tree = await readEffortTree(o.main, effort, { next: async () => ({ out: "team  kb/x.md\n  goal elsewhere  kb/y.md\n", behind: true }) });
		sh(o.main, "switch", "-q", "main");
		assert.deepEqual(tree.feats.find((f) => f.id === KID), { id: KID, name: "widget-kid", kind: "goal", path: `kb/${KID}.md`, parent: PARENT, owner: null });
		const packed = tree.dives.find((d) => d.id === PACKED)!;
		assert.deepEqual([packed.state, packed.owner], ["packed", "bo@example.com"]);
		assert.deepEqual(tree.questions.map((q) => q.id), [QUESTION]);
		assert.deepEqual([tree.next, tree.nextBehind], [[], true], "no fallback to next's first lines");
		const summary = treeSummary(tree);
		assert.match(summary, /d3\.widget-parent[^\n]* packed, widget-parent, bo@example\.com\n/);
		assert.doesNotMatch(summary, /null|answered\.widget-speed|elsewhere/);
		assert.match(summary, /, behind trunk\): no next steps name this effort's docs\n/);
	} finally {
		t.done();
	}
});

test("the doc parser reads YAML's null and ~ as no value", () => {
	const d = parseTreeDoc(doc("dive", DIVE, "d", "g", "meta:\n  diver: null\n  packer: ~\n  outcome: ''\n  feat: x\n"), "x.md")!;
	assert.deepEqual(d.meta, { feat: "x" });
});

test("the tree reads the docs in the effort root's own folder, where --at mints them, as well as kb/", async () => {
	const { mkdtempSync, mkdirSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const main = mkdtempSync(join(tmpdir(), "katy-tree-"));
	const ROOT = "01a26000-0000-7000-8000-000000000003";
	mkdirSync(join(main, "kb"));
	mkdirSync(join(main, "efforts", "delta"), { recursive: true });
	writeFileSync(join(main, "efforts", "delta", `${ROOT}.md`), doc("katy:effort", ROOT, "delta", "Delta", `meta:\n  pilot: test-pilot\n  branch: nosedive/effort/delta\n  stage: build\nlinks:\n  - ${GOAL}.md:\n      rel: goals.feat\n`));
	writeFileSync(join(main, "efforts", "delta", `${GOAL}.md`), doc("goal", GOAL, "widget-speed", "Widgets load fast"));
	writeFileSync(join(main, "kb", `${CHILD}.md`), doc("goal", CHILD, "widget-cache", "Cache widget data", links([GOAL, "parent.feat"])));
	const effort = { name: "delta", id: ROOT, path: `efforts/delta/${ROOT}.md`, kind: "katy:effort", pilot: "test-pilot", branch: "nosedive/effort/delta", heroPr: null, stage: "build", findWork: [], goals: [`${GOAL}.md`] } as unknown as Parameters<typeof readEffortTree>[1];
	const tree = await readEffortTree(main, effort, { next: async () => null });
	assert.deepEqual(tree.feats.map((f) => [f.name, f.path]), [["widget-speed", `efforts/delta/${GOAL}.md`], ["widget-cache", `kb/${CHILD}.md`]]);
});

test("a fresh brain that replaced one opens with the effort's summary, then links the replaced brain and carries its waiting list", () => {
	const replaced = { ref: { key: HERO_MODE, name: HERO_MODE }, text: "## Waiting on the pilot\n\n- pick a cache TTL\n" };
	const fresh = freshBrain({ key: EMPTY.root.id, name: "gamma" }, replaced, new Date(EMPTY.at), EMPTY);
	assert.equal(readMarker(fresh)!.stage, "design");
	assert.match(fresh, /-->\n\n2026-12-11: katy started this brain for effort gamma\.\n\nReplaced the hero's brain, parked at `katy\/efforts\/hero\/BRAIN\.md`/);
	assert.match(fresh, /Carried from the hero's brain[^\n]*\n\n- pick a cache TTL\n$/);
});

test("a dive a feat links under several state rels keeps the strongest, whatever the links' order", async () => {
	const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const main = mkdtempSync(join(tmpdir(), "katy-tree-"));
	try {
		const ROOT = "01a26000-0000-7000-8000-000000000005";
		const [A, B, C] = ["da", "db", "dc"].map((n) => `01a26000-0000-7000-8000-0000000000${n}`);
		mkdirSync(join(main, "kb"));
		const put = (id: string, text: string) => writeFileSync(join(main, "kb", `${id}.md`), text);
		put(ROOT, doc("katy:effort", ROOT, "zeta", "Zeta", `meta:\n  pilot: test-pilot\n  branch: nosedive/effort/zeta\n  stage: build\n${links([GOAL, "goals.feat"])}`));
		put(GOAL, doc("goal", GOAL, "widget-speed", "Widgets load fast", links([A!, "landed.dive"], [A!, "jumped.dive"], [B!, "planned.dive"], [B!, "packed.dive"], [B!, "jumped.dive"], [C!, "packed.dive"], [C!, "bailed.dive"])));
		for (const [id, n] of [[A!, "da"], [B!, "db"], [C!, "dc"]]) put(id, doc("dive", id, `${n}.widget-speed`, n));
		const effort = { name: "zeta", id: ROOT, path: `kb/${ROOT}.md`, kind: "katy:effort", pilot: "test-pilot", branch: "nosedive/effort/zeta", heroPr: null, stage: "build", findWork: [], goals: [`${GOAL}.md`] } as unknown as Parameters<typeof readEffortTree>[1];
		const tree = await readEffortTree(main, effort, { next: async () => null });
		assert.deepEqual(Object.fromEntries(tree.dives.map((d) => [d.name, d.state])), { "da.widget-speed": "landed", "db.widget-speed": "packed", "dc.widget-speed": "bailed" });
	} finally {
		rmSync(main, { recursive: true, force: true });
	}
});

test("a dive nosedive-work links by dives.feat, or that names its feat only in meta.feat, reads its state from its own meta", async () => {
	const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const main = mkdtempSync(join(tmpdir(), "katy-tree-"));
	try {
		const ROOT = "01a26000-0000-7000-8000-000000000004";
		const [JUMPED, PACKED_D, LANDED, BAILED, BARE, META_PACKED] = ["d4", "d5", "d6", "d7", "d8", "d9"].map((n) => `01a26000-0000-7000-8000-0000000000${n}`);
		mkdirSync(join(main, "kb"));
		const put = (id: string, text: string) => writeFileSync(join(main, "kb", `${id}.md`), text);
		put(ROOT, doc("katy:effort", ROOT, "epsilon", "Epsilon", `meta:\n  pilot: test-pilot\n  branch: nosedive/effort/epsilon\n  stage: build\n${links([GOAL, "goals.feat"])}`));
		put(GOAL, doc("goal", GOAL, "widget-speed", "Widgets load fast", links([JUMPED!, "dives.feat"], [PACKED_D!, "dives.feat"], [LANDED!, "dives.feat"], [BAILED!, "dives.feat"], [BARE!, "dives.feat"])));
		put(JUMPED!, doc("dive", JUMPED!, "d4.widget-speed", "Jumped", "meta:\n  diver: ada@example.com#0123456789ab\n  packer: null\n"));
		put(PACKED_D!, doc("dive", PACKED_D!, "d5.widget-speed", "Packed", "meta:\n  diver: null\n  packer: bo@example.com#0123456789ab\n"));
		put(LANDED!, doc("dive", LANDED!, "d6.widget-speed", "Landed", "meta:\n  diver: null\n  packer: bo@example.com\n  outcome: landed\n"));
		put(BAILED!, doc("dive", BAILED!, "d7.widget-speed", "Bailed", "meta:\n  outcome: bailed\n"));
		put(BARE!, doc("dive", BARE!, "d8.widget-speed", "Not jumped yet", ""));
		put(META_PACKED!, doc("dive", META_PACKED!, "d9.widget-speed", "Packed, named by its meta.feat", `meta:\n  feat: ${GOAL}\n  diver: null\n  packer: cy@example.com\n`));
		const effort = { name: "epsilon", id: ROOT, path: `kb/${ROOT}.md`, kind: "katy:effort", pilot: "test-pilot", branch: "nosedive/effort/epsilon", heroPr: null, stage: "build", findWork: [], goals: [`${GOAL}.md`] } as unknown as Parameters<typeof readEffortTree>[1];
		const tree = await readEffortTree(main, effort, { next: async () => null });
		assert.deepEqual(Object.fromEntries(tree.dives.map((d) => [d.name, [d.state, d.owner]])), {
			"d4.widget-speed": ["on deck", "ada@example.com"],
			"d5.widget-speed": ["packed", "bo@example.com"],
			"d6.widget-speed": ["landed", "bo@example.com"],
			"d7.widget-speed": ["bailed", null],
			"d8.widget-speed": ["open", null],
			"d9.widget-speed": ["packed", "cy@example.com"],
		});
		const summary = treeSummary(tree);
		assert.match(summary, /d5\.widget-speed[^\n]* packed, widget-speed, bo@example\.com\n/);
		assert.match(summary, /d4\.widget-speed[^\n]* on deck, widget-speed, ada@example\.com\n/);
		assert.doesNotMatch(summary, /d6\.widget-speed|d7\.widget-speed/);
	} finally {
		rmSync(main, { recursive: true, force: true });
	}
});
