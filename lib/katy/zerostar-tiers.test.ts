import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, switchEffort } from "./efforts.ts";
import { findHero } from "./hero.ts";
import { reminder } from "./hooks.ts";
import { makeHero, tempDir } from "./test-hero.ts";
import { team } from "./test-team.ts";
import { gatherZerostars, isZerostar, linksOf, migrateZerostarLinks, refreshZerostars, scopeInstead, scopesOf, VENDORED_DIR, zerostarsText } from "./zerostar-tiers.ts";

// Zerostars first (goal zerostars-first): zerostar.io's (vendored), then a feat's (1), its repos' (2), the focused
// effort's (3) and the hero's (4); scoped, never linked; one at its lowest tier; resolved root, hero kb, vendored.

const HERO_ROOT = "kb/01a25325-0000-7000-8000-000000000001.md";
const IO_A = "00000000-0000-7000-8000-0000000000a1";
const IO_B = "00000000-0000-7000-8000-0000000000a2";
const Z_FEAT = "00000000-0000-7100-8000-000000000001";
const Z_REPO = "00000000-0000-7200-8000-000000000002";
const Z_EFFORT = "00000000-0000-7300-8000-000000000003";
const Z_HERO = "00000000-0000-7400-8000-000000000004";
const Z_HERO_2 = "00000000-0000-7401-8000-000000000005";
const FEAT = "01a25325-0000-7000-8000-0000000000fe";
const REPO = "01a25325-0000-7000-8000-00000000000e";
const EFFORT = { id: "01a25325-0000-7000-8000-0000000000ef", name: "alpha", path: "efforts/alpha/01a25325-0000-7000-8000-0000000000ef.md", branch: "nosedive/effort/alpha" };

const scopes = (ids: string[]) => (ids.length ? `scopes:\n${ids.map((id) => `  - ${id}: {}\n`).join("")}` : "");
const doc = (id: string, name: string, gist: string, body = `# ${name}\n\nThe text of ${name}.\n`, extra = "") => `---\nkind: memo\nid: ${id}\nname: ${name}\ngist: "${gist}"\n${extra}---\n\n${body}`;
const write = (dir: string, rel: string, text: string) => {
	mkdirSync(join(dir, rel, ".."), { recursive: true });
	writeFileSync(join(dir, rel), text);
};

/** A hero with zerostar.io's vendored, a hero root scoping two, an effort root scoping one, a feat scoping one and a repo. */
function zerostarHero(opts: { vendored?: boolean } = {}) {
	const dir = makeHero();
	if (opts.vendored !== false) {
		write(dir, `${VENDORED_DIR}/${IO_B}.md`, doc(IO_B, "second", "zerostar.io's second"));
		write(dir, `${VENDORED_DIR}/${IO_A}.md`, doc(IO_A, "first", "zerostar.io's first"));
		write(dir, `${VENDORED_DIR}/index.json`, JSON.stringify({ source: "https://zerostar.io", refreshed: "2026-12-19T00:00:00.000Z", ids: [IO_B, IO_A] }));
	}
	write(dir, HERO_ROOT, `---\nkind: hero\nid: 01a25325-0000-7000-8000-000000000001\nname: testhero\ngist: "A hero for katy's tests"\n${scopes([Z_HERO_2, Z_HERO])}---\n\n# testhero\n`);
	write(dir, `kb/${Z_HERO}.md`, doc(Z_HERO, "hero-one", "the hero's first principle"));
	write(dir, `kb/${Z_HERO_2}.md`, doc(Z_HERO_2, Z_HERO_2, "the hero's second, named by its heading", "# Second of the hero\n\nIts body.\n"));
	write(dir, EFFORT.path, `---\nkind: katy:effort\nid: ${EFFORT.id}\nname: alpha\ngist: "alpha"\n${scopes([Z_EFFORT])}meta:\n  branch: ${EFFORT.branch}\n---\n\n# Alpha\n`);
	write(dir, `efforts/alpha/${Z_EFFORT}.md`, doc(Z_EFFORT, "effort-mission", "the effort's mission", "# Mission\n\nThe effort's whole mission text.\n"));
	write(dir, `.nosedive/repos/${REPO}.md`, `---\nkind: repo\nid: ${REPO}\nname: stox\ngist: "a repo"\n${scopes([Z_REPO])}---\n\n# stox\n`);
	write(dir, `kb/${Z_REPO}.md`, doc(Z_REPO, "repo-rule", "the repo's rule", "# Repo rule\n\nThe repo's whole rule.\n"));
	write(dir, `kb/${FEAT}.md`, `---\nkind: memo\nid: ${FEAT}\nname: the-feat\ngist: "a feat"\n${scopes([Z_FEAT, REPO])}---\n\n# The feat\n`);
	write(dir, `kb/${Z_FEAT}.md`, doc(Z_FEAT, "feat-rule", "the feat's own rule", "# Feat rule\n\nThe feat's whole rule.\n"));
	return { dir, hero: findHero(dir, { ...process.env, NOSEDIVE_HERO: "" }) };
}

const order = (text: string, parts: string[]) => {
	const at = parts.map((part) => text.indexOf(part));
	for (const [i, n] of at.entries()) assert.ok(n >= 0, `${parts[i]} is in the block`);
	assert.deepEqual([...at].sort((a, b) => a - b), at, `in order: ${parts.join(" < ")}`);
};

test("a zerostar is any id starting with 00000000, scoped in block or flow form", () => {
	assert.ok(isZerostar(Z_HERO));
	assert.ok(!isZerostar(FEAT));
	assert.deepEqual(scopesOf(`id: x\nscopes:\n  - ${Z_HERO}: {}\n  - ${REPO}:\n      work-branch: work/x\n      prs:\n        - https://example.com/pull/1\nmeta:\n  a: b`), [Z_HERO, REPO]);
	assert.deepEqual(scopesOf(`scopes:\n  ${Z_HERO}: {}\n  ${Z_EFFORT}: {}\n`), [Z_HERO, Z_EFFORT], "the map form");
	assert.deepEqual(scopesOf(`scopes: [{${Z_HERO}: {}}]`), [Z_HERO], "the flow form");
	assert.deepEqual(linksOf(`links:\n  - kb/${Z_HERO}.md:\n      rel: zerostar\n  - kb/${FEAT}.md:\n      rel: child.feat\n`), [{ path: `kb/${Z_HERO}.md`, rel: "zerostar" }, { path: `kb/${FEAT}.md`, rel: "child.feat" }]);
});

test("katy's block, no effort: zerostar.io's in full, then the hero's as name, link and gist", async () => {
	const { hero } = zerostarHero();
	const set = await gatherZerostars(hero, { effort: null });
	assert.deepEqual(set.zerostars.map((z) => [z.id, z.tier, z.source]), [[IO_A, 0, "zerostar.io"], [IO_B, 0, "zerostar.io"], [Z_HERO, 4, "hero"], [Z_HERO_2, 4, "hero"]], "zerostar.io's first, each tier by id");
	const text = zerostarsText(set);
	assert.match(text, /^## Zerostars\n/);
	assert.ok(text.includes("vendored 2026-12-19 from https://zerostar.io"));
	order(text, ["The text of first.", "The text of second.", "### Tier 4: the hero's (testhero)", `- [hero-one](kb/${Z_HERO}.md): the hero's first principle`, `- [Second of the hero](kb/${Z_HERO_2}.md): the hero's second, named by its heading`]);
	assert.ok(!text.includes("The text of hero-one"), "tier 4 is gist only");
	assert.ok(!text.includes("Tier 3"), "no effort, no tier 3");
	assert.ok(!text.includes("Tier 1") && !text.includes("Tier 2"), "katy has no feat");
});

test("with a focused effort, its zerostars sit between zerostar.io's and the hero's, as name, link and gist", async () => {
	const { hero } = zerostarHero();
	const text = zerostarsText(await gatherZerostars(hero, { effort: EFFORT }));
	order(text, ["The text of second.", "### Tier 3: the focused effort's (alpha)", `- [effort-mission](efforts/alpha/${Z_EFFORT}.md): the effort's mission`, "### Tier 4"]);
	assert.ok(!text.includes("whole mission text"), "tier 3 is gist only");
});

test("a subagent's block: zerostar.io's, then tiers 1 to 4, the feat's and its repos' in full", async () => {
	const { dir, hero } = zerostarHero();
	// The repo's own root doc, in the hero's dock of it, scopes one more.
	const home = tempDir("katy-home-");
	const dock = join(home, "docks", hero.id, REPO);
	const Z_DOCK = "00000000-0000-7201-8000-000000000006";
	write(dock, ".nosedive/config.yaml", `id: ${REPO}\nroots:\n  - kb/${REPO}.md\n`);
	write(dock, `kb/${REPO}.md`, `---\nkind: cape\nid: ${REPO}\nname: stox\ngist: "the repo's root"\n${scopes([Z_DOCK])}---\n\n# stox\n`);
	write(dock, `kb/${Z_DOCK}.md`, doc(Z_DOCK, "dock-rule", "the dock root's rule", "# Dock rule\n\nThe dock root's whole rule.\n"));
	const set = await gatherZerostars(hero, { feat: FEAT, effort: EFFORT, env: { ...process.env, NOSEDIVE_USER_DIR: home } });
	assert.deepEqual(set.zerostars.map((z) => [z.id, z.tier]), [[IO_A, 0], [IO_B, 0], [Z_FEAT, 1], [Z_REPO, 2], [Z_DOCK, 2], [Z_EFFORT, 3], [Z_HERO, 4], [Z_HERO_2, 4]]);
	assert.deepEqual(set.repos, [{ id: REPO, name: "stox" }]);
	const text = zerostarsText(set);
	order(text, ["The text of first.", "### Tier 1: the feat's own (the-feat)", "The feat's whole rule.", "### Tier 2: its repos' (stox)", "The repo's whole rule.", "The dock root's whole rule.", "### Tier 3", "### Tier 4"]);
	// The CLI's --feat --print: the same block, opening the brief.
	const printed = await runCommand("zerostars", { feat: FEAT, print: true }, { cwd: dir, env: { ...process.env, NOSEDIVE_HERO: "", NOSEDIVE_USER_DIR: home } });
	assert.match(String(printed.text), /^## Zerostars\n/);
	assert.equal(printed.markdown, printed.text);
	assert.deepEqual(printed.feat, { id: FEAT, name: "the-feat" });
});

test("a feat with no repos has no tier 2; an unknown feat is refused no-feat", async () => {
	const { dir, hero } = zerostarHero();
	write(dir, `kb/${FEAT}.md`, `---\nkind: memo\nid: ${FEAT}\nname: the-feat\ngist: "a feat"\n${scopes([Z_FEAT])}---\n\n# The feat\n`);
	const set = await gatherZerostars(hero, { feat: FEAT, effort: null });
	assert.deepEqual(set.zerostars.map((z) => z.tier), [0, 0, 1, 4, 4]);
	assert.ok(!zerostarsText(set).includes("Tier 2"));
	await assert.rejects(runCommand("zerostars", { feat: "01a25325-0000-7000-8000-00000000dead" }, { cwd: dir, env: { ...process.env, NOSEDIVE_HERO: "" } }), (e: { code?: string }) => e.code === "no-feat");
});

test("one scoped in several places shows once, at its lowest tier; zerostar.io's win over any scope", async () => {
	const { dir, hero } = zerostarHero();
	// The feat scopes the hero's zerostar and one of zerostar.io's; the effort scopes the feat's.
	write(dir, `kb/${FEAT}.md`, `---\nkind: memo\nid: ${FEAT}\nname: the-feat\ngist: "a feat"\n${scopes([Z_FEAT, Z_HERO, IO_A])}---\n\n# The feat\n`);
	write(dir, EFFORT.path, `---\nkind: katy:effort\nid: ${EFFORT.id}\nname: alpha\ngist: "alpha"\n${scopes([Z_EFFORT, Z_FEAT])}---\n\n# Alpha\n`);
	const set = await gatherZerostars(hero, { feat: FEAT, effort: EFFORT });
	const tiers = Object.fromEntries(set.zerostars.map((z) => [z.id, z.tier]));
	assert.equal(set.zerostars.length, new Set(set.zerostars.map((z) => z.id)).size, "each once");
	assert.deepEqual([tiers[IO_A], tiers[Z_FEAT], tiers[Z_HERO], tiers[Z_EFFORT], tiers[Z_HERO_2]], [0, 1, 1, 3, 4]);
	// Without the feat, the hero's stays at tier 4 and the feat's moves to the effort's tier.
	const katy = Object.fromEntries((await gatherZerostars(hero, { effort: EFFORT })).zerostars.map((z) => [z.id, z.tier]));
	assert.deepEqual([katy[Z_FEAT], katy[Z_HERO]], [3, 4]);
});

test("a scoped id resolves from the root's own folder, then the hero's kb, then the vendored copies", async () => {
	const { dir, hero } = zerostarHero();
	const SHARED = "00000000-0000-7302-8000-000000000007";
	write(dir, EFFORT.path, `---\nkind: katy:effort\nid: ${EFFORT.id}\nname: alpha\ngist: "alpha"\n${scopes([SHARED])}---\n\n# Alpha\n`);
	write(dir, `efforts/alpha/${SHARED}.md`, doc(SHARED, "from-root", "root's copy"));
	write(dir, `kb/${SHARED}.md`, doc(SHARED, "from-hero", "hero's copy"));
	write(dir, `${VENDORED_DIR}/${SHARED}.md`, doc(SHARED, "from-vendored", "vendored copy"));
	const one = async () => (await gatherZerostars(hero, { effort: EFFORT })).zerostars.find((z) => z.id === SHARED);
	assert.deepEqual([(await one())?.name, (await one())?.from], ["from-root", "root"]);
	rmSync(join(dir, `efforts/alpha/${SHARED}.md`));
	assert.deepEqual([(await one())?.name, (await one())?.from], ["from-hero", "hero"]);
	rmSync(join(dir, `kb/${SHARED}.md`));
	assert.deepEqual([(await one())?.name, (await one())?.from, (await one())?.link], ["from-vendored", "vendored", `${VENDORED_DIR}/${SHARED}.md`]);
	rmSync(join(dir, `${VENDORED_DIR}/${SHARED}.md`));
	const set = await gatherZerostars(hero, { effort: EFFORT });
	assert.equal(await one(), undefined);
	assert.deepEqual(set.missing.map((m) => [m.id, m.tier, m.looked]), [[SHARED, 3, [`efforts/alpha/${SHARED}.md`, `kb/${SHARED}.md`, `${VENDORED_DIR}/${SHARED}.md`]]]);
	assert.match(zerostarsText(set), new RegExp(`- ${SHARED}: scoped by alpha, but no copy was found`));
});

test("links are never read: a zerostar linked but not scoped is out until the migration scopes it", async () => {
	const { dir, hero } = zerostarHero();
	const LINKED = "00000000-0000-7303-8000-000000000008";
	const KB_FEAT = "00000000-0000-7003-8000-000000000009";
	write(dir, `efforts/alpha/${LINKED}.md`, doc(LINKED, "linked", "linked, not scoped"));
	write(dir, `kb/${KB_FEAT}.md`, doc(KB_FEAT, "kb", "The standing feat"));
	write(dir, EFFORT.path, `---\nkind: katy:effort\nid: ${EFFORT.id}\nname: alpha\ngist: "alpha"\n${scopes([Z_EFFORT])}meta:\n  branch: ${EFFORT.branch}\nlinks:\n  - kb/${FEAT}.md:\n      rel: child.feat\n  - efforts/alpha/${LINKED}.md:\n      rel: zerostar\n---\n\n# Alpha\n`);
	write(dir, HERO_ROOT, `---\nkind: hero\nid: 01a25325-0000-7000-8000-000000000001\nname: testhero\ngist: "A hero"\nlinks:\n  - kb/${KB_FEAT}.md:\n      rel: zerostar.feat\n---\n\n# testhero\n`);
	const ids = async () => (await gatherZerostars(hero, { effort: EFFORT })).zerostars.map((z) => z.id);
	assert.ok(!(await ids()).includes(LINKED), "a link isn't a scope");

	const efforts = [{ ...EFFORT, lead: "", stage: "implement" }] as never;
	const dry = await migrateZerostarLinks(hero, { dryRun: true, efforts });
	assert.equal(dry.dryRun, true);
	assert.ok(readFileSync(join(dir, EFFORT.path), "utf8").includes("rel: zerostar\n"), "a dry run writes nothing");
	const done = await migrateZerostarLinks(hero, { efforts });
	assert.deepEqual(done.migrated.find((m) => m.doc === EFFORT.path)?.scoped, [LINKED]);
	const kept = done.migrated.find((m) => m.doc === HERO_ROOT);
	assert.deepEqual([kept?.scoped, kept?.kept.map((k) => k.rel)], [[], ["zerostar.feat"]], "the standing kb feat stays a feat");
	const root = readFileSync(join(dir, EFFORT.path), "utf8");
	assert.ok(root.includes(`  - ${Z_EFFORT}: {}\n  - ${LINKED}: {}\nmeta:`), root);
	assert.ok(!root.includes("rel: zerostar\n") && root.includes("rel: child.feat"), "the zerostar link goes, the others stay");
	assert.ok((await ids()).includes(LINKED), "scoped now, so read");
	// --feats: on the pilot's word, the zerostar.feat link becomes a scope too (a scopes block made where none was).
	await migrateZerostarLinks(hero, { feats: true, efforts });
	const heroRoot = readFileSync(join(dir, HERO_ROOT), "utf8");
	assert.ok(heroRoot.includes(`gist: "A hero"\nscopes:\n  - ${KB_FEAT}: {}\n---`), heroRoot);
	assert.ok(!heroRoot.includes("links:"), "an emptied links block goes");
	// Run again: nothing more to do.
	assert.deepEqual((await migrateZerostarLinks(hero, { feats: true, efforts })).migrated, []);
});

test("scopeInstead keeps the doc's other scopes, its body and its line endings", () => {
	const text = `---\r\nid: x\r\nscopes:\r\n  - ${REPO}:\r\n      work-branch: w\r\nlinks:\r\n  - kb/${Z_HERO}.md:\r\n      rel: zerostar\r\n---\r\n\r\n# X\r\n`;
	assert.equal(scopeInstead(text, [Z_HERO], (l) => l.rel === "zerostar"), `---\r\nid: x\r\nscopes:\r\n  - ${REPO}:\r\n      work-branch: w\r\n  - ${Z_HERO}: {}\r\n---\r\n\r\n# X\r\n`);
});

test("--refresh vendors zerostar.io's full text with its date and source; offline, katy reads the copy and fetches nothing", async () => {
	const { dir, hero } = zerostarHero({ vendored: false });
	// Before any refresh: katy's own list stands in, gist only.
	const before = await gatherZerostars(hero, { effort: null });
	assert.equal(before.vendored, null);
	assert.ok(before.zerostars.filter((z) => z.tier === 0).every((z) => z.from === "katy" && z.text === null));
	const site: Record<string, string> = {
		"https://zerostar.io/": `<a href="kb/${IO_B}.html">b</a> <a href="/kb/${IO_A}.md">a</a> <a href="https://elsewhere.example/kb/${Z_HERO}.md">x</a>`,
		[`https://zerostar.io/kb/${IO_A}.md`]: doc(IO_A, "first", "zerostar.io's first"),
		[`https://zerostar.io/kb/${IO_B}.md`]: doc(IO_B, "second", "zerostar.io's second"),
	};
	const fetched: string[] = [];
	const fetcher = async (url: string) => {
		fetched.push(url);
		return site[url] ? new Response(site[url], { status: 200 }) : new Response("no", { status: 404 });
	};
	write(dir, `${VENDORED_DIR}/00000000-0000-7fff-8000-0000000000ff.md`, doc("00000000-0000-7fff-8000-0000000000ff", "stale", "no longer listed"));
	const done = await runCommand("zerostars", { refresh: true }, { cwd: dir, env: { ...process.env, NOSEDIVE_HERO: "" }, fetch: fetcher as typeof fetch, now: () => Date.parse("2026-12-19T12:00:00Z") });
	assert.deepEqual(done.vendored, { source: "https://zerostar.io", refreshed: "2026-12-19T12:00:00.000Z", ids: [IO_A, IO_B] });
	assert.deepEqual(done.dropped, ["00000000-0000-7fff-8000-0000000000ff"]);
	assert.ok(!fetched.some((url) => url.includes("elsewhere")), "same origin only");
	assert.equal(readFileSync(join(dir, VENDORED_DIR, `${IO_A}.md`), "utf8"), site[`https://zerostar.io/kb/${IO_A}.md`]);

	// Offline: reading never fetches (a fetch now would throw), and the copy is in full.
	const offline = await runCommand("zerostars", { print: true }, { cwd: dir, env: { ...process.env, NOSEDIVE_HERO: "" }, fetch: (() => { throw new Error("offline"); }) as never });
	order(String(offline.text), ["vendored 2026-12-19 from https://zerostar.io", "The text of first.", "The text of second.", "### Tier 4"]);

	// A refresh that fails leaves the copy as it was.
	site[`https://zerostar.io/kb/${IO_B}.md`] = "not a doc";
	await assert.rejects(runCommand("zerostars", { refresh: true }, { cwd: dir, env: { ...process.env, NOSEDIVE_HERO: "" }, fetch: fetcher as typeof fetch }), (e: { code?: string }) => e.code === "refresh-failed");
	assert.ok(readFileSync(join(dir, VENDORED_DIR, `${IO_B}.md`), "utf8").includes("zerostar.io's second"));
	assert.ok(existsSync(join(dir, VENDORED_DIR, "index.json")));
});

test("the compaction reminder, onboard and connect open with the Zerostars block", async () => {
	const { dir } = zerostarHero();
	const block = "## Zerostars\n\nthe block\n";
	const text = reminder("s1", "brain", "BRAIN.md", null, {}, [], [], block);
	assert.ok(text.startsWith(`${block}\nYour context was just compacted.`), text);
	assert.ok(reminder("s1", "brain", "BRAIN.md").startsWith("Your context was just compacted."), "none given, none shown");

	const env = { cwd: dir, env: { ...process.env, NOSEDIVE_HERO: "" } };
	const connected = await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	assert.equal(Object.keys(connected).find((k) => k !== "ok"), "zerostarsBlock", "connect's first field");
	const onboard = await runCommand("onboard", { session: "s1" }, env);
	assert.equal(Object.keys(onboard).find((k) => k !== "ok"), "zerostarsBlock", "onboard's first field");
	assert.equal(onboard.zerostarsBlock, connected.zerostarsBlock);
	const printed = await runCommand("zerostars", { print: true }, env);
	assert.equal(onboard.zerostarsBlock, printed.text, "--print is the block exactly as injected");
	const hooked = await runCommand("hook", { step: "session-start", input: JSON.stringify({ session_id: "s1", source: "compact", hook_event_name: "SessionStart" }) }, env);
	assert.ok(String(hooked.printed).startsWith(`${printed.text}\nYour context was just compacted.`), String(hooked.printed));
});

test("an effort switch swaps the effort's section of katy's block", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
		const env = { cwd: o.main, env: { ...process.env, NOSEDIVE_HERO: "" } };
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
		const before = String((await runCommand("onboard", { session: "s1" }, env)).zerostarsBlock);
		assert.ok(!before.includes("Tier 3"), "the hero mode: no effort section");
		await switchEffort(o, "alpha");
		// The effort's root scopes its mission (as the migration leaves it), on its branch.
		const root = scopeInstead(readFileSync(join(o.main, made.path), "utf8"), [Z_EFFORT], () => false);
		writeFileSync(join(o.main, made.path), root);
		write(o.main, `efforts/alpha/${Z_EFFORT}.md`, doc(Z_EFFORT, "alpha-mission", "alpha's mission"));
		const after = String((await runCommand("onboard", { session: "s1" }, env)).zerostarsBlock);
		assert.match(after, /### Tier 3: the focused effort's \(alpha\)\n\n- \[alpha-mission\]\(efforts\/alpha\/[0-9a-f-]+\.md\): alpha's mission/);
		assert.equal(((await runCommand("zerostars", {}, env)).effort as { name: string } | null)?.name, "alpha");
	} finally {
		t.done();
	}
});

test("become-katy and the playbook brief a subagent with a feat only: the Zerostars block first, then jump or the feat's brief", async () => {
	const { readFileSync: read } = await import("node:fs");
	const { PLAYBOOK } = await import("./playbook.ts");
	const skill = read(new URL("../../skills/become-katy/SKILL.md", import.meta.url), "utf8").replace(/\s+/g, " ");
	assert.match(skill, /Katy hands a subagent a feat, and only a feat, with no exceptions: when no feat fits the work yet, shape one with the pilot first/);
	order(skill, ["`nosedive katy:zerostars --feat <quid> --print`", "at the very top of the brief", "nosedive-work or nosedive-legacy", "`nosedive jump <quid>`", "give it the feat's brief directly"]);
	const rule = PLAYBOOK.replace(/\s+/g, " ");
	order(rule, ["**Always a feat, zerostars first.**", "no exceptions", "Every brief opens with that feat's Zerostars block", "`katy:zerostars --feat <quid> --print`", "`nosedive jump <quid>`", "gives it the feat's brief directly", "Brief from this template, below the Zerostars block and the feat line"]);
	assert.match(rule, /`zerostarsBlock` is the first field of onboard's and connect's answers, the first thing the compaction reminder prints/);
});

test("a full zerostar's headings sit below the block's, its H1 heads it, and its fenced examples stay as written", () => {
	const text = zerostarsText({ zerostars: [{ id: IO_A, name: "first", gist: "g", tier: 0, source: "zerostar.io", scopedBy: null, link: "x.md", from: "vendored", text: "# First\n\nIntro.\n\n## Part\n\n```md\n# Example title\n## S01\n```\n" }], missing: [], vendored: { source: "https://zerostar.io", refreshed: "2026-12-19T00:00:00Z", ids: [IO_A] }, feat: null, repos: [], effort: null, hero: null });
	assert.ok(text.includes("#### [First](x.md)\n\n*g*\n\nIntro.\n\n##### Part\n\n```md\n# Example title\n## S01\n```"), text);
});
