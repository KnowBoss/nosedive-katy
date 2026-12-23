import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cutNext } from "./close-iteration.ts";
import { runCommand } from "./commands.ts";
import { doctor, type DoctorRun } from "./doctor.ts";
import { createEffort, frontOf, iterationsOf, metaLines, parseEffort, switchEffort, withClosedIteration, withCurrentPr } from "./efforts.ts";
import { rootIteration, withStates } from "./ensure.ts";
import { findHero } from "./hero.ts";
import { withHeroPr } from "./team.ts";
import { tempDir } from "./test-hero.ts";
import { commit, EMAIL, fakeHost, type FakePr, PILOT, sh, team } from "./test-team.ts";

// An effort root keeps one meta.iterations entry per iteration and a meta.current-iteration pointer (katy#324). The old
// meta.iteration, meta.hero-pr and meta.past-prs are no longer read or written: the schema still accepts them, the
// doctor names a root keeping them, and it is converted by hand.

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PR = (n: number) => `https://github.com/o/hero/pull/${n}`;
const ROOT = (meta: string) => `---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-0000000003a1\nname: alpha\ngist: "a"\nmeta:\n  lead: test-pilot\n  hero-branch: nosedive/katy/effort/alpha\n${meta}  stage: implement\nlinks:\n  - kb/g.md:\n      rel: goals.feat\n---\n\n# Alpha\n`;
const OLD = ROOT(`  iteration: 3\n  hero-pr: ${PR(13)}\n  past-prs:\n    - url: ${PR(12)}\n      iteration: 2\n    - url: ${PR(11)}\n      iteration: 1\n`);
const NEW = ROOT(`  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: ${PR(13)}\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-18\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n      closed: 2026-12-11\n`);

/** Core's YAML parser and its kind-schema validator (Ajv's 2020 draft, as crud compiles it), from the nosedive-core checkout. */
async function crudCheck(): Promise<(doc: string) => string[]> {
	const core = [join(repo, "..", "nosedive-core"), join(repo, "..", "core")].find((dir) => existsSync(join(dir, "node_modules", "ajv")));
	assert.ok(core, "nosedive-core is installed next to this checkout: run `npm run core-types`");
	const { parse } = (await import(pathToFileURL(join(core, "node_modules", "yaml", "dist", "index.js")).href)) as { parse: (text: string) => { meta: Record<string, unknown> } };
	const { Ajv2020 } = (await import(pathToFileURL(join(core, "node_modules", "ajv", "dist", "2020.js")).href)) as { Ajv2020: new (o: object) => { compile: (s: object) => ((v: unknown) => boolean) & { errors?: { instancePath: string; message?: string }[] } } };
	const front = (text: string) => parse(/^---\n([\s\S]*?)\n---/.exec(text)![1]!);
	const kind = readFileSync(join(repo, ".nosedive", "kinds", "01a25bfc-3708-7610-a3e8-ba64a97a03b1.md"), "utf8");
	const validate = new Ajv2020({ allErrors: true, strict: false }).compile(front(kind).meta.schema as object);
	return (doc) => (validate(front(doc).meta) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath || "meta"} ${e.message}`));
}

/** Throws with what a writer refuses, else returns. */
const refuses = (fn: () => unknown, why: RegExp, label: string) => assert.throws(fn, why, label);

test("the effort kind's schema: crud accepts a new-form root and an old-form one, and refuses a malformed iterations entry", async () => {
	const check = await crudCheck();
	assert.deepEqual(check(NEW), [], "the new form");
	assert.deepEqual(check(OLD), [], "the old keys still validate, deprecated");
	assert.deepEqual(check(ROOT("  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n")), [], "a null hero-pr, state absent (open)");
	assert.deepEqual(check(ROOT(`  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: ${PR(5)}\n      state: closed\n`)), [], "a PR closed unmerged");
	assert.notDeepEqual(check(ROOT("  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n      opened: 2026-12-01\n")), [], "an unknown field");
	assert.notDeepEqual(check(ROOT(`  current-iteration: 1\n  iterations:\n    - hero-pr: ${PR(5)}\n`)), [], "no n");
	assert.notDeepEqual(check(ROOT("  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: https://example.test/not-a-pr\n")), [], "a hero-pr that isn't a PR URL");
	assert.notDeepEqual(check(ROOT("  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: 12\n")), [], "a bare number isn't an entry's hero-pr");
	assert.notDeepEqual(check(ROOT("  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n      state: done\n")), [], "an unknown state");
	assert.notDeepEqual(check(ROOT("  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n      closed: last week\n")), [], "closed isn't a date");
	assert.notDeepEqual(check(ROOT("  current-iteration: 0\n  iterations: []\n")), [], "current-iteration is 1 or more");
	// What katy writes, crud accepts.
	assert.deepEqual(check(withClosedIteration(NEW, 3, 4, { id: "13", url: PR(13) }, "2026-12-19")), []);
	const kind = readFileSync(join(repo, ".nosedive", "kinds", "01a25bfc-3708-7610-a3e8-ba64a97a03b1.md"), "utf8");
	for (const key of ["iteration", "hero-pr", "past-prs"]) assert.match(kind, new RegExp(`^ {6}${key}:\\n {8}description: "Deprecated: [^"]*no longer read`, "m"), `${key} is marked deprecated and unread`);
	assert.match(kind, /^- `meta\.current-iteration`/m, "the About documents current-iteration");
	assert.match(kind, /^- `meta\.iterations`/m, "the About documents iterations");
});

const WORK = (n: number) => `https://github.com/o/tool/pull/${n}`;
const ADO_WORK = "https://dev.azure.com/example-org/example-project/_git/app/pullrequest/7";

test("work-prs (katy#340): crud accepts an entry listing PR URLs, and refuses a non-https URL, a URL that isn't a PR and a duplicate; the About documents it", async () => {
	const check = await crudCheck();
	const entry = (list: string) => ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n      work-prs:\n${list}`);
	assert.deepEqual(check(entry(`        - ${WORK(3)}\n        - ${ADO_WORK}\n`)), [], "GitHub and Azure DevOps PR URLs");
	assert.deepEqual(check(ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs: []\n`)), [], "none");
	assert.notDeepEqual(check(entry("        - http://github.com/o/tool/pull/3\n")), [], "not https");
	assert.notDeepEqual(check(entry("        - https://github.com/o/tool/issues/3\n")), [], "not a PR");
	assert.notDeepEqual(check(entry(`        - ${WORK(3)}\n        - ${WORK(3)}\n`)), [], "a duplicate");
	assert.notDeepEqual(check(ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs: ${WORK(3)}\n`)), [], "a URL, not a list");
	assert.notDeepEqual(check(ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs: "[${WORK(3)}]"\n`)), [], "a quoted string, not a list: katy refuses to rewrite it too");
	const kind = readFileSync(join(repo, ".nosedive", "kinds", "01a25bfc-3708-7610-a3e8-ba64a97a03b1.md"), "utf8");
	assert.match(kind, /^- `meta\.iterations`.*`work-prs` \(the PRs the iteration brings/m, "the About documents work-prs");
	assert.match(kind, /Scopes' `prs:` .* are no longer read/, "and that scopes' prs: are not read");
	// What katy writes, crud accepts.
	const two = entry(`        - ${WORK(3)}\n        - ${ADO_WORK}\n`);
	assert.deepEqual(check(withClosedIteration(two, 1, 2, {}, "2026-12-19")), []);
});

test("work-prs read in any layout (block, indentless, flow, quoted), kept by every rewrite; what they can't hold refuses one", async () => {
	const block = ROOT(`  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: null\n      work-prs:\n        - ${WORK(3)}\n        - "${ADO_WORK}"\n    - n: 1\n      hero-pr: ${PR(11)}\n      work-prs:\n      - ${WORK(1)}\n      state: merged\n`);
	const e = parseEffort(block, "p")!;
	assert.deepEqual(e.iterations.map((i) => [i.n, i.workPrs]), [[2, [WORK(3), ADO_WORK]], [1, [WORK(1)]]], "a block list, a quoted URL, an indentless list followed by another key");
	const flow = ROOT(`  current-iteration: 1\n  iterations:\n    - work-prs: [${WORK(3)}, '${WORK(4)}']\n      n: 1\n`);
	assert.deepEqual(parseEffort(flow, "p")!.iterations[0]!.workPrs, [WORK(3), WORK(4)], "a flow list, keys in any order");
	// A quoted flow item holding a comma is one value, as YAML reads it: never split into two PRs a rewrite would save.
	const comma = `${WORK(3)},${WORK(4)}`;
	const one = ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs: ["${comma}", '${WORK(5)}']\n`);
	assert.deepEqual(parseEffort(one, "p")!.iterations[0]!.workPrs, [comma, WORK(5)], "split only at commas outside quotes");
	assert.deepEqual(parseEffort(withCurrentPr(one, PR(13)), "p")!.iterations[0]!.workPrs, [comma, WORK(5)], "a rewrite keeps it one value");
	assert.deepEqual((await crudCheck())(one), [], "and the schema reads it the same way: one string matching the PR-URL pattern");
	// --ensure and --attach keep them; the rewrite writes a block list.
	const attached = withCurrentPr(block, PR(13));
	assert.deepEqual(parseEffort(attached, "p")!.iterations.map((i) => [i.n, i.heroPr, i.workPrs]), [[2, 13, [WORK(3), ADO_WORK]], [1, 11, [WORK(1)]]]);
	assert.match(metaLines(frontOf(attached)), new RegExp(` {4}- n: 2\\n {6}hero-pr: ${PR(13).replace(/[./]/g, "\\$&")}\\n {6}work-prs:\\n {8}- ${WORK(3).replace(/[./]/g, "\\$&")}\\n {8}- ${ADO_WORK.replace(/[./]/g, "\\$&")}\\n`));
	assert.deepEqual(parseEffort(withCurrentPr(flow, PR(13)), "p")!.iterations[0]!.workPrs, [WORK(3), WORK(4)]);
	// A value katy can't hold: refused, never dropped.
	const bad = (list: string) => ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n      work-prs:\n${list}`);
	for (const [doc, why, label] of [
		[bad("        - https://github.com/o/tool/issues/3\n"), /its work-prs "https:\/\/github\.com\/o\/tool\/issues\/3", not a PR URL/, "not a PR"],
		[bad(`        - ${WORK(3)}\n        - ${WORK(3)}\n`), /listed twice/, "a duplicate"],
		[ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs: ${WORK(3)}\n`), /not a list/, "a URL, not a list"],
		[ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      state:\n        - merged\n`), /its state, a list/, "a list under another key"],
		[ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs: "[${WORK(3)}]"\n`), /a quoted string, not a list/, "a quoted string that looks like a flow list"],
		[ROOT(`  current-iteration: 1\n  iterations:\n    - n: 1\n      work-prs: '[]'\n`), /a quoted string, not a list/, "a quoted empty list"],
	] as const) {
		refuses(() => withCurrentPr(doc, PR(13)), why, label);
		refuses(() => withClosedIteration(doc, 1, 2), /isn't rewritten/, label);
	}
});

test("a close of 2 -> 3 keeps 2's work-prs and starts 3 with none", () => {
	const two = ROOT(`  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: ${PR(12)}\n      work-prs:\n        - ${WORK(3)}\n        - ${ADO_WORK}\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n      closed: 2026-12-11\n      work-prs:\n        - ${WORK(1)}\n`);
	const closed = withClosedIteration(two, 2, 3, { id: "12", url: PR(12) }, "2026-12-18");
	assert.equal(metaLines(frontOf(closed)), `  lead: test-pilot\n  hero-branch: nosedive/katy/effort/alpha\n  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-18\n      work-prs:\n        - ${WORK(3)}\n        - ${ADO_WORK}\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n      closed: 2026-12-11\n      work-prs:\n        - ${WORK(1)}\n  stage: implement\n`);
	assert.deepEqual(parseEffort(closed, "p")!.iterations.map((i) => [i.n, i.workPrs]), [[3, []], [2, [WORK(3), ADO_WORK]], [1, [WORK(1)]]]);
});

test("withStates: what a closing iteration brings, each PR with its state where the host told", async () => {
	const run = async (cmd: string, args: string[]) =>
		cmd === "gh" && args[1] === "view" ? { code: 0, stdout: JSON.stringify(args[2] === WORK(3) ? { state: "MERGED", isDraft: false, mergedAt: "x" } : { state: "OPEN", isDraft: true, mergedAt: null }), stderr: "" } : { code: 1, stdout: "", stderr: "no" };
	assert.deepEqual(await withStates([WORK(3), WORK(4), ADO_WORK, WORK(3)], run, 1000), [{ url: WORK(3), state: "merged" }, { url: WORK(4), state: "draft" }, { url: ADO_WORK }]);
	assert.deepEqual(await withStates([], run), []);
});

test("reading: the new form only; the old keys are never read, and a root with both reads iterations alone", () => {
	const e = parseEffort(NEW, "p")!;
	assert.deepEqual([e.heroPr, e.heroPrUrl, e.lastPr, e.currentIteration, e.legacyIterations], [13, PR(13), { number: 12, url: PR(12), state: "merged", iteration: 2 }, 3, []]);
	assert.deepEqual(e.iterations.map((i) => [i.n, i.heroPr, i.state]), [[3, 13, "open"], [2, 12, "merged"], [1, 11, "merged"]]);
	const old = parseEffort(OLD, "p")!;
	assert.deepEqual([old.heroPr, old.heroPrUrl, old.lastPr, old.currentIteration, old.iterations, old.legacyIterations], [null, null, null, null, [], ["iteration", "hero-pr", "past-prs"]], "unread: named only");
	const both = parseEffort(NEW.replace("  current-iteration: 3\n", `  current-iteration: 3\n  iteration: 9\n  hero-pr: ${PR(99)}\n`), "p")!;
	assert.deepEqual([both.heroPr, both.currentIteration, both.legacyIterations], [13, 3, ["iteration", "hero-pr"]]);
	const merged = parseEffort(ROOT(`  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n`), "p")!;
	assert.deepEqual([merged.heroPr, merged.heroPrUrl, merged.lastPr?.number], [null, null, 12], "a merged current entry has no open PR");
	const none = parseEffort(ROOT(""), "p")!;
	assert.deepEqual([none.heroPr, none.lastPr, none.currentIteration, none.legacyIterations], [null, null, null, []]);
});

test("a close of iteration 2 marks it merged, adds 3 with no PR and points current-iteration at it; nothing caps the history", () => {
	const two = ROOT(`  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: ${PR(12)}\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n      closed: 2026-12-11\n`);
	const closed = withClosedIteration(two, 2, 3, { id: "12", url: PR(12) }, "2026-12-18");
	assert.equal(metaLines(frontOf(closed)), `  lead: test-pilot\n  hero-branch: nosedive/katy/effort/alpha\n  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-18\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n      closed: 2026-12-11\n  stage: implement\n`);
	const e = parseEffort(closed, "p")!;
	assert.deepEqual([e.currentIteration, e.heroPr, e.lastPr?.iteration], [3, null, 2]);
	let text = closed;
	for (let n = 3; n <= 9; n++) text = withClosedIteration(withHeroPr(text, PR(10 + n)), n, n + 1, { id: String(10 + n), url: PR(10 + n) }, "2026-12-19");
	const many = parseEffort(text, "p")!;
	assert.deepEqual(many.iterations.map((i) => [i.n, i.heroPr, i.state]), [[10, null, "open"], ...[9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => [n, 10 + n, "merged"])], "more than five closed: all kept");
	assert.deepEqual([many.currentIteration, many.lastPr?.number], [10, 19]);
});

test("a close leaves no merged PR in an open slot: the next entry, or another still naming it, loses it (a trailing slash too)", () => {
	const drifted = ROOT(`  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: ${PR(12)}/\n    - n: 1\n      hero-pr: ${PR(12)}\n`);
	const e = parseEffort(withClosedIteration(drifted, 2, 3, { id: "12", url: PR(12) }, "2026-12-19"), "p")!;
	assert.deepEqual([e.heroPr, e.heroPrUrl, e.lastPr], [null, null, { number: 12, url: PR(12), state: "merged", iteration: 2 }]);
	assert.deepEqual(e.iterations.map((i) => [i.n, i.heroPr, i.state]), [[3, null, "open"], [2, 12, "merged"], [1, null, "open"]]);
});

test("katy:pr --ensure and --attach write hero-pr on the current entry only; a root still on the old keys alone is refused", () => {
	const open = ROOT(`  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-18\n`);
	const set = withHeroPr(open, PR(13));
	assert.equal(set, open.replace("    - n: 3\n      hero-pr: null\n", `    - n: 3\n      hero-pr: ${PR(13)}\n`), "the current entry alone");
	assert.equal(withHeroPr(set, PR(13)), set, "the same PR: unchanged");
	assert.equal(withHeroPr(set, `${PR(13)}/`), set, "the same PR with a trailing slash: unchanged");
	// A root naming no iteration takes the one the checkout records to.
	assert.match(withHeroPr(ROOT(""), PR(13), 2), /^ {2}current-iteration: 2\n {2}iterations:\n {4}- n: 2\n {6}hero-pr: https:\/\/github\.com\/o\/hero\/pull\/13\n/m);
	// A converted root that still keeps an old key: written, the old key left untouched and unread.
	const kept = withHeroPr(ROOT(`  hero-pr: 13\n  current-iteration: 4\n  iterations: []\n`), PR(14));
	assert.equal(metaLines(frontOf(kept)), `  lead: test-pilot\n  hero-branch: nosedive/katy/effort/alpha\n  hero-pr: 13\n  current-iteration: 4\n  iterations:\n    - n: 4\n      hero-pr: ${PR(14)}\n  stage: implement\n`);
	// A root still on the old keys alone: refused, so no root holds two histories that disagree.
	const old = ROOT(`  iteration: 4\n  hero-pr: ${PR(13)}\n`);
	refuses(() => withHeroPr(old, PR(13), 4), /keeps meta\.iteration, meta\.hero-pr and no meta\.iterations, so it isn't rewritten: .*convert it by hand first/, "attach on an unconverted root");
	refuses(() => withClosedIteration(old, 4, 5, { id: "13", url: PR(13) }), /convert it by hand first/, "close on an unconverted root");
});

test("rootIteration reads meta.current-iteration alone", () => {
	assert.equal(rootIteration(NEW), 3);
	assert.equal(rootIteration(OLD), null, "the old meta.iteration is no longer read");
	assert.equal(rootIteration(ROOT("  current-iteration: 5\n  iteration: 2\n  iterations: []\n")), 5);
	assert.equal(rootIteration(ROOT("")), null);
	assert.equal(iterationsOf(metaLines(frontOf(ROOT(""))), 7).n, 7, "the fallback names the current entry when the root names none");
});

test("lists in any valid layout read whole: an indentless list, keys in any order; a rewrite keeps every entry", () => {
	const flat = ROOT(`  current-iteration: 3\n  iterations:\n  - hero-pr: null\n    n: 3\n  - state: merged\n    n: 2\n    closed: 2026-12-18\n    hero-pr: ${PR(12)}\n`);
	assert.deepEqual(parseEffort(flat, "p")!.iterations.map((i) => [i.n, i.heroPr, i.state, i.closed]), [[3, null, "open", null], [2, 12, "merged", "2026-12-18"]]);
	assert.deepEqual(parseEffort(withHeroPr(flat, PR(13)), "p")!.iterations.map((i) => [i.n, i.heroPr, i.state]), [[3, 13, "open"], [2, 12, "merged"]], "the attach keeps 2");
});

test("what meta.iterations can't hold refuses a rewrite, never dropped: a flow list, an unreadable value, an undeclared field, a bad date, a second entry, a blank line", async () => {
	const check = await crudCheck();
	const flow = ROOT(`  current-iteration: 2\n  iterations: [{n: 2, hero-pr: null}, {n: 1, hero-pr: "${PR(7)}", state: merged}]\n`);
	assert.deepEqual(check(flow), [], "valid YAML the schema accepts");
	refuses(() => withCurrentPr(flow, PR(8)), /isn't rewritten: the line "iterations: \[\{n: 2/, "a flow-style list");
	const entry = (extra: string) => ROOT(`  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n${extra}`);
	for (const [doc, why, label] of [
		[ROOT("  current-iteration: 2 # now\n  iterations:\n    - n: 2\n      hero-pr: null\n"), /meta\.current-iteration: "2 # now"/, "a commented current-iteration"],
		[entry(`    - n: 2\n      hero-pr: ${PR(12)} # merged\n      state: merged\n`), /its hero-pr .*not a PR URL/, "a commented hero-pr"],
		[entry("      opened: 2026-12-01\n"), /its opened/, "an undeclared field"],
		[entry("      closed: last week\n"), /its closed "last week", not a date/, "a closed that isn't a date"],
		[entry(`    - n: 3\n      hero-pr: ${PR(9)}\n`), /a second meta\.iterations entry for 3/, "a second entry for one n"],
		[entry(`      hero-pr: ${PR(9)}\n`), /the line "hero-pr: https:\/\/github\.com\/o\/hero\/pull\/9" in meta\.iterations/, "a field given twice in one entry"],
		[ROOT("  current-iteration:\n    2\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: null\n"), /meta\.current-iteration's value on the line below it/, "the pointer's value on the next line"],
	] as const) {
		refuses(() => withCurrentPr(doc, PR(13)), why, label);
		refuses(() => withClosedIteration(doc, 3, 4), /isn't rewritten/, label);
	}
	// A blank line, empty or spaces only, inside the list: the reader and the writer could see different lists.
	for (const blank of ["", "    "]) {
		const doc = ROOT(`  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n${blank}\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n`);
		refuses(() => withCurrentPr(doc, PR(13)), /isn't rewritten: (a blank line inside meta\.iterations|meta\.iterations past a blank line)/, JSON.stringify(blank));
		refuses(() => withClosedIteration(doc, 3, 4), /isn't rewritten/, JSON.stringify(blank));
	}
});

test("katy:doctor names a root keeping the old keys, to convert by hand, writes nothing, and is silent on the new form", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	const o = t.machines[0]!;
	try {
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: PILOT };
		const hero = findHero(o.main, env);
		// Only git runs for real: every other command the doctor would run is missing.
		const run: DoctorRun = async (cmd, args) => {
			if (cmd !== "git") return { code: "ENOENT", stdout: "", stderr: "" };
			const r = spawnSync(cmd, args, { encoding: "utf8" });
			return { code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
		};
		const path = sh(o.main, "ls-files", "efforts");
		const doc = readFileSync(join(o.main, path), "utf8");
		commit(o.main, "feat(alpha): an older root", { [path]: doc.replace(/\nmeta:\n/, `\nmeta:\n  iteration: 2\n  hero-pr: ${PR(12)}\n`) });
		const head = sh(o.main, "rev-parse", "HEAD");
		const old = await doctor(hero, { run, env, home: tempDir("katy-home-") });
		const w = old.warnings?.find((x) => x.id === "effort-iterations:alpha");
		assert.ok(w, JSON.stringify(old.warnings));
		assert.match(w.detail, new RegExp(`^${path} keeps meta\\.iteration, meta\\.hero-pr, which katy no longer reads`));
		assert.match(w.fix!, new RegExp(`^convert ${path} by hand`));
		assert.ok(!old.failing.some((id) => id.startsWith("effort-iterations")), "a warning, not a failing item");
		assert.deepEqual([sh(o.main, "rev-parse", "HEAD"), sh(o.main, "status", "--porcelain")], [head, ""], "nothing written");
		commit(o.main, "feat(alpha): converted by hand", { [path]: doc.replace(/\nmeta:\n/, `\nmeta:\n  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: ${PR(12)}\n`) });
		const now = await doctor(hero, { run, env, home: tempDir("katy-home-") });
		assert.equal(now.warnings?.some((x) => x.id.startsWith("effort-iterations")) ?? false, false, JSON.stringify(now.warnings));
	} finally {
		t.done();
	}
});

test("the rpc contract: katy:efforts, katy:pr and katy:status answer heroPr, heroPrUrl, lastPr and iteration in their shape, and rows carry no iterations", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		// Iteration 3 of the effort: the local branch records to <effort branch>.3.
		sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/katy/effort/alpha.3");
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "branch", "--set-upstream-to", "origin/nosedive/katy/effort/alpha.3", "alpha");
		const path = sh(o.main, "ls-files", "efforts");
		commit(o.main, "feat(alpha): its iterations", { [path]: readFileSync(join(o.main, path), "utf8").replace(/\nmeta:\n/, `\nmeta:\n  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: ${PR(13)}\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-18\n`) });
		const open: FakePr = { id: "13", title: "Alpha: iteration 3", body: "", draft: false, branch: "nosedive/katy/effort/alpha", target: "main", state: "open" };
		const host = fakeHost([open]);
		const env = { cwd: o.main, run: host.run, env: { ...process.env, NOSEDIVE_HERO: o.main } };
		const lastPr = { number: 12, url: PR(12), state: "merged", iteration: 2 };
		const efforts = await runCommand("efforts", {}, env);
		const row = (efforts.efforts as Record<string, unknown>[]).find((e) => e.name === "alpha")!;
		assert.deepEqual([efforts.iteration, row.heroPr, row.heroPrUrl, row.lastPr], [{ n: 3, branch: "nosedive/katy/effort/alpha.3" }, 13, PR(13), lastPr]);
		for (const k of ["iterations", "legacyIterations", "currentIteration", "pastPrs"]) assert.ok(!(k in row), `a row has no ${k}`);
		const pr = await runCommand("pr", { refresh: true }, env);
		assert.deepEqual([pr.heroPr, pr.heroPrUrl, pr.lastPr, pr.iteration], [13, PR(13), lastPr, 3]);
		const status = await runCommand("status", {}, env);
		assert.deepEqual([status.effort, status.iteration], ["alpha", { n: 3, branch: "nosedive/katy/effort/alpha.3" }]);
	} finally {
		t.done();
	}
});

test("a close through cutNext records the iterations in its start-iteration commit and leaves the old keys as they are", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		// The trunk holds the root on iteration 2, PR 12 open, an old past-prs line left over, unread.
		const m = join(t.root, "trunk");
		sh(t.root, "clone", "-q", t.remote, m);
		sh(m, "merge", "-q", "--ff-only", "origin/nosedive/katy/effort/alpha");
		writeFileSync(join(m, made.path), readFileSync(join(m, made.path), "utf8").replace(/\nmeta:\n/, `\nmeta:\n  past-prs:\n    - url: ${PR(10)}\n  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: ${PR(12)}\n      work-prs:\n        - ${WORK(3)}\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n`));
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qam", "feat(alpha): iterations");
		sh(m, "push", "-q", "origin", "HEAD:refs/heads/main", "HEAD:refs/heads/nosedive/katy/effort/alpha", "HEAD:refs/heads/nosedive/katy/effort/alpha.2");
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "reset", "-q", "--hard", "origin/nosedive/katy/effort/alpha.2");
		sh(o.main, "branch", "--set-upstream-to", "origin/nosedive/katy/effort/alpha.2", "alpha");
		const cut = await cutNext({ main: o.main, effort: { name: "alpha", branch: "nosedive/katy/effort/alpha", path: made.path }, iteration: { n: 2, branch: "nosedive/katy/effort/alpha.2" }, local: "alpha", source: sh(o.main, "rev-parse", "HEAD"), merged: true, mergedPr: { id: "12", url: PR(12) }, closedOn: "2026-12-19" });
		assert.ok("commit" in cut, JSON.stringify(cut));
		assert.equal(sh(o.main, "log", "-1", "--format=%s", cut.commit), "root(alpha): start iteration 3");
		assert.equal(sh(o.main, "show", "--format=", "--name-only", cut.commit), made.path, "the root alone, in the one commit");
		const root = sh(o.main, "show", `${cut.commit}:${made.path}`);
		assert.equal(metaLines(frontOf(root)), `  past-prs:\n    - url: ${PR(10)}\n  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-19\n      work-prs:\n        - ${WORK(3)}\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n  lead: test-pilot\n  hero-branch: nosedive/katy/effort/alpha`);
		assert.deepEqual(cut.brings, [WORK(3)], "what iteration 2 brings (katy#340)");
		const e = parseEffort(`${root}\n`, made.path)!;
		assert.deepEqual([e.heroPr, e.lastPr, e.legacyIterations], [null, { number: 12, url: PR(12), state: "merged", iteration: 2 }, ["past-prs"]]);
	} finally {
		t.done();
	}
});
