import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cutNext } from "./close-iteration.ts";
import { runCommand } from "./commands.ts";
import { doctor, type DoctorRun } from "./doctor.ts";
import { createEffort, iterationsOf, metaLines, parseEffort, frontOf, settleMergedPr, switchEffort, withClosedIteration, withCurrentPr, withMigratedIterations } from "./efforts.ts";
import { rootIteration } from "./ensure.ts";
import { findHero } from "./hero.ts";
import { withHeroPr } from "./team.ts";
import { tempDir } from "./test-hero.ts";
import { commit, EMAIL, fakeHost, type FakePr, PILOT, sh, team } from "./test-team.ts";

// An effort root keeps one meta.iterations entry per iteration and a meta.current-iteration pointer (katy#324), in place
// of meta.iteration, meta.hero-pr and meta.past-prs, which still read (built into iterations in memory) and are rewritten
// by the next close or katy:effort --migrate.

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PR = (n: number) => `https://github.com/o/hero/pull/${n}`;
const ROOT = (meta: string) => `---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-0000000003a1\nname: alpha\ngist: "a"\nmeta:\n  lead: test-pilot\n  hero-branch: nosedive/effort/alpha\n${meta}  stage: implement\nlinks:\n  - kb/g.md:\n      rel: goals.feat\n---\n\n# Alpha\n`;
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

test("the effort kind's schema: crud accepts a new-form root and an old-form one, and refuses a malformed iterations entry", async () => {
	const check = await crudCheck();
	assert.deepEqual(check(NEW), [], "the new form");
	assert.deepEqual(check(OLD), [], "the deprecated form still validates");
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
	assert.deepEqual(check(withClosedIteration(OLD, 3, 4, { id: "13", url: PR(13) }, "2026-12-19")), []);
	const kind = readFileSync(join(repo, ".nosedive", "kinds", "01a25bfc-3708-7610-a3e8-ba64a97a03b1.md"), "utf8");
	for (const key of ["iteration", "hero-pr", "past-prs"]) assert.match(kind, new RegExp(`^ {6}${key}:\\n {8}description: "Deprecated: `, "m"), `${key} is marked deprecated`);
	assert.match(kind, /^- `meta\.current-iteration`/m, "the About documents current-iteration");
	assert.match(kind, /^- `meta\.iterations`/m, "the About documents iterations");
});

test("reading: the new form; the old form built into the same iterations in memory; iterations win over the old keys", () => {
	const oldRoot = parseEffort(OLD, "p")!;
	const newRoot = parseEffort(NEW, "p")!;
	for (const e of [oldRoot, newRoot]) {
		assert.deepEqual([e.heroPr, e.heroPrUrl, e.lastPr, e.currentIteration], [13, PR(13), { number: 12, url: PR(12), state: "merged", iteration: 2 }, 3]);
		assert.deepEqual(e.iterations.map((i) => [i.n, i.heroPr, i.state]), [[3, 13, "open"], [2, 12, "merged"], [1, 11, "merged"]]);
	}
	assert.deepEqual([oldRoot.legacyIterations, newRoot.legacyIterations], [["iteration", "hero-pr", "past-prs"], []]);
	// Both forms: iterations wins, as lead wins over pilot.
	const both = parseEffort(NEW.replace("  current-iteration: 3\n", `  current-iteration: 3\n  iteration: 9\n  hero-pr: ${PR(99)}\n`), "p")!;
	assert.deepEqual([both.heroPr, both.currentIteration, both.legacyIterations], [13, 3, ["iteration", "hero-pr"]]);
	// A merged current entry has no open PR.
	const merged = parseEffort(ROOT(`  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n`), "p")!;
	assert.deepEqual([merged.heroPr, merged.heroPrUrl, merged.lastPr?.number], [null, null, 12]);
	// A root with no iteration keys at all reads as before: no PR, none merged, no iteration recorded.
	const none = parseEffort(ROOT(""), "p")!;
	assert.deepEqual([none.heroPr, none.lastPr, none.currentIteration, none.legacyIterations], [null, null, null, []]);
});

test("the drift an older close left: iteration bumped, hero-pr still the previous iteration's merged PR; it reads and migrates cleanly", () => {
	const drifted = ROOT(`  iteration: 3\n  hero-pr: ${PR(12)}\n  past-prs:\n    - url: ${PR(12)}\n      iteration: 2\n`);
	const e = parseEffort(drifted, "p")!;
	assert.deepEqual([e.heroPr, e.heroPrUrl, e.lastPr], [null, null, { number: 12, url: PR(12), state: "merged", iteration: 2 }]);
	const migrated = withMigratedIterations(drifted);
	assert.doesNotMatch(metaLines(frontOf(migrated)), /^ {2}(iteration|hero-pr|past-prs):/m);
	assert.equal(metaLines(frontOf(migrated)), "  lead: test-pilot\n  hero-branch: nosedive/effort/alpha\n  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: https://github.com/o/hero/pull/12\n      state: merged\n  stage: implement\n");
	const twin = parseEffort(migrated, "p")!;
	assert.deepEqual([twin.heroPr, twin.heroPrUrl, twin.lastPr], [e.heroPr, e.heroPrUrl, e.lastPr]);
	// With no past-prs to say so, another tip's root that records the PR merged settles it (katy#301), in either form.
	const bare = parseEffort(ROOT(`  iteration: 3\n  hero-pr: ${PR(12)}\n`), "p")!;
	assert.equal(bare.heroPr, 12, "this root alone can't tell");
	const settled = settleMergedPr({ ...bare, path: "p" }, [{ ...bare, path: "p" }, { ...twin, path: "p" }]);
	assert.deepEqual([settled.heroPr, settled.heroPrUrl, settled.lastPr?.number], [null, null, 12]);
});

test("a close of iteration 2 marks it merged, adds 3 with no PR and points current-iteration at it; nothing caps the history", () => {
	const two = ROOT(`  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: ${PR(12)}\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n      closed: 2026-12-11\n`);
	const closed = withClosedIteration(two, 2, 3, { id: "12", url: PR(12) }, "2026-12-18");
	assert.equal(metaLines(frontOf(closed)), `  lead: test-pilot\n  hero-branch: nosedive/effort/alpha\n  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-18\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n      closed: 2026-12-11\n  stage: implement\n`);
	const e = parseEffort(closed, "p")!;
	assert.deepEqual([e.currentIteration, e.heroPr, e.lastPr?.iteration], [3, null, 2]);
	// More than five closed iterations: every one kept, newest first.
	let text = closed;
	for (let n = 3; n <= 9; n++) text = withClosedIteration(withHeroPr(text, PR(10 + n)), n, n + 1, { id: String(10 + n), url: PR(10 + n) }, "2026-12-19");
	const many = parseEffort(text, "p")!;
	assert.deepEqual(many.iterations.map((i) => [i.n, i.heroPr, i.state]), [[10, null, "open"], ...[9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => [n, 10 + n, "merged"])]);
	assert.deepEqual([many.currentIteration, many.lastPr?.number], [10, 19]);
});

test("katy:pr --ensure and --attach write hero-pr on the current entry only; a deprecated root, a bare number too, is rewritten", () => {
	const open = ROOT(`  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-18\n`);
	const set = withHeroPr(open, PR(13));
	assert.equal(set, open.replace("    - n: 3\n      hero-pr: null\n", `    - n: 3\n      hero-pr: ${PR(13)}\n`), "the current entry alone");
	assert.equal(withHeroPr(set, PR(13)), set, "the same PR: unchanged");
	// The deprecated bare number: its URL now, on the iteration the root names, in the new form.
	const bare = withHeroPr(ROOT("  iteration: 4\n  hero-pr: 13\n"), PR(13));
	assert.equal(metaLines(frontOf(bare)), `  lead: test-pilot\n  hero-branch: nosedive/effort/alpha\n  current-iteration: 4\n  iterations:\n    - n: 4\n      hero-pr: ${PR(13)}\n  stage: implement\n`);
	assert.deepEqual(parseEffort(bare, "p")!.deprecated, []);
	// A root naming no iteration takes the one the checkout records to.
	assert.match(withHeroPr(ROOT(""), PR(13), 2), /^ {2}current-iteration: 2\n {2}iterations:\n {4}- n: 2\n {6}hero-pr: https:\/\/github\.com\/o\/hero\/pull\/13\n/m);
	// The old form's past PRs are kept as merged entries.
	assert.deepEqual(parseEffort(withHeroPr(OLD, PR(14)), "p")!.iterations.map((i) => [i.n, i.heroPr, i.state]), [[3, 14, "open"], [2, 12, "merged"], [1, 11, "merged"]]);
});

test("rootIteration reads meta.current-iteration, falling back to the deprecated meta.iteration", () => {
	assert.equal(rootIteration(NEW), 3);
	assert.equal(rootIteration(OLD), 3);
	assert.equal(rootIteration(ROOT("  current-iteration: 5\n  iteration: 2\n  iterations: []\n")), 5, "current-iteration wins");
	assert.equal(rootIteration(ROOT("  iteration: 2\n")), 2);
	assert.equal(rootIteration(ROOT("")), null);
	assert.equal(iterationsOf(metaLines(frontOf(ROOT(""))), 7).n, 7, "the fallback names the current entry when the root names none");
});

test("katy:effort --migrate rewrites an old root as one commit on the effort's branch, and is a no-op on a migrated one", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const path = sh(o.main, "ls-files", "efforts");
		const doc = readFileSync(join(o.main, path), "utf8");
		commit(o.main, "feat(alpha): an older root", { [path]: doc.replace(/\nmeta:\n/, `\nmeta:\n  iteration: 2\n  hero-pr: ${PR(12)}\n  past-prs:\n    - url: ${PR(11)}\n      iteration: 1\n`) });
		const env = { cwd: o.main };
		const dry = await runCommand("effort", { migrate: "alpha", "dry-run": true }, env);
		assert.deepEqual([(dry.migration as Record<string, unknown>).migrated, (dry.migration as Record<string, unknown>).dryRun], [false, true]);
		const head = sh(o.main, "rev-parse", "HEAD");
		const r = (await runCommand("effort", { migrate: "alpha" }, env)).migration as Record<string, unknown>;
		assert.deepEqual([r.migrated, r.legacy], [true, ["iteration", "hero-pr", "past-prs"]]);
		assert.equal(sh(o.main, "rev-parse", "HEAD^"), head, "one commit");
		assert.equal(sh(o.main, "log", "-1", "--format=%s"), "root(alpha): keep its iterations in meta.iterations");
		assert.equal(sh(o.main, "show", "--format=", "--name-only", "HEAD"), path, "the root alone");
		const after = readFileSync(join(o.main, path), "utf8");
		assert.match(after, new RegExp(`^ {2}current-iteration: 2\\n {2}iterations:\\n {4}- n: 2\\n {6}hero-pr: ${PR(12).replace(/\//g, "\\/")}\\n {4}- n: 1\\n {6}hero-pr: ${PR(11).replace(/\//g, "\\/")}\\n {6}state: merged\\n`, "m"));
		assert.doesNotMatch(after, /^ {2}(iteration|hero-pr|past-prs):/m);
		const again = (await runCommand("effort", { migrate: "alpha" }, env)).migration as Record<string, unknown>;
		assert.deepEqual([again.migrated, again.already], [false, true]);
		assert.equal(sh(o.main, "rev-parse", "HEAD^"), head, "no second commit");
		await assert.rejects(runCommand("effort", { migrate: "nope" }, env), /no effort named nope/);
		// A bare hero-pr number can't become a URL: refused, naming the attach that records it.
		commit(o.main, "feat(alpha): a bare number", { [path]: doc.replace(/\nmeta:\n/, "\nmeta:\n  hero-pr: 12\n") });
		await assert.rejects(runCommand("effort", { migrate: "alpha" }, env), /katy:pr --attach 12 --effort alpha/);
	} finally {
		t.done();
	}
});

test("katy:doctor warns of a root in the old iteration form, with the fix, and is silent once it is migrated", async () => {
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
		commit(o.main, "feat(alpha): an older root", { [path]: readFileSync(join(o.main, path), "utf8").replace(/\nmeta:\n/, `\nmeta:\n  iteration: 2\n  hero-pr: ${PR(12)}\n`) });
		const old = await doctor(hero, { run, env, home: tempDir("katy-home-") });
		const w = old.warnings?.find((x) => x.id === "effort-iterations:alpha");
		assert.ok(w, JSON.stringify(old.warnings));
		assert.match(w.detail, new RegExp(`^${path} keeps meta\\.iteration, meta\\.hero-pr, deprecated: an effort root keeps meta\\.current-iteration and one meta\\.iterations entry per iteration now`));
		assert.equal(w.fix, "katy:effort --migrate alpha or the next close rewrites it");
		assert.ok(!old.failing.some((id) => id.startsWith("effort-iterations")), "a warning, not a failing item");
		await runCommand("effort", { migrate: "alpha" }, { cwd: o.main });
		const now = await doctor(hero, { run, env, home: tempDir("katy-home-") });
		assert.equal(now.warnings?.some((x) => x.id.startsWith("effort-iterations")) ?? false, false, JSON.stringify(now.warnings));
	} finally {
		t.done();
	}
});

test("the rpc contract: katy:efforts, katy:pr and katy:status answer the same heroPr, heroPrUrl, lastPr and iteration for an old root and its migrated twin", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		// Iteration 3 of the effort: the local branch records to <effort branch>.3.
		sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/effort/alpha.3");
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "branch", "--set-upstream-to", "origin/nosedive/effort/alpha.3", "alpha");
		const path = sh(o.main, "ls-files", "efforts");
		commit(o.main, "feat(alpha): an older root", { [path]: readFileSync(join(o.main, path), "utf8").replace(/\nmeta:\n/, `\nmeta:\n  iteration: 3\n  hero-pr: ${PR(13)}\n  past-prs:\n    - url: ${PR(12)}\n      iteration: 2\n`) });
		const open: FakePr = { id: "13", title: "Alpha: iteration 3", body: "", draft: false, branch: "nosedive/effort/alpha", target: "main", state: "open" };
		const host = fakeHost([open]);
		const env = { cwd: o.main, run: host.run, env: { ...process.env, NOSEDIVE_HERO: o.main } };
		const answers = async () => {
			const efforts = await runCommand("efforts", {}, env);
			const row = (efforts.efforts as Record<string, unknown>[]).find((e) => e.name === "alpha")!;
			const pr = await runCommand("pr", { refresh: true }, env);
			const status = await runCommand("status", {}, env);
			return {
				efforts: { iteration: efforts.iteration, heroPr: row.heroPr, heroPrUrl: row.heroPrUrl, lastPr: row.lastPr, keys: Object.keys(row).sort() },
				pr: { heroPr: pr.heroPr, heroPrUrl: pr.heroPrUrl, lastPr: pr.lastPr, iteration: pr.iteration },
				status: { effort: status.effort, iteration: status.iteration },
			};
		};
		const before = await answers();
		assert.deepEqual(before.pr, { heroPr: 13, heroPrUrl: PR(13), lastPr: { number: 12, url: PR(12), state: "merged", iteration: 2 }, iteration: 3 });
		assert.deepEqual(before.status, { effort: "alpha", iteration: { n: 3, branch: "nosedive/effort/alpha.3" } });
		assert.ok(!before.efforts.keys.includes("iterations") && !before.efforts.keys.includes("pastPrs"), "a row's fields are what they were");
		await runCommand("effort", { migrate: "alpha" }, env);
		assert.match(readFileSync(join(o.main, path), "utf8"), /^ {2}current-iteration: 3$/m, "migrated");
		assert.deepEqual(await answers(), before);
	} finally {
		t.done();
	}
});

test("a close of a root still in the old form rewrites it into meta.iterations in its start-iteration commit, its old PRs kept as merged entries", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		// The trunk holds the root in the old form, iteration 2 on hero PR 12, iteration 1's PR 11 in past-prs.
		const m = join(t.root, "trunk");
		sh(t.root, "clone", "-q", t.remote, m);
		sh(m, "merge", "-q", "--ff-only", "origin/nosedive/effort/alpha");
		writeFileSync(join(m, made.path), readFileSync(join(m, made.path), "utf8").replace(/\nmeta:\n/, `\nmeta:\n  iteration: 2\n  hero-pr: ${PR(12)}\n  past-prs:\n    - url: ${PR(11)}\n      iteration: 1\n`));
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qam", "feat(alpha): an older root");
		sh(m, "push", "-q", "origin", "HEAD:refs/heads/main", "HEAD:refs/heads/nosedive/effort/alpha", "HEAD:refs/heads/nosedive/effort/alpha.2");
		sh(o.main, "fetch", "-q", "origin");
		sh(o.main, "reset", "-q", "--hard", "origin/nosedive/effort/alpha.2");
		sh(o.main, "branch", "--set-upstream-to", "origin/nosedive/effort/alpha.2", "alpha");
		const cut = await cutNext({ main: o.main, effort: { name: "alpha", branch: "nosedive/effort/alpha", path: made.path }, iteration: { n: 2, branch: "nosedive/effort/alpha.2" }, local: "alpha", source: sh(o.main, "rev-parse", "HEAD"), merged: true, mergedPr: { id: "12", url: PR(12) }, closedOn: "2026-12-19" });
		assert.ok("commit" in cut, JSON.stringify(cut));
		assert.equal(sh(o.main, "log", "-1", "--format=%s", cut.commit), "root(alpha): start iteration 3");
		assert.equal(sh(o.main, "show", "--format=", "--name-only", cut.commit), made.path, "the root alone, in the one commit");
		const root = sh(o.main, "show", `${cut.commit}:${made.path}`);
		assert.equal(metaLines(frontOf(root)), `  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n    - n: 2\n      hero-pr: ${PR(12)}\n      state: merged\n      closed: 2026-12-19\n    - n: 1\n      hero-pr: ${PR(11)}\n      state: merged\n  lead: test-pilot\n  hero-branch: nosedive/effort/alpha`);
		const e = parseEffort(`${root}\n`, made.path)!;
		assert.deepEqual([e.heroPr, e.lastPr, e.legacyIterations], [null, { number: 12, url: PR(12), state: "merged", iteration: 2 }, []]);
	} finally {
		t.done();
	}
});

test("lists in any valid layout read whole: an indentless list, keys in any order; a rewrite keeps every entry", () => {
	// An indentless meta.iterations list, its keys out of order: read whole, and a rewrite keeps it all.
	const flat = ROOT(`  current-iteration: 3\n  iterations:\n  - hero-pr: null\n    n: 3\n  - state: merged\n    n: 2\n    closed: 2026-12-18\n    hero-pr: ${PR(12)}\n`);
	assert.deepEqual(parseEffort(flat, "p")!.iterations.map((i) => [i.n, i.heroPr, i.state, i.closed]), [[3, null, "open", null], [2, 12, "merged", "2026-12-18"]]);
	assert.deepEqual(parseEffort(withHeroPr(flat, PR(13)), "p")!.iterations.map((i) => [i.n, i.heroPr, i.state]), [[3, 13, "open"], [2, 12, "merged"]], "the attach keeps 2");
	// past-prs with iteration before url, and indentless: still both PRs, with their iterations.
	const old = ROOT(`  iteration: 3\n  past-prs:\n  - iteration: 2\n    url: ${PR(12)}\n  - url: ${PR(11)}\n    iteration: 1\n`);
	assert.deepEqual(parseEffort(withMigratedIterations(old), "p")!.iterations.map((i) => [i.n, i.heroPr, i.state]), [[3, null, "open"], [2, 12, "merged"], [1, 11, "merged"]]);
});

test("no legacy PR is dropped: URL-only past PRs take distinct numbers, and one with none left (or a second PR for an iteration) refuses the rewrite", () => {
	const numbered = parseEffort(withMigratedIterations(ROOT(`  iteration: 3\n  past-prs:\n    - url: ${PR(12)}\n    - url: ${PR(11)}\n`)), "p")!;
	assert.deepEqual(numbered.iterations.map((i) => [i.n, i.heroPr]), [[3, null], [2, 12], [1, 11]]);
	const crowded = ROOT(`  iteration: 1\n  past-prs:\n    - url: ${PR(12)}\n    - url: ${PR(11)}\n`);
	assert.throws(() => withMigratedIterations(crowded), /meta\.past-prs: no iteration number left for it/);
	assert.throws(() => withClosedIteration(crowded, 1, 2), /isn't rewritten/, "the close refuses too");
	assert.throws(() => withCurrentPr(crowded, PR(13)), /isn't rewritten/, "and the attach");
	const twice = ROOT(`  iteration: 3\n  past-prs:\n    - url: ${PR(12)}\n      iteration: 2\n    - url: ${PR(10)}\n      iteration: 2\n`);
	assert.throws(() => withMigratedIterations(twice), /a second PR for iteration 2/);
	// Still read: what the root says reads as before.
	assert.equal(parseEffort(crowded, "p")!.currentIteration, 1);
	assert.deepEqual(parseEffort(withMigratedIterations(ROOT(`  past-prs:\n    - url: ${PR(12)}\n    - url: ${PR(11)}\n`)), "p")!.iterations.map((i) => [i.n, i.heroPr]), [[3, null], [2, 12], [1, 11]], "with no iteration named, room is left for each");
});

test("a flow-style list, valid YAML katy's line parser doesn't read, refuses a rewrite rather than being dropped", async () => {
	const check = await crudCheck();
	const pastFlow = ROOT(`  iteration: 2\n  past-prs: [{url: "${PR(7)}", iteration: 1}]\n`);
	assert.deepEqual(check(pastFlow), [], "the schema accepts it");
	assert.throws(() => withMigratedIterations(pastFlow), /isn't rewritten: the line "past-prs: \[\{url:/);
	assert.throws(() => withClosedIteration(pastFlow, 2, 3), /isn't rewritten/, "the close refuses too");
	assert.throws(() => withCurrentPr(pastFlow, PR(8)), /isn't rewritten/, "and the attach");
	const itsFlow = ROOT(`  current-iteration: 2\n  iterations: [{n: 2, hero-pr: null}, {n: 1, hero-pr: "${PR(7)}", state: merged}]\n`);
	assert.deepEqual(check(itsFlow), []);
	assert.throws(() => withCurrentPr(itsFlow, PR(8)), /isn't rewritten: the line "iterations: \[\{n: 2/);
	// An empty one is no list: rewritten as before.
	assert.match(withMigratedIterations(ROOT("  iteration: 2\n  past-prs: []\n")), /^ {2}current-iteration: 2\n {2}iterations:\n {4}- n: 2\n {6}hero-pr: null\n/m);
});

test("a legacy value katy can't read, such as one with a trailing comment, refuses a rewrite rather than being dropped", () => {
	for (const meta of [
		`  iteration: 2\n  past-prs:\n    - url: ${PR(7)} # merged\n      iteration: 1\n`,
		`  iteration: 2\n  past-prs:\n    - url: ${PR(7)}\n      iteration: 1 # the first\n`,
		`  iteration: 2 # now\n  hero-pr: ${PR(8)}\n`,
		`  iteration: 2\n  hero-pr: ${PR(8)} # open\n`,
	]) {
		const doc = ROOT(meta);
		assert.throws(() => withMigratedIterations(doc), /which katy can't read/, meta);
		assert.throws(() => withClosedIteration(doc, 2, 3), /isn't rewritten/, meta);
		assert.throws(() => withCurrentPr(doc, PR(9)), /isn't rewritten/, meta);
	}
	assert.throws(() => withCurrentPr(ROOT("  current-iteration: 2 # now\n  iterations:\n    - n: 2\n      hero-pr: null\n"), PR(9)), /meta\.current-iteration: "2 # now"/);
});

test("a bare hero-pr number that past-prs holds as merged reads as merged, never as the current PR", () => {
	const drifted = ROOT(`  iteration: 3\n  hero-pr: 12\n  past-prs:\n    - url: ${PR(12)}\n      iteration: 2\n`);
	const e = parseEffort(drifted, "p")!;
	assert.deepEqual([e.heroPr, e.heroPrUrl, e.lastPr?.number, e.deprecated], [null, null, 12, []]);
	assert.deepEqual(parseEffort(withMigratedIterations(drifted), "p")!.iterations.map((i) => [i.n, i.heroPr, i.state]), [[3, null, "open"], [2, 12, "merged"]]);
});

test("an entry meta.iterations can't hold refuses a rewrite: an undeclared field, a closed that isn't a date, a second entry for an n", () => {
	for (const [extra, why] of [["      opened: 2026-12-01\n", /its opened/], ["      closed: last week\n", /its closed "last week", not a date/], [`    - n: 3\n      hero-pr: ${PR(9)}\n`, /a second meta\.iterations entry for 3/]] as const) {
		const doc = ROOT(`  current-iteration: 3\n  iterations:\n    - n: 3\n      hero-pr: null\n${extra}`);
		assert.throws(() => withCurrentPr(doc, PR(13)), why);
		assert.equal(parseEffort(doc, "p")!.currentIteration, 3, "still read");
	}
});

test("katy:effort --migrate checks the copy it commits: a bare number there is refused, though the root it read had none", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const made = await createEffort(o, "alpha");
		// The local alpha (recording to the effort's branch) holds a bare hero-pr; HEAD, another branch, an old root with a URL.
		sh(o.main, "switch", "-q", "alpha");
		const doc = readFileSync(join(o.main, made.path), "utf8");
		commit(o.main, "feat(alpha): a bare number", { [made.path]: doc.replace(/\nmeta:\n/, "\nmeta:\n  iteration: 2\n  hero-pr: 12\n") });
		sh(o.main, "switch", "-q", "-c", "other", "HEAD~1");
		commit(o.main, "feat(alpha): an older root", { [made.path]: doc.replace(/\nmeta:\n/, `\nmeta:\n  iteration: 2\n  hero-pr: ${PR(12)}\n`) });
		const before = sh(o.main, "rev-parse", "alpha");
		await assert.rejects(runCommand("effort", { migrate: "alpha" }, { cwd: o.main }), /the bare number 12/);
		assert.equal(sh(o.main, "rev-parse", "alpha"), before, "nothing committed");
	} finally {
		t.done();
	}
});
