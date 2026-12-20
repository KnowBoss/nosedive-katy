import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, tempDir } from "./test-hero.ts";
import { branchTemplates, fallbackBranch, featRefs, featWorkBranch, fillForm, frozenHandle, getFront, katyHandle, landOnWorkBranch, resolveWorkBranch, sanitizeRef, scopeWorkBranches, setFront, setScopeWorkBranch, slugOf } from "./work-branch.ts";

const HERO = "01a25325-0000-7000-8000-000000000001";
const REPO = "01a25000-0000-7000-8000-0000000000a1";
const PILOT = "01a25000-0000-7000-8000-0000000000aa";
const FEAT = "01a25000-0000-7000-8000-0000000000f1";
const TEMPLATES = "  branch-templates:\n    - name: bugfix\n      form: bugfix/{issue}-{slug}\n      when: fixing a defect reported in an issue\n    - name: feature\n      form: feature/{issue}-{slug}\n      when: new behaviour\n";
const sh = (dir: string, ...args: string[]) => {
	const r = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
	assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
};

const hero = (templates: string | null, feat = "fix-issue-123456") => {
	const dir = makeHero();
	mkdirSync(join(dir, ".nosedive", "repos"), { recursive: true });
	writeFileSync(join(dir, ".nosedive", "repos", `${REPO}.md`), `---\nkind: repo\nid: ${REPO}\nname: subject\nmeta:\n  trunk: main\n${templates ?? ""}---\n`);
	writeFileSync(join(dir, "kb", "pilot.md"), `---\nkind: katy:pilot\nid: ${PILOT}\nname: test-pilot\nmeta:\n  git-name: T\n  git-email: t@example.com\n---\n\n# Test pilot\n`);
	writeFileSync(join(dir, "kb", `${FEAT}.md`), `---\nkind: goal\nid: ${FEAT}\nname: ${feat}\ngist: "Fix the crash"\n---\n\n# Fix\n`);
	return dir;
};
const run = (dir: string, more: Partial<Parameters<typeof featWorkBranch>[0]> = {}) => featWorkBranch({ heroDir: dir, heroId: HERO, feat: FEAT, repo: "subject", pilotDoc: join(dir, "kb", "pilot.md"), pilot: "test-pilot", ...more });

test("the handle: 8 hex of sha256(hero:pilot), stable, no ruleset input, frozen in the pilot doc", () => {
	const h = katyHandle(HERO, PILOT);
	assert.match(h, /^[0-9a-f]{8}$/);
	assert.equal(h, katyHandle(HERO, PILOT), "stable");
	assert.notEqual(h, katyHandle(HERO, "01a25000-0000-7000-8000-0000000000ab"), "per pilot");
	assert.equal(katyHandle.length, 2, "no ruleset goes in");
	const dir = hero(null);
	const doc = join(dir, "kb", "pilot.md");
	assert.deepEqual(frozenHandle(HERO, doc), { handle: h, frozen: true });
	assert.equal(getFront(readFileSync(doc, "utf8"), ["meta", "handle"]), h);
	// Frozen: a changed hero id (or anything else) doesn't move it once written.
	assert.deepEqual(frozenHandle("other-hero", doc), { handle: h, frozen: false });
});

test("forms fill and sanitise to valid git refs", () => {
	const v = { slug: "fix-the-crash", feat: "Fix the crash", user: "test-pilot" };
	assert.equal(fillForm("bugfix/{issue}-{slug}", { ...v, issue: "123" }), "bugfix/123-fix-the-crash");
	assert.equal(fillForm("bugfix/{issue}-{slug}", v), "bugfix/fix-the-crash", "a missing issue drops with its separator");
	assert.equal(fillForm("wi/{workitem}", v), "wi/fix-the-crash", "a missing work item falls back to the slug");
	assert.equal(fillForm("u/{user}/{feat}", v), "u/test-pilot/Fix-the-crash");
	assert.equal(sanitizeRef("a b~c^d:e?f*g[h\\i..j@{k}/.l/m.lock/"), "a-b-c-d-e-f-g-h-i.j-k}/l/m");
	assert.equal(sanitizeRef("//x//"), "x");
	assert.equal(slugOf("Fix: the Crash! (issue #12)"), "fix-the-crash-issue-12");
	for (const ref of ["bugfix/123-fix-the-crash", sanitizeRef("we ird//na..me.lock"), fallbackBranch("abcd1234", "x")]) {
		assert.equal(spawnSync("git", ["check-ref-format", "--branch", ref]).status, 0, ref);
	}
});

test("resolution order: the feat's, else a template (one, several with a pick and reason, none picked), else the fallback", () => {
	const vars = { slug: "s", feat: "s", issue: "9" };
	const one = [{ name: "bugfix", form: "bugfix/{issue}-{slug}", when: "a defect" }];
	const two = [...one, { name: "feature", form: "feature/{issue}-{slug}", when: "new behaviour" }];
	assert.deepEqual(resolveWorkBranch({ set: "mine", templates: two, vars, handle: "abcd1234" }), { branch: "mine", source: "feat", template: null, reason: null });
	assert.deepEqual(resolveWorkBranch({ set: null, templates: one, vars, handle: null }), { branch: "bugfix/9-s", source: "template", template: "bugfix", reason: "the repo's only branch template" });
	assert.deepEqual(resolveWorkBranch({ set: null, templates: two, vars, handle: null }), { choose: two });
	assert.deepEqual(resolveWorkBranch({ set: null, templates: two, pick: { template: "feature", reason: "adds behaviour" }, vars, handle: null }), { branch: "feature/9-s", source: "template", template: "feature", reason: "adds behaviour" });
	assert.throws(() => resolveWorkBranch({ set: null, templates: two, pick: { template: "hotfix", reason: "x" }, vars, handle: null }), /no branch template hotfix/);
	assert.throws(() => resolveWorkBranch({ set: null, templates: two, pick: { template: "feature", reason: " " }, vars, handle: null }), /--reason/);
	assert.deepEqual(resolveWorkBranch({ set: null, templates: [], vars, handle: "abcd1234" }), { branch: "nosedive/katy.abcd1234/s", source: "fallback", template: "katy-fallback", reason: "the repo has no branch templates" });
	assert.throws(() => resolveWorkBranch({ set: null, templates: [], vars, handle: null }), /no handle/);
});

test("front matter: templates, refs and scopes read; the work branch and seed written in block form", () => {
	assert.deepEqual(branchTemplates(`---\nid: r\nmeta:\n  trunk: main\n${TEMPLATES}---\n`).map((t) => t.name), ["bugfix", "feature"]);
	assert.deepEqual(featRefs("---\nname: fix-issue-42\ngist: x\n---\n"), { issue: "42", workitem: null });
	assert.deepEqual(featRefs("---\nname: x\ngist: \"AB#77 crash\"\nmeta:\n  issue: 5\n---\n"), { issue: "5", workitem: "77" });
	let doc = "---\nkind: goal\nid: f\nscopes:\n  - aa: {}\n  - bb:\n      read-only: true\nmeta:\n  x: 1\n---\n\n# F\n";
	doc = setScopeWorkBranch(doc, "aa", "w/a");
	doc = setScopeWorkBranch(doc, "bb", "w/b");
	doc = setScopeWorkBranch(doc, "cc", "w/c");
	doc = setScopeWorkBranch(doc, "aa", "w/a2");
	doc = setFront(doc, ["meta", "work-branch-seeds", "aa", "reason"], "a defect: it crashes");
	assert.equal(doc, "---\nkind: goal\nid: f\nscopes:\n  - aa:\n      work-branch: w/a2\n  - bb:\n      work-branch: w/b\n      read-only: true\n  - cc:\n      work-branch: w/c\nmeta:\n  x: 1\n  work-branch-seeds:\n    aa:\n      reason: \"a defect: it crashes\"\n---\n\n# F\n");
	assert.deepEqual([...scopeWorkBranches(doc)], [["aa", "w/a2"], ["bb", "w/b"], ["cc", "w/c"]]);
	assert.deepEqual([...scopeWorkBranches("---\nscopes:\n  - aa: {work-branch: w/x, read-only: false}\n---\n")], [["aa", "w/x"]]);
	assert.equal(getFront(doc, ["meta", "work-branch-seeds", "aa", "reason"]), "a defect: it crashes");
	assert.throws(() => setScopeWorkBranch("---\nscopes:\n  - aa: {read-only: true}\n---\n", "aa", "w"), /inline/);
});

test("a feat with no work branch gets bugfix/<issue>-<slug> on a repo with a template, written to the feat", () => {
	const dir = hero("  branch-templates:\n    - name: bugfix\n      form: bugfix/{issue}-{slug}\n      when: fixing a defect\n");
	const r = run(dir);
	assert.ok(!("choose" in r));
	assert.deepEqual([r.branch, r.source, r.template, r.written], ["bugfix/123456-fix-issue-123456", "template", "bugfix", true]);
	const text = readFileSync(join(dir, "kb", `${FEAT}.md`), "utf8");
	assert.equal(scopeWorkBranches(text).get(REPO), "bugfix/123456-fix-issue-123456");
	assert.equal(getFront(text, ["meta", "work-branch-seeds", REPO, "template"]), "bugfix");
	assert.equal(getFront(readFileSync(join(dir, "kb", "pilot.md"), "utf8"), ["meta", "handle"]), null, "no handle frozen without the fallback");
	// Stable: the feat's own from then on, with its seed.
	const again = run(dir);
	assert.ok(!("choose" in again));
	assert.deepEqual([again.branch, again.source, again.template, again.written], ["bugfix/123456-fix-issue-123456", "feat", "bugfix", false]);
});

test("several templates: listed to choose from, nothing written; the pick and its reason recorded", () => {
	const dir = hero(TEMPLATES);
	const before = readFileSync(join(dir, "kb", `${FEAT}.md`), "utf8");
	const listed = run(dir);
	assert.ok("choose" in listed);
	assert.deepEqual(listed.choose.map((t) => t.when), ["fixing a defect reported in an issue", "new behaviour"]);
	assert.equal(readFileSync(join(dir, "kb", `${FEAT}.md`), "utf8"), before);
	const r = run(dir, { pick: { template: "bugfix", reason: "the feat fixes a reported crash" } });
	assert.ok(!("choose" in r));
	assert.equal(r.branch, "bugfix/123456-fix-issue-123456");
	assert.equal(getFront(readFileSync(join(dir, "kb", `${FEAT}.md`), "utf8"), ["meta", "work-branch-seeds", REPO, "reason"]), "the feat fixes a reported crash");
});

test("no template: katy's fallback nosedive/katy.<handle>/<feat-slug>, the handle frozen; --branch sets one outright", () => {
	const dir = hero(null, "grid-export");
	const r = run(dir);
	assert.ok(!("choose" in r));
	const h = katyHandle(HERO, PILOT);
	assert.deepEqual([r.branch, r.source, r.handle], [`nosedive/katy.${h}/grid-export`, "fallback", h]);
	assert.equal(getFront(readFileSync(join(dir, "kb", "pilot.md"), "utf8"), ["meta", "handle"]), h);
	// Migration: an existing subject branch kept as the feat's.
	const kept = run(dir, { branch: "nosedive/katy/effort/trading" });
	assert.ok(!("choose" in kept));
	assert.deepEqual([kept.branch, kept.source], ["nosedive/katy/effort/trading", "feat"]);
	assert.equal(scopeWorkBranches(readFileSync(join(dir, "kb", `${FEAT}.md`), "utf8")).get(REPO), "nosedive/katy/effort/trading");
	assert.throws(() => run(dir, { branch: "bad name" }), /valid branch/);
});

test("landing a dive: rebased onto the work branch and pushed as a fast-forward, never forced; a second pilot's lands on top", async () => {
	const root = tempDir("katy-land-");
	const remote = join(root, "remote.git");
	spawnSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
	const seed = join(root, "seed");
	spawnSync("git", ["clone", "-q", remote, seed]);
	sh(seed, "commit", "-q", "--allow-empty", "-m", "init");
	sh(seed, "push", "-q", "origin", "HEAD:main");
	// Each checkout has its own identity: landing rebases, and a CI runner has none of its own.
	const clone = (d: string) => {
		spawnSync("git", ["clone", "-q", remote, d]);
		sh(d, "config", "user.name", "Pilot");
		sh(d, "config", "user.email", "pilot@example.com");
	};
	const dive = (name: string) => {
		const d = join(root, name);
		clone(d);
		sh(d, "checkout", "-q", "-b", `dive-${name}`);
		writeFileSync(join(d, `${name}.txt`), name);
		sh(d, "add", "-A");
		sh(d, "commit", "-q", "-m", `feat: ${name}`);
		return d;
	};
	const a = dive("a");
	const b = dive("b");
	const first = await landOnWorkBranch({ dir: a, branch: "bugfix/1-x", trunk: "main" });
	assert.deepEqual([first.created, first.rebased], [true, false]);
	assert.match(first.pr, /gh pr create --head bugfix\/1-x --base main/);
	const second = await landOnWorkBranch({ dir: b, branch: "bugfix/1-x" });
	assert.deepEqual([second.created, second.rebased], [false, true]);
	const log = sh(seed, "--git-dir", remote, "log", "--format=%s", "bugfix/1-x");
	assert.deepEqual(log.split("\n"), ["feat: b", "feat: a", "init"], "fast-forward: a's commit kept under b's");
	// A conflict is refused and aborted, never forced.
	const c = join(root, "c");
	clone(c);
	sh(c, "checkout", "-q", "-b", "dive-c", "origin/main");
	writeFileSync(join(c, "a.txt"), "other");
	sh(c, "add", "-A");
	sh(c, "commit", "-q", "-m", "feat: c");
	await assert.rejects(landOnWorkBranch({ dir: c, branch: "bugfix/1-x" }), /rebase cleanly/);
	assert.equal(sh(seed, "--git-dir", remote, "rev-parse", "bugfix/1-x"), second.head);
	// No git identity: said so, not mistaken for a conflict.
	const d = dive("d");
	sh(d, "config", "user.name", "");
	await assert.rejects(landOnWorkBranch({ dir: d, branch: "bugfix/1-x" }), (e: Error) => /no git identity/.test(e.message) && !/rebase cleanly/.test(e.message));
	assert.equal(sh(seed, "--git-dir", remote, "rev-parse", "bugfix/1-x"), second.head);
});
