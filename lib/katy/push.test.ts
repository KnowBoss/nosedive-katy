import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, diverToken, switchEffort } from "./efforts.ts";
import { type Commit, divesAt, featLabel, featMessage, gistOf, groupCommits, isBookkeeping, isRecordCommit, pendingFile, planPush, realign, wordsFile } from "./push.ts";
import { branchMatches, capeBuckets, CORE_TOO_OLD, coreSubjects, readSubjectsConfig, recheck, subjectsSetting, useCore, wornCapeRepos } from "./subjects.ts";
import { TEST_CORE } from "./test-core.ts";
import { EMAIL, fakeHost, HERO_ID, PILOT, sh, team } from "./test-team.ts";

// Ported from an earlier bridge cape's --push tests. Every remote is a temp bare repo: never origin, never a real
// branch, and every hero a scratch one. katy:push runs its lease push itself, against that temp remote only; gh is a fake.
// The classifier and the check are core's, from the built core the tests load (lib/katy/test-core.ts). Buckets by default:
// katy:push compacts by bucket whenever the core has the functions, the hero's check on or off; the tests of that skip on
// a core without them (core main before them). The by-feat fallback's tests stand in a core without them (`oldCore`), so
// they pass on either core; only a hero that turns the check on is re-checked, or refused on such a core.

/** Why the tests of a hero with the commit-subjects check on skip: the core they run with has no such functions. */
const NO_SUBJECTS = coreSubjects() ? false : "skipped: the nosedive core these tests run with has no commit-subjects functions (checkCommitSubjects, commitBuckets); build one that has them (npm run core-types, or NOSEDIVE_CORE_DIR) to run them";
/** A core without the commit-subjects functions: katy compacts by feat on it, and refuses a hero that turns the check on. */
const OLD_CORE = { id: "an-old-core", named: {} };
/** A hero config's `commit-subjects` on, for effort branches. */
const CHECK_ON = 'commit-subjects:\n  check: mechanical\n  branches: ["nosedive/*"]\n';

const c = (subject: string, ...files: string[]): Commit => ({ sha: Math.random().toString(16).slice(2).padEnd(40, "0"), subject, files });

test("isRecordCommit, isBookkeeping and gistOf: nosedive's records, bookkeeping subjects, a subject's gist", () => {
	for (const s of ["jump(a.b): x", "land(a.b): x", "pack(a.b): x", "bail(a.b): x", "feat(abcdef.x): pass turn"]) assert.ok(isRecordCommit(s), s);
	for (const s of ["feat(x): crud meta", "feat(x): a pass turnstile", "seed: render"]) assert.ok(!isRecordCommit(s), s);
	for (const s of ["crud: meta", "seed: render", "pass: turn", "crud(x): meta", "feat(x): crud meta", "feat(x): drop its landed dive 0000aa"]) assert.ok(isBookkeeping(s), s);
	for (const s of ["feat(x): threads", "misc: a script", "passing: x"]) assert.ok(!isBookkeeping(s), s);
	assert.deepEqual(["feat(chat.x): threads", "root(hero): wear katy", "misc: a script", "katy: a rule", "a plain subject"].map(gistOf), ["threads", "wear katy", "a script", "a rule", "a plain subject"]);
});

test("featLabel and isRecordCommit: the feat a subject names, its dive token dropped; nosedive's records", () => {
	assert.equal(featLabel("feat(chat.bridge.dev-workflow): threads"), "chat.bridge.dev-workflow");
	assert.equal(featLabel("feat(d31246.chat.bridge.dev-workflow): pass turn"), "chat.bridge.dev-workflow");
	assert.equal(featLabel("jump(abcdef.state.bridge): picked it up"), "state.bridge");
	assert.equal(featLabel("crud: meta"), null);
	for (const s of ["jump(a.b): x", "land(a.b): x", "pack(a.b): x", "bail(a.b): x", "feat(abcdef.x): pass turn"]) assert.ok(isRecordCommit(s), s);
	for (const s of ["feat(x): crud meta", "feat(x): a pass turnstile", "seed: render"]) assert.ok(!isRecordCommit(s), s);
});

test("groupCommits: by feat in order of first appearance; records counted with their feat; unlabelled by files, else unclear", () => {
	const g = groupCommits([
		c("jump(abcdef.chat.x): picked", "kb/dive.md"),
		c("feat(chat.x): threads", "a.ts"),
		c("feat(state.x): the ref", "b.ts"),
		c("crud: meta", "a.ts"),
		c("feat(abcdef.chat.x): pass turn", "kb/dive.md"),
		c("seed: render", "a.ts", "b.ts"),
		c("land(abcdef.chat.x): landed"),
		c("fix the readme by hand"),
	]);
	assert.deepEqual(g.groups.map((x) => [x.feat, x.commits.map((y) => y.subject)]), [
		["chat.x", ["jump(abcdef.chat.x): picked", "feat(chat.x): threads", "crud: meta", "feat(abcdef.chat.x): pass turn", "land(abcdef.chat.x): landed"]],
		["state.x", ["feat(state.x): the ref"]],
	]);
	assert.equal(g.records, 3);
	assert.deepEqual(g.unclear.map((x) => x.subject), ["seed: render"], "two feats touch its files: unclear");
});

test("featMessage: feat(<name>): <summary>, its subjects briefly, records and bookkeeping left out, and a trailer", () => {
	const m = featMessage({ feat: "chat.x", commits: [c("feat(chat.x): mint the goal"), c("jump(abcdef.chat.x): picked"), c("feat(chat.x): threads"), c("feat(chat.x): crud meta"), c("feat(abcdef.chat.x): Esc undoes")] }, { branch: "nosedive/pilot/p", old: "0123456789abcdef" });
	assert.equal(m.split("\n")[0], "feat(chat.x): threads (and 2 more)");
	assert.match(m, /\n- mint the goal\n- threads\n- Esc undoes\n\nCompacted-From: 5 commits on nosedive\/pilot\/p at 0123456789ab\n$/);
	assert.ok(!m.includes("picked") && !m.includes("crud meta"));
});

/**
 * A hero on a GitHub origin (rewritten to the bare remote) whose effort `alpha` (branch nosedive/effort/alpha, checked out
 * as `alpha`) holds feat commits and records. `check`: the hero's config turns commit-subjects on for effort branches.
 * `oldCore`: katy runs on a core without the commit-subjects functions until the test's `t.done()`.
 */
async function hero(o_: { check?: boolean; oldCore?: boolean } = {}) {
	const t = team(1, "git@github.com:o/hero.git", o_.check ? { config: CHECK_ON } : {});
	if (o_.oldCore) {
		useCore(OLD_CORE);
		const done = t.done;
		t.done = () => {
			useCore(TEST_CORE);
			done();
		};
	}
	const o = t.machines[0]!;
	await createEffort(o, "alpha");
	await switchEffort(o, "alpha");
	const commit = (subject: string, files: Record<string, string | null> = {}, ...body: string[]) => {
		for (const [f, text] of Object.entries(files)) {
			if (text === null) {
				sh(o.main, "rm", "-q", f);
				continue;
			}
			mkdirSync(join(o.main, f, ".."), { recursive: true });
			writeFileSync(join(o.main, f), text);
		}
		sh(o.main, "add", "-A");
		sh(o.main, "commit", "-q", "--allow-empty", "-m", subject, ...body.flatMap((b) => ["-m", b]));
		return sh(o.main, "rev-parse", "HEAD");
	};
	const push = () => sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/effort/alpha");
	const remoteTip = () => sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0]!;
	/** The pilot's Push request, as brij sends it: its thread is the word katy:push --request names. */
	const word = async (effort = "alpha") => String((await runCommand("push-request", { effort, branch: "nosedive/effort/alpha", pilot: PILOT, via: "brij" }, { cwd: o.main })).thread);
	return { t, o, commit, push, remoteTip, word, effort: { name: "alpha", branch: "nosedive/effort/alpha" } };
}

/** Front matter for a kb doc: a feat (`kind: goal`) or a doc under one (`parent`). */
const doc = (id: string, name: string, links: Record<string, string> = {}) =>
	`---\nkind: goal\nid: ${id}\nname: ${name}\n${Object.keys(links).length ? `links:\n${Object.entries(links).map(([to, rel]) => `  - kb/${to}.md:\n      rel: ${rel}\n`).join("")}` : ""}---\n\n# ${name}\n`;
/** The hero's primary root, linking the feats given (so core's feat walk reaches them) and wearing the capes given. */
const heroRoot = (feats: string[], capes: string[] = []) =>
	`---\nkind: hero\nid: ${HERO_ID}\nname: testhero\ngist: "A hero for katy's team tests"\nlinks:\n${feats.map((f) => `  - kb/${f}.md:\n      rel: goals.feat\n`).join("")}${capes.map((c) => `  - .nosedive/repos/${c}.md:\n      rel: katy.cape\n`).join("")}---\n\n# testhero\n`;

const FEAT_ONE = "01a2a500-0000-7000-8000-000000000001";
const FEAT_TWO = "01a2a500-0000-7000-8000-000000000002";
const UNDER_ONE = "01a2a500-0000-7000-8000-000000000011";
const UNDER_TWO = "01a2a500-0000-7000-8000-000000000012";
const KATY_REPO = "01a2a500-0000-7000-8000-0000000000ca";

/** Has the hero wear a cape whose build for the test core declares KATY.md as the `katy` bucket (as katy's own config does). */
function wearKaty(main: string) {
	mkdirSync(join(main, ".nosedive", "capes"), { recursive: true });
	writeFileSync(join(main, ".nosedive", "capes", "manifest.json"), JSON.stringify([{ id: "katy-build", shortName: "katy", repo: KATY_REPO, ref: "", commit: "0".repeat(40), core: String(TEST_CORE?.id), builtAt: new Date().toISOString(), buckets: { "KATY.md": "katy" }, fix: ["katy:push --dry-run shows the commits it would write."] }]));
}

const subjectsOf = (main: string, range: string) => sh(main, "log", "--reverse", "--format=%s", range).split("\n");
const filesOf = (main: string, sha: string) => sh(main, "show", "--format=", "--name-only", sha).split("\n").filter(Boolean).sort();

test("the tests run with a built core; the commit-subjects tests with one that has its functions", { skip: NO_SUBJECTS }, () => {
	assert.ok(TEST_CORE, "nosedive-core is built next to this checkout (npm run core-types), or NOSEDIVE_CORE_DIR names one");
	assert.ok(coreSubjects(), CORE_TOO_OLD);
});

test("readSubjectsConfig reads commit-subjects as core does, with no YAML library: absent or off is off; mechanical takes its branch globs, block or flow", () => {
	assert.deepEqual(readSubjectsConfig(undefined), { check: "off", branches: [] });
	assert.deepEqual(readSubjectsConfig("id: x\nroots:\n  - kb/x.md\n"), { check: "off", branches: [] });
	assert.deepEqual(readSubjectsConfig("commit-subjects:\n  check: off\n  branches: [a]\n"), { check: "off", branches: [] });
	assert.deepEqual(readSubjectsConfig(`id: x\n${CHECK_ON}roots:\n  - kb/x.md\n`), { check: "mechanical", branches: ["nosedive/*"] });
	assert.deepEqual(readSubjectsConfig("commit-subjects:\r\n  branches:\r\n    - 'nosedive/*' # efforts\r\n    - feat/*\r\n  check: \"mechanical\"\r\nother: 1\r\n"), { check: "mechanical", branches: ["nosedive/*", "feat/*"] });
	assert.deepEqual(readSubjectsConfig("commit-subjects: { check: mechanical, branches: [\"nosedive/*\", work/*] }\n"), { check: "mechanical", branches: ["nosedive/*", "work/*"] });
	assert.deepEqual(readSubjectsConfig("commit-subjects: null\n"), { check: "off", branches: [] });
	assert.ok(branchMatches("nosedive/effort/alpha", "nosedive/*"));
	assert.ok(branchMatches("feat/a1", "feat/[a-z]?"));
	assert.ok(!branchMatches("main", "nosedive/*"));
});

test("subjectsSetting: on only for a branch the hero's config at that commit names, never the trunk; off by default", async () => {
	const off = await hero();
	const on = await hero({ check: true });
	try {
		assert.deepEqual(await subjectsSetting(off.o.main, { rev: "HEAD", branch: off.effort.branch, trunk: "main" }), { on: false, why: "commit-subjects is off in the hero's config: not re-checked" });
		assert.equal((await subjectsSetting(on.o.main, { rev: "HEAD", branch: on.effort.branch, trunk: "main" })).on, true);
		assert.match((await subjectsSetting(on.o.main, { rev: "HEAD", branch: "main", trunk: "main" })).why, /is the trunk/);
		assert.match((await subjectsSetting(on.o.main, { rev: "HEAD", branch: "work/x", trunk: "main" })).why, /matches none of commit-subjects\.branches \(nosedive\/\*\)/);
	} finally {
		off.t.done();
		on.t.done();
	}
});

test("with the check off (the default), katy:push needs nothing of core: on a core without the functions it compacts by feat, re-checks nothing and pushes; pr --ensure describes", async () => {
	const h = await hero();
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.push();
		useCore(OLD_CORE);
		assert.equal(coreSubjects(), null);
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals, []);
		assert.deepEqual([plan.subjects?.mode, plan.subjects?.commits, plan.how], ["off", 0, "by-commits"]);
		assert.deepEqual(plan.buckets.map((b) => b.subject), ["root(hero): list the alpha effort's root", "root(alpha): mint the alpha effort", "feat(chat.x): threads"]);
		assert.ok(plan.tip);
		const host = fakeHost();
		const env = { cwd: h.o.main, run: host.run };
		const run = await runCommand("push", { request: await h.word() }, env);
		assert.equal(run.step, "done");
		const steps = run.steps as Record<string, any>[];
		assert.deepEqual([steps.find((s) => s.step === "subjects")!.ok, steps.find((s) => s.step === "subjects")!.mode], [true, "off"]);
		assert.deepEqual(subjectsOf(h.o.main, `origin/main..${h.remoteTip()}`), ["root(hero): list the alpha effort's root", "root(alpha): mint the alpha effort", "feat(chat.x): threads"]);
		assert.equal(host.prs[0]?.branch, "nosedive/effort/alpha", "the PR is described: no re-check refuses it");
	} finally {
		useCore(TEST_CORE);
		h.t.done();
	}
});

test("buckets by default: with the check off, on a core with the functions, katy:push compacts by bucket, re-checks nothing and refuses no subject; it pushes and pr --ensure describes", { skip: NO_SUBJECTS }, async () => {
	const h = await hero();
	try {
		// Subjects core's check would refuse (a feat's label on a misc file, a plain subject), and one no feat owns: with the
		// check off none of that stops the push, and the files alone decide the compacted subjects.
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("tidy by hand", { "loose.txt": "x\n" });
		h.commit("feat(chat.x): Esc undoes", { "chat.txt": "threads\nesc\n" });
		h.push();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals, []);
		assert.deepEqual([plan.subjects?.mode, plan.subjects?.commits, plan.how], ["off", 0, "by-buckets"], "the hero's check off: nothing re-checked, still by bucket");
		assert.deepEqual(plan.buckets.map((b) => [b.bucket, b.files]), [
			["root(hero)", [".nosedive/config.yaml"]],
			["root(alpha)", [plan.buckets[1]!.files[0]!]],
			["misc", ["chat.txt", "loose.txt"]],
		]);
		assert.deepEqual(plan.buckets.map((b) => b.subject), ["root(hero): list the alpha effort's root", "root(alpha): mint the alpha effort", "misc: update 2 files"]);
		assert.ok(plan.tree?.equal);
		const host = fakeHost();
		const env = { cwd: h.o.main, run: host.run };
		const run = await runCommand("push", { request: await h.word() }, env);
		assert.equal(run.step, "done");
		const steps = run.steps as Record<string, any>[];
		assert.deepEqual([steps.find((s) => s.step === "subjects")!.ok, steps.find((s) => s.step === "subjects")!.mode], [true, "off"]);
		assert.equal(steps.find((s) => s.step === "compact")!.how, "by-buckets");
		assert.deepEqual(subjectsOf(h.o.main, `origin/main..${h.remoteTip()}`), ["root(hero): list the alpha effort's root", "root(alpha): mint the alpha effort", "misc: update 2 files"]);
		assert.equal(host.prs[0]?.branch, "nosedive/effort/alpha", "the PR is described: no re-check refuses it");
		// A commit pushed past the hook under a subject its files don't take: still no refusal, by push or by pr --ensure.
		h.push();
		h.commit("feat(chat.x): more threads", { "chat.txt": "threads\nesc\nmore\n" });
		h.push();
		const again = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual([again.refusals, again.subjects?.mode, again.how], [[], "off", "by-buckets"]);
		const ensured = await runCommand("pr", { ensure: true }, env);
		assert.doesNotMatch(JSON.stringify(ensured), /pushed with --no-verify|update nosedive/);
	} finally {
		h.t.done();
	}
});

test("planPush on a core without the functions, the check off: one commit per feat on the trunk, records dropped, tree equal to the rebased tip; refs untouched", async () => {
	const h = await hero({ oldCore: true });
	try {
		h.commit("jump(abcdef.chat.x): someone picked it up", { "kb/dive.md": "dive\n" });
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("feat(state.x): the ref", { "state.txt": "ref\n" });
		h.commit("feat(abcdef.chat.x): pass turn", { "kb/dive.md": "dive\nturn\n" });
		h.commit("feat(chat.x): Esc undoes", { "chat.txt": "threads\nesc\n" });
		h.commit("land(abcdef.chat.x): someone landed it");
		h.push();
		// The trunk moved on meanwhile: the compaction rebases onto it.
		sh(h.o.main, "push", "-q", "origin", "main:refs/heads/side");
		const m = join(h.t.root, "m-trunk");
		sh(h.t.root, "clone", "-q", h.t.remote, m);
		writeFileSync(join(m, "trunk.txt"), "trunk\n");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "add", ".");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qm", "trunk work");
		sh(m, "push", "-q", "origin", "main");
		const before = sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0]!;
		const local = sh(h.o.main, "rev-parse", "alpha");

		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals, []);
		assert.equal(plan.commits, 8, "the effort's two mint commits, 3 feat commits and 3 records");
		assert.equal(plan.records, 3);
		assert.deepEqual([plan.how, plan.subjects?.mode], ["by-commits", "off"]);
		assert.deepEqual(plan.buckets.map((b) => [b.bucket, b.sources.length]), [["root(hero)", 1], ["root(alpha)", 1], ["feat(chat.x)", 5], ["feat(state.x)", 1]]);
		assert.ok(plan.tree?.equal);
		const subjects = sh(h.o.main, "log", "--format=%s", `origin/main..${plan.tip}`).split("\n");
		assert.deepEqual(subjects, ["feat(state.x): the ref", "feat(chat.x): threads (and 1 more)", "root(alpha): mint the alpha effort", "root(hero): list the alpha effort's root"]);
		assert.equal(sh(h.o.main, "rev-parse", `${plan.tip}~4`), sh(h.o.main, "rev-parse", "origin/main"), "on the trunk's new tip");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:trunk.txt`), "trunk");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:kb/dive.md`), "dive\nturn", "the records' changes are kept");
		assert.equal(plan.lease, before, "the lease push holds origin's branch to what it was");
		// A gist names a feat's group as --gist:<label> does; one naming no group is refused.
		const gisted = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort, gists: { "feat(chat.x)": "chat threads" } });
		assert.equal(gisted.buckets.find((b) => b.bucket === "feat(chat.x)")!.subject, "feat(chat.x): chat threads");
		const wrong = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort, gists: { misc: "x" } });
		assert.match(wrong.refusals.map((r) => r.why).join("\n"), /--gist names groups this push writes no commit for: misc; its groups are root\(hero\), root\(alpha\), feat\(chat\.x\), feat\(state\.x\)/);
		assert.equal(sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0], before, "nothing pushed");
		assert.equal(sh(h.o.main, "rev-parse", "alpha"), local, "no local ref moved");
		assert.equal(sh(h.o.main, "status", "--porcelain", "--untracked-files=no"), "", "no working tree touched");
	} finally {
		h.t.done();
	}
});

test("planPush on a core without the functions, the check off: feats whose commits interleave on one file are rebuilt by files, still one commit each, same tree", async () => {
	const h = await hero({ oldCore: true });
	try {
		h.commit("feat(a.x): one", { "README.md": "1\n" });
		h.commit("feat(b.x): two", { "README.md": "1\n2\n", "b.txt": "b\n" });
		h.commit("feat(a.x): three", { "README.md": "1\n2\n3\n", "a.txt": "a\n" });
		h.push();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals, []);
		assert.equal(plan.how, "by-files");
		assert.match(plan.notes[0]!, /interleave on shared files/);
		assert.ok(plan.tree?.equal);
		assert.deepEqual(sh(h.o.main, "log", "--format=%s", `origin/main..${plan.tip}`).split("\n"), ["feat(b.x): two", "feat(a.x): one (and 1 more)", "root(alpha): mint the alpha effort", "root(hero): list the alpha effort's root"]);
		assert.equal(sh(h.o.main, "show", `${plan.tip}~1:README.md`), "1\n2\n3", "README goes with a.x, which changed it most");
		assert.equal(sh(h.o.main, "show", "--format=", "--name-only", plan.tip!), "b.txt");
	} finally {
		h.t.done();
	}
});

test("katy's quality reports on an effort branch are root(hero), never unclear and never a feat", () => {
	assert.equal(featLabel("root(hero): quality report 2026-11-27..2026-12-11"), "root(hero)");
	assert.equal(featLabel("katy(assess): quality report 2026-11-27..2026-12-11"), "root(hero)", "a report from before root(hero) too");
	const g = groupCommits([{ sha: "a", subject: "katy(assess): quality report x", files: ["kb/r.md", "KATY.md"] }, { sha: "b", subject: "root(hero): quality report y", files: ["kb/s.md", "KATY.md"] }]);
	assert.deepEqual([g.unclear.length, g.groups.map((x) => x.feat)], [0, ["root(hero)"]]);
	assert.match(featMessage(g.groups[0]!, { branch: "b", old: "0".repeat(40) }), /^root\(hero\): quality report x \(and 1 more\)\n/);
});

test("a commit touching KATY.md alone, whatever its subject, groups as katy: and compacts as `katy: <summary>`; KATY.md with other files stays with its feat", () => {
	const g = groupCommits([
		c("feat(chat.x): threads", "chat.txt", "KATY.md"),
		c("katy: say how to close an iteration", "KATY.md"),
		c("root(alpha): KATY.md rule", "KATY.md"),
		c("katy: not KATY.md alone", "chat.txt"),
		c("land(abcdef.chat.x): landed", "KATY.md"),
	]);
	assert.deepEqual(g.groups.map((x) => [x.feat, x.commits.map((y) => y.subject)]), [
		["chat.x", ["feat(chat.x): threads", "katy: not KATY.md alone", "land(abcdef.chat.x): landed"]],
		["katy:", ["katy: say how to close an iteration", "root(alpha): KATY.md rule"]],
	]);
	assert.equal(g.unclear.length, 0);
	assert.match(featMessage(g.groups[1]!, { branch: "b", old: "0".repeat(40) }), /^katy: say how to close an iteration \(and 1 more\)\n\n- say how to close an iteration\n- KATY\.md rule\n/);
});

test("planPush on a core without the functions, the check off: KATY.md-only changes compact into their own katy: commit touching KATY.md alone, by commits and by files", async () => {
	const h = await hero({ oldCore: true });
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("katy: a rule", { "KATY.md": "rule\n" });
		h.commit("root(alpha): the state", { "state.md": "state\n" });
		h.push();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals, []);
		assert.deepEqual(sh(h.o.main, "log", "--format=%s", `origin/main..${plan.tip}`).split("\n"), ["katy: a rule", "feat(chat.x): threads", "root(alpha): the state (and 1 more)", "root(hero): list the alpha effort's root"]);
		assert.equal(sh(h.o.main, "show", "--format=", "--name-only", plan.tip!), "KATY.md");

		// A feat's commit changed KATY.md too and the feats interleave: by files, KATY.md still goes in the katy: commit.
		h.commit("feat(chat.x): more", { "chat.txt": "threads\nmore\n", "KATY.md": "rule\nmore\n" });
		h.commit("katy: another rule", { "KATY.md": "rule\nmore\nanother\n" });
		h.commit("feat(chat.x): and more", { "chat.txt": "threads\nmore\nand more\n", "KATY.md": "rule\nmore\nanother\nand more\n" });
		h.push();
		const by = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(by.refusals, []);
		assert.equal(by.how, "by-files");
		const katy = by.buckets.find((b) => b.bucket === "katy")!;
		assert.equal(sh(h.o.main, "show", "--format=", "--name-only", katy.sha!), "KATY.md");
		assert.match(katy.message, /^katy: a rule \(and 1 more\)\n/);
		assert.equal(sh(h.o.main, "show", `${by.tip}:KATY.md`), "rule\nmore\nanother\nand more");
	} finally {
		h.t.done();
	}
});

test("root(<scope>) commits group by their own scope and compact as root(<scope>), never folded into a feat of the same name", () => {
	assert.equal(featLabel("root(alpha): retire the alpha effort into bravo"), "root(alpha)");
	const only = groupCommits([{ sha: "a", subject: "root(alpha): retire the alpha effort into bravo", files: ["efforts/alpha/x.md", ".nosedive/config.yaml"] }]);
	assert.deepEqual([only.unclear.length, only.groups.map((x) => x.feat)], [0, ["root(alpha)"]]);
	assert.match(featMessage(only.groups[0]!, { branch: "b", old: "0".repeat(40) }), /^root\(alpha\): retire the alpha effort into bravo\n/);
	// A feat named like the effort and the effort's root commit stay two groups, two commits.
	const mixed = groupCommits([{ sha: "a", subject: "feat(alpha): a change", files: ["kb/a.md"] }, { sha: "b", subject: "root(alpha): its root", files: ["efforts/alpha/x.md"] }]);
	assert.deepEqual(mixed.groups.map((x) => [x.feat, x.commits.map((c) => c.sha)]), [["alpha", ["a"]], ["root(alpha)", ["b"]]]);
	assert.match(featMessage(mixed.groups[0]!, { branch: "b", old: "0".repeat(40) }), /^feat\(alpha\): a change\n/);
	assert.match(featMessage(mixed.groups[1]!, { branch: "b", old: "0".repeat(40) }), /^root\(alpha\): its root\n/);
});

test("planPush, the hero's check on: one commit per bucket on the trunk, in core's order, records' subjects dropped and their changes kept, the tree the rebased tip's; refs untouched", { skip: NO_SUBJECTS }, async () => {
	const h = await hero({ check: true });
	try {
		h.commit("root(hero): someone picked it up", { "kb/dive.md": "dive\n" });
		h.commit("misc: threads", { "chat.txt": "threads\n" });
		h.commit("misc: the ref", { "state.txt": "ref\n" });
		h.commit("root(hero): pass the turn", { "kb/dive.md": "dive\nturn\n" });
		h.commit("misc: Esc undoes", { "chat.txt": "threads\nesc\n" });
		h.commit("land(abcdef.chat.x): someone landed it");
		h.push();
		// The trunk moved on meanwhile: the compaction rebases onto it.
		const m = join(h.t.root, "m-trunk");
		sh(h.t.root, "clone", "-q", h.t.remote, m);
		writeFileSync(join(m, "trunk.txt"), "trunk\n");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "add", ".");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qm", "trunk work");
		sh(m, "push", "-q", "origin", "main");
		const before = h.remoteTip();
		const local = sh(h.o.main, "rev-parse", "alpha");

		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals, []);
		assert.equal(plan.commits, 8, "the effort's two mint commits, 5 commits and a record");
		assert.equal(plan.records, 1);
		assert.deepEqual(plan.subjects && [plan.subjects.mode, plan.subjects.commits], ["mechanical", 8], "the whole branch re-checked: every commit's subject against its files");
		assert.equal(plan.how, "by-buckets");
		assert.deepEqual(plan.buckets.map((b) => [b.bucket, b.files]), [
			["root(hero)", [".nosedive/config.yaml", "kb/dive.md"]],
			["root(alpha)", [plan.buckets[1]!.files[0]!]],
			["misc", ["chat.txt", "state.txt"]],
		]);
		assert.match(plan.buckets[1]!.files[0]!, /^efforts\/alpha\/[0-9a-f-]{36}\.md$/);
		assert.ok(plan.tree?.equal);
		assert.deepEqual(subjectsOf(h.o.main, `origin/main..${plan.tip}`), ["root(hero): update 2 files", "root(alpha): mint the alpha effort", "misc: update 2 files"]);
		assert.equal(sh(h.o.main, "rev-parse", `${plan.tip}~3`), sh(h.o.main, "rev-parse", "origin/main"), "on the trunk's new tip");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:trunk.txt`), "trunk");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:kb/dive.md`), "dive\nturn", "the records' changes are kept");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:chat.txt`), "threads\nesc", "a file several commits touched lands once, with its end state");
		// The body lists every commit that fed the bucket, oldest first, with its short hash from before the compaction.
		const misc = sh(h.o.main, "log", "-1", "--format=%B", plan.tip!);
		const shas = sh(h.o.main, "log", "--reverse", "--format=%h %s", "--", "chat.txt", "state.txt").split("\n").filter((l) => !/trunk/.test(l));
		assert.equal(misc.trim(), ["misc: update 2 files", "", ...shas.map((l) => `${l.slice(0, l.indexOf(" ")).slice(0, 7)}${l.slice(l.indexOf(" "))}`)].join("\n"));
		const hero_ = sh(h.o.main, "log", "-1", "--format=%B", `${plan.tip}~2`);
		assert.match(hero_, /\n[0-9a-f]{7} root\(hero\): someone picked it up\n/, "every commit that fed it is listed in the body");
		assert.equal(h.remoteTip(), before, "nothing pushed");
		assert.equal(sh(h.o.main, "rev-parse", "alpha"), local, "no local ref moved");
		assert.equal(sh(h.o.main, "status", "--porcelain", "--untracked-files=no"), "", "no working tree touched");

		// The same range and tree give the same subjects and files; a gist given replaces the default.
		const again = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort, gists: { misc: "chat threads and the state ref" } });
		assert.deepEqual(again.buckets.map((b) => b.files), plan.buckets.map((b) => b.files));
		assert.deepEqual(again.buckets.map((b) => b.subject), ["root(hero): update 2 files", "root(alpha): mint the alpha effort", "misc: chat threads and the state ref"]);
		const wrong = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort, gists: { "feat(nope)": "x" } });
		assert.match(wrong.refusals.map((r) => r.why).join("\n"), /--gist names buckets this push writes no commit for: feat\(nope\); its buckets are root\(hero\), root\(alpha\), misc/);
	} finally {
		h.t.done();
	}
});

test("planPush, the hero's check on, splits a commit that spans buckets per file, orders feats by first appearance after the roots, cape buckets, agents then misc, and keeps the tree", { skip: NO_SUBJECTS }, async () => {
	const h = await hero({ check: true });
	try {
		assert.deepEqual(wornCapeRepos(h.o.main), [], "nothing worn yet");
		h.commit("root(hero): wear katy and link two feats", { [`kb/${HERO_ID}.md`]: heroRoot([FEAT_ONE, FEAT_TWO], [KATY_REPO]), [`kb/${FEAT_TWO}.md`]: doc(FEAT_TWO, "two") });
		assert.deepEqual(wornCapeRepos(h.o.main), [KATY_REPO]);
		assert.deepEqual(capeBuckets(h.o.main, String(TEST_CORE?.id)), [], "worn, but no build of it declares a bucket yet");
		// Feat two first appears before feat one; one mixed commit touches a feat's doc, KATY.md, an agent file, a script and a repo doc.
		h.commit("feat(two): shape it", { [`kb/${UNDER_TWO}.md`]: doc(UNDER_TWO, "under-two", { [FEAT_TWO]: "parent.feat" }) });
		h.commit("everything at once", { [`kb/${FEAT_ONE}.md`]: doc(FEAT_ONE, "one"), [`kb/${UNDER_ONE}.md`]: doc(UNDER_ONE, "under-one", { [FEAT_ONE]: "parent.feat" }), "KATY.md": "# Katy\n", "efforts/alpha/KATY.md": "# Alpha's Katy\n", "CLAUDE.md": "# Agents\n", "scripts/x.sh": "echo x\n", "README.md": "# Hero\n" }, "Signed-off-by: Test Pilot <test.pilot@example.com>");
		h.commit("seed: meta", { [`kb/${UNDER_TWO}.md`]: `${doc(UNDER_TWO, "under-two", { [FEAT_TWO]: "parent.feat" })}\nmore\n` }, "Signed-off-by: Other Pilot <other@example.com>", "Co-Authored-By: nosedive <nosedive@example.com>");
		h.push();
		// The worn cape's build, as core's seed records it in the (untracked) manifest.
		wearKaty(h.o.main);
		assert.deepEqual(capeBuckets(h.o.main, String(TEST_CORE?.id)), [{ file: "KATY.md", bucket: "katy", cape: "katy" }]);
		assert.deepEqual(capeBuckets(h.o.main, "another-core"), [], "a build for another core doesn't count");
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		// Those commits never passed the hook (they span buckets, or bookkeep): the re-check refuses the push, though the plan still shows the compaction.
		assert.deepEqual(plan.refusals.map((r) => r.step), ["subjects"]);
		assert.equal(plan.tip, null);
		assert.deepEqual(plan.buckets.map((b) => b.bucket), ["root(hero)", "root(alpha)", "feat(two)", "feat(one)", "katy", "agents", "misc"]);
		const by = Object.fromEntries(plan.buckets.map((b) => [b.bucket, b]));
		assert.deepEqual(by["root(hero)"]!.files, [".nosedive/config.yaml", "README.md", `kb/${HERO_ID}.md`]);
		assert.deepEqual(by["feat(two)"]!.files, [`kb/${FEAT_TWO}.md`, `kb/${UNDER_TWO}.md`]);
		assert.deepEqual(by["feat(one)"]!.files, [`kb/${FEAT_ONE}.md`, `kb/${UNDER_ONE}.md`]);
		assert.deepEqual(by.katy!.files, ["KATY.md", "efforts/alpha/KATY.md"], "a cape's file name is its bucket at any depth, before a root's folder");
		assert.deepEqual([by.agents!.files, by.misc!.files], [["CLAUDE.md"], ["scripts/x.sh"]]);
		// One non-bookkeeping commit fed it: its subject's gist; several: update <n> docs; the body lists them all.
		assert.deepEqual(plan.buckets.map((b) => b.subject), ["root(hero): update 3 files", "root(alpha): mint the alpha effort", "feat(two): update 2 docs", "feat(one): everything at once", "katy: everything at once", "agents: everything at once", "misc: everything at once"]);
		assert.deepEqual(by["feat(two)"]!.sources.map((s) => s.slice(8)), ["root(hero): wear katy and link two feats", "feat(two): shape it", "seed: meta"], "bookkeeping is listed, never the gist");
		// Sign-offs: the union of the source commits' lines; tool Co-Authored-By trailers dropped.
		assert.match(by["feat(two)"]!.message, /\n\nSigned-off-by: Other Pilot <other@example\.com>\n$/);
		assert.match(by.katy!.message, /\n\nSigned-off-by: Test Pilot <test\.pilot@example\.com>\n$/);
		assert.ok(!plan.buckets.some((b) => /Co-Authored-By/i.test(b.message)));
		for (const b of plan.buckets) assert.deepEqual(filesOf(h.o.main, b.sha!), [...b.files].sort(), `${b.subject} touches its bucket's files alone`);
		assert.ok(plan.tree?.equal);
		assert.equal(sh(h.o.main, "rev-parse", `${plan.buckets.at(-1)!.sha}^{tree}`), sh(h.o.main, "rev-parse", "origin/nosedive/effort/alpha^{tree}"), "the final tree is the branch's own");
		// Each compacted commit is one bucket at its own tree, as core's check reads it.
		const core = coreSubjects()!;
		for (const b of plan.buckets) assert.deepEqual([...new Set(core.lib.commitBuckets(h.o.main, b.sha!, capeBuckets(h.o.main, core.id)).files.map((f) => core.lib.bucketLabel(f.bucket)))], [b.bucket]);
	} finally {
		h.t.done();
	}
});

test("planPush refuses: a dive on deck, a dirty or ahead worktree, a landed dive not dropped; by feat (a core without the functions, the check off), an unlabelled commit no feat owns", async () => {
	const h = await hero({ oldCore: true });
	try {
		const dive = "01a25730-0000-7000-8000-000000000001";
		const feat = "01a25730-0000-7000-8000-000000000002";
		h.commit("feat(chat.x): mint", { [`kb/${feat}.md`]: `---\nkind: goal\nid: ${feat}\nname: chat.x\nlinks:\n  - kb/${dive}.md:\n      rel: landed.dive\n---\n` , [`kb/${dive}.md`]: "---\nkind: dive\n---\n" });
		h.commit("tidy by hand", { "loose.txt": "x\n" });
		h.push();
		// A feat worktree whose branch records to the effort's branch, then a dive on deck in it.
		const wt = join(h.o.main, ".nosedive", "local", "feats", "chat");
		sh(h.o.main, "worktree", "add", "-q", "-b", "chat-home", wt, "origin/nosedive/effort/alpha");
		sh(h.o.main, "branch", "-q", "--set-upstream-to", "origin/nosedive/effort/alpha", "chat-home");
		const token = diverToken(sh(wt, "rev-parse", "--show-toplevel"), "chat-home", EMAIL);
		sh(wt, "switch", "-q", "-c", `nosedive-${token}-${dive}`);
		writeFileSync(join(h.o.main, "chat.txt"), "dirty");
		sh(h.o.main, "add", "chat.txt");
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		const why = plan.refusals.map((r) => `${r.step}: ${r.why} [${(r.items ?? []).join("; ")}]`);
		assert.ok(why.some((w) => /^check: a dive is on deck recording to nosedive\/effort\/alpha/.test(w) && w.includes(dive)), why.join("\n"));
		assert.ok(why.some((w) => /^check: uncommitted changes/.test(w) && w.includes(h.o.main)), why.join("\n"));
		assert.ok(why.some((w) => /^condense: landed dives not yet dropped: drop them first \(katy condenses\)/.test(w) && w.includes(dive)), why.join("\n"));
		assert.ok(why.some((w) => /^compact: commits with no feat label/.test(w) && w.includes("tidy by hand")), why.join("\n"));
		assert.equal(plan.tip, null);

		// Unpushed commits in a worktree recording to the branch: refused too.
		sh(h.o.main, "reset", "-q", "--hard");
		sh(wt, "switch", "-q", "chat-home");
		writeFileSync(join(wt, "w.txt"), "w");
		sh(wt, "add", ".");
		sh(wt, "commit", "-qm", "feat(chat.x): local only");
		const again = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.ok(again.refusals.some((r) => /a worktree holds commits origin\/nosedive\/effort\/alpha lacks/.test(r.why) && r.items!.some((i) => i.includes(wt))));
	} finally {
		h.t.done();
	}
});

test("divesAt: landed and packed dives whose docs the tree still holds; a dropped one isn't listed", async () => {
	const h = await hero();
	try {
		const ids = ["01a25730-0000-7000-8000-00000000000a", "01a25730-0000-7000-8000-00000000000b", "01a25730-0000-7000-8000-00000000000c"];
		h.commit("feat(chat.x): dives", { "kb/feat.md": `---\nlinks:\n  - kb/${ids[0]}.md:\n      rel: landed.dive\n  - kb/${ids[1]}.md:\n      rel: packed.dive\n  - kb/${ids[2]}.md:\n      rel: landed.dive\n---\n`, [`kb/${ids[0]}.md`]: "a", [`kb/${ids[1]}.md`]: "b" });
		assert.deepEqual(await divesAt(h.o.main, "HEAD"), { landed: [ids[0]], packed: [ids[1]] });
	} finally {
		h.t.done();
	}
});

test("divesAt and planPush: dives in an effort root's folder (efforts/<name>/) count as kb/'s do, legacy and work alike", async () => {
	const h = await hero();
	try {
		const id = (n: string) => `01a25730-0000-7000-8000-0000000000${n}`;
		const work = (outcome?: string) => `---\nkind: dive\n${outcome ? `meta:\n  outcome: ${outcome}\n` : ""}---\n`;
		h.commit("feat(chat.x): dives", {
			// work's dives: kind: dive, by meta.outcome.
			[`kb/${id("0a")}.md`]: work("landed"),
			[`efforts/alpha/${id("0b")}.md`]: work("landed"),
			[`efforts/alpha/${id("0c")}.md`]: work(),
			// legacy's dives: by the landed.dive / packed.dive links a feat holds, the feat in either place.
			[`efforts/alpha/${id("f1")}.md`]: `---\nkind: goal\nlinks:\n  - efforts/alpha/${id("1a")}.md:\n      rel: landed.dive\n  - kb/${id("1b")}.md:\n      rel: packed.dive\n---\n`,
			[`kb/${id("f2")}.md`]: `---\nkind: goal\nlinks:\n  - efforts/alpha/${id("1c")}.md:\n      rel: packed.dive\n---\n`,
			[`efforts/alpha/${id("1a")}.md`]: "a",
			[`kb/${id("1b")}.md`]: "b",
			[`efforts/alpha/${id("1c")}.md`]: "c",
		});
		assert.deepEqual(await divesAt(h.o.main, "HEAD"), { landed: [id("0a"), id("0b"), id("1a")], packed: [id("0c"), id("1b"), id("1c")] });
		h.push();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		const condense = plan.refusals.filter((r) => r.step === "condense");
		assert.deepEqual(condense.map((r) => r.items), [[id("0a"), id("0b"), id("1a")], [id("0c"), id("1b"), id("1c")]]);
		assert.deepEqual(plan.packed, [id("0c"), id("1b"), id("1c")]);
	} finally {
		h.t.done();
	}
});

test("planPush: an open dive the trunk already holds is refused only when the branch changed its doc, in an effort's folder too and whichever copy changed", async () => {
	const h = await hero();
	try {
		const id = (n: string) => `01a25730-0000-7000-8000-0000000000${n}`;
		const open = "---\nkind: dive\n---\n";
		// On the trunk already: x unchanged, y and z changed on the branch; z has a copy in kb/ and in efforts/alpha/.
		h.commit("feat(chat.x): dives", { [`efforts/alpha/${id("2a")}.md`]: open, [`efforts/alpha/${id("2b")}.md`]: open, [`kb/${id("2c")}.md`]: open, [`efforts/alpha/${id("2c")}.md`]: open });
		sh(h.o.main, "push", "-q", "origin", "HEAD:refs/heads/main");
		h.commit("feat(chat.x): pack two", { [`efforts/alpha/${id("2b")}.md`]: `${open}\n## Pack\n`, [`efforts/alpha/${id("2c")}.md`]: `${open}\n## Pack\n` });
		h.push();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.packed, [id("2b"), id("2c")]);
	} finally {
		h.t.done();
	}
});

/** Whether a katy:push answer (or refusal) says a push command for someone to run. */
const printsPush = (answer: unknown) => /\bgit\s+(?:-C\s+\S+\s+)?push\b|--force-with-lease/.test(JSON.stringify(answer));

test("katy:push (by feat, on a core without the functions): --dry-run plans and changes nothing; with no word it refuses; on the pilot's word it pushes itself, then describes the PR and realigns; it prints no push command", async () => {
	const h = await hero({ oldCore: true });
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("jump(abcdef.chat.x): picked");
		h.commit("feat(state.x): the ref", { "state.txt": "ref\n" });
		h.push();
		const wt = join(h.o.main, ".nosedive", "local", "feats", "state");
		sh(h.o.main, "worktree", "add", "-q", "--track", "-b", "state-home", wt, "origin/nosedive/effort/alpha");
		const before = h.remoteTip();
		const host = fakeHost();
		const env = { cwd: h.o.main, run: host.run };

		const dry = await runCommand("push", { "dry-run": true }, env);
		const steps = dry.steps as Record<string, any>[];
		assert.deepEqual(steps.map((s) => s.step), ["check", "condense", "subjects", "compact"]);
		const compact = steps[3]!;
		assert.deepEqual([compact.commits, compact.records, compact.into, compact.tree.equal, compact.how], [5, 1, 4, true, "by-commits"]);
		assert.deepEqual([steps[2]!.ok, steps[2]!.mode], [true, "off"], "the hero's check off: nothing re-checked");
		assert.deepEqual(compact.buckets.map((b: { subject: string; files: string[]; sources: string[] }) => [b.subject, b.files.length, b.sources.length]), [["root(hero): list the alpha effort's root", 1, 1], ["root(alpha): mint the alpha effort", 1, 1], ["feat(chat.x): threads", 1, 2], ["feat(state.x): the ref", 1, 1]]);
		assert.deepEqual(compact.buckets[2].sources.map((s: string) => s.slice(8)), ["feat(chat.x): threads", "jump(abcdef.chat.x): picked"]);
		assert.equal(dry.dryRun, true);
		assert.ok(!existsSync(pendingFile(h.o.main)), "a dry run keeps nothing");
		assert.equal(h.remoteTip(), before);
		assert.ok(!printsPush(dry), JSON.stringify(dry));

		// No word: planned, refused, nothing pushed.
		const bare = await runCommand("push", {}, env).catch((e: { code: string; message: string; details: unknown }) => e);
		assert.equal((bare as { code: string }).code, "no-word");
		assert.match((bare as { message: string }).message, /only on the pilot's word: run again with --request <thread>/);
		assert.equal(h.remoteTip(), before, "no word, no push");
		assert.ok(!printsPush(bare), JSON.stringify(bare));
		// A word that isn't a Push request, or names another effort: refused too.
		const other = await h.word("bravo");
		const wrong = await runCommand("push", { request: other }, env).catch((e: { code: string; message: string }) => e);
		assert.deepEqual([(wrong as { code: string }).code, /asks for bravo, not alpha/.test((wrong as { message: string }).message)], ["no-word", true]);
		const none = await runCommand("push", { request: "01a2a500-0000-7000-8000-00000000dead" }, env).catch((e: { code: string; message: string }) => e);
		assert.match((none as { message: string }).message, /holds no request or answer/);

		const word = await h.word();
		const run = await runCommand("push", { request: word }, env);
		const done = run.steps as Record<string, any>[];
		assert.deepEqual(done.map((s) => s.step), ["check", "condense", "subjects", "compact", "push", "pushed", "realign", "describe"]);
		const tip = done[4]!.to as string;
		assert.deepEqual([done[4]!.ok, done[4]!.from, done[4]!.word], [true, before, word]);
		assert.equal(h.remoteTip(), tip, "katy pushed the compacted tip itself");
		assert.equal(done[7]!.pr.action, "created", "the PR is ensured on the new tip");
		assert.equal(host.prs[0]!.branch, "nosedive/effort/alpha");
		const moved = done[6]!.worktrees as { path: string; result: string }[];
		assert.deepEqual(moved.map((w) => [w.path, w.result]).sort(), [[h.o.main, "reset"], [wt, "reset"]].sort(), "realigned before the PR is described");
		assert.equal(sh(h.o.main, "rev-parse", "HEAD^"), tip, "the hero-pr commit lands on the new tip");
		assert.equal(sh(wt, "rev-parse", "HEAD"), tip);
		assert.ok(!existsSync(pendingFile(h.o.main)));
		assert.ok(!printsPush(run), JSON.stringify(run));
		// The word is spent: it authorizes no second push.
		assert.deepEqual(JSON.parse(readFileSync(wordsFile(h.o.main), "utf8")), [word]);
		sh(h.o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/effort/alpha");
		const spent = await runCommand("push", { request: word }, env).catch((e: { code: string; message: string }) => e);
		assert.deepEqual([(spent as { code: string }).code, /was spent by an earlier push/.test((spent as { message: string }).message)], ["no-word", true]);
	} finally {
		h.t.done();
	}
});

test("katy:push's lease push runs the pre-push hook: a refusing hook stops it with its words, nothing pushed and the word unspent; a passing one runs and the push goes", async () => {
	const h = await hero();
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.push();
		const before = h.remoteTip();
		const env = { cwd: h.o.main, run: fakeHost().run };
		const hooks = sh(h.o.main, "rev-parse", "--git-path", "hooks");
		const hook = join(h.o.main, hooks, "pre-push");
		mkdirSync(join(hook, ".."), { recursive: true });
		writeFileSync(hook, "#!/bin/sh\necho \"push to $2 blocked by the test cape's pre-push gate no-way: not today\" >&2\nexit 1\n", { mode: 0o755 });
		const word = await h.word();
		const refused = await runCommand("push", { request: word }, env).catch((e: { code: string; message: string; details: { steps: Record<string, any>[] } }) => e);
		const r = refused as { code: string; message: string; details: { steps: Record<string, any>[] } };
		assert.equal(r.code, "not-pushed");
		const pushStep = r.details.steps.find((s) => s.step === "push")!;
		assert.equal(pushStep.ok, false);
		assert.match(pushStep.output, /blocked by the test cape's pre-push gate no-way: not today/, "the hook's words, verbatim");
		assert.equal(h.remoteTip(), before, "a refusing hook pushes nothing");
		assert.ok(!existsSync(wordsFile(h.o.main)), "a push that didn't go spends no word");
		assert.ok(!printsPush(refused), JSON.stringify(refused));

		const marker = join(h.o.main, ".git", "hook-ran");
		writeFileSync(hook, `#!/bin/sh\ncat > /dev/null\necho ran > "${marker.replace(/\\/g, "/")}"\nexit 0\n`, { mode: 0o755 });
		const ok = await runCommand("push", { request: word }, env);
		assert.equal(ok.step, "done");
		assert.ok(existsSync(marker), "the hook ran: never --no-verify");
		assert.notEqual(h.remoteTip(), before);
	} finally {
		h.t.done();
	}
});

test("the whole-branch re-check: with the hero's check on, compacted history passes core's check, and a commit pushed past the hook stops katy:push and pr --ensure, named with the subject it needs", { skip: NO_SUBJECTS }, async () => {
	const h = await hero({ check: true });
	try {
		h.commit("misc: threads", { "chat.txt": "threads\n" });
		h.push();
		const host = fakeHost();
		const env = { cwd: h.o.main, run: host.run };
		assert.equal((await runCommand("push", { request: await h.word() }, env)).step, "done");
		h.push(); // the PR's hero-pr record, root(alpha), on the compacted tip
		const clean = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(clean.refusals, [], "katy's compacted commits pass the mechanical check");
		assert.equal(clean.subjects?.mode, "mechanical");
		const passed = await recheck(h.o.main, { base: "origin/main", head: clean.tip!, branch: h.effort.branch });
		assert.deepEqual([passed.ok, passed.mode, passed.refusals], [true, "mechanical", []], "and so does a fresh compaction");

		// A commit pushed with --no-verify (here: no hook at all) under a subject its files don't take.
		const bad = h.commit("feat(chat.x): more threads", { "chat.txt": "threads\nmore\n" });
		h.push();
		const before = h.remoteTip();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		const refusal = plan.refusals.find((r) => r.step === "subjects")!;
		assert.ok(refusal, plan.refusals.map((r) => r.why).join("\n"));
		assert.match(refusal.why, /holds commits core's commit-subjects check refuses \(pushed with --no-verify\?\)/);
		assert.equal(refusal.items!.length, 1);
		assert.match(refusal.items![0]!, new RegExp(`${bad.slice(0, 7)}[0-9a-f]* "feat\\(chat\\.x\\): more threads" should be "misc: \\.\\.\\." \\(touches chat\\.txt\\)`));
		assert.equal(plan.tip, null);
		const cli = await runCommand("push", { request: await h.word() }, env).catch((e: { code: string; details: { steps: Record<string, any>[] } }) => e);
		const steps = (cli as { details: { steps: Record<string, any>[] } }).details.steps;
		assert.deepEqual(steps.find((s) => s.step === "subjects")!.ok, false);
		assert.equal(h.remoteTip(), before, "nothing pushed");
		// Describing the PR: refused the same way, naming the commit.
		const ensured = await runCommand("pr", { ensure: true }, env).catch((e: { message: string }) => e);
		assert.match(JSON.stringify(ensured), new RegExp(`${bad.slice(0, 7)}`));
		assert.match(JSON.stringify(ensured), /pushed with --no-verify/);
	} finally {
		h.t.done();
	}
});

test("with the hero's check on and no commit-subjects functions in the running core, katy:push and pr --ensure refuse saying to update nosedive, and push nothing", async () => {
	const h = await hero({ check: true });
	try {
		h.commit("misc: threads", { "chat.txt": "threads\n" });
		h.push();
		const before = h.remoteTip();
		useCore(OLD_CORE);
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals.map((r) => [r.step, r.why]), [["subjects", CORE_TOO_OLD]]);
		assert.match(CORE_TOO_OLD, /^this hero turns on commit-subjects; update nosedive/);
		assert.equal(plan.tip, null);
		const env = { cwd: h.o.main, run: fakeHost().run };
		const cli = await runCommand("push", { request: await h.word() }, env).catch((e: { message: string }) => e);
		assert.match((cli as { message: string }).message, /this hero turns on commit-subjects; update nosedive/);
		assert.equal(h.remoteTip(), before, "nothing pushed");
		const ensured = await runCommand("pr", { ensure: true }, env).catch((e: { message: string }) => e);
		assert.match(JSON.stringify(ensured), /this hero turns on commit-subjects; update nosedive/);
	} finally {
		useCore(TEST_CORE);
		h.t.done();
	}
});

test("katy:push refuses in main mode, with the refusal in details", async () => {
	const t = team(1);
	try {
		const e = await runCommand("push", { "dry-run": true }, { cwd: t.machines[0]!.main }).catch((x: unknown) => x as { message: string; code: string; details: { steps: { refusals: { why: string }[] }[] } });
		assert.equal((e as { code: string }).code, "refused");
		assert.match((e as { details: { steps: { refusals: { why: string }[] }[] } }).details.steps[0]!.refusals[0]!.why, /hero mode/);
	} finally {
		t.done();
	}
});

test("katy:push refuses while a dive packed on the branch is open: its ref was cut from the history the push rewrites", async () => {
	const h = await hero();
	try {
		const dive = "01a25730-0000-7000-8000-0000000000aa";
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("feat(chat.x): plan a dive", { [`kb/${dive}.md`]: `---\nkind: dive\nid: ${dive}\nname: 0000aa.chat.x\nmeta:\n  feat: x\n  packer: ${EMAIL}\n---\n` });
		h.commit("pack(0000aa.chat.x): put it down", { [`kb/${dive}.md`]: `---\nkind: dive\nid: ${dive}\nname: 0000aa.chat.x\nmeta:\n  feat: x\n  packer: ${EMAIL}\n---\n\n## Pack\n` });
		h.push();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		const refusal = plan.refusals.find((r) => r.step === "condense" && /open dives recorded on nosedive\/effort\/alpha/.test(r.why));
		assert.ok(refusal, plan.refusals.map((r) => r.why).join("\n"));
		assert.deepEqual(refusal.items, [dive]);
		assert.equal(plan.tip, null);
		assert.deepEqual(plan.packed, [dive]);
		// katy:push's condense step: the open dive is packed, never reported as landed.
		const cli = await runCommand("push", { "dry-run": true }, { cwd: h.o.main }).catch((e: { details: { steps: Record<string, any>[] } }) => e);
		const condense = (cli as { details: { steps: Record<string, any>[] } }).details.steps.find((x) => x.step === "condense")!;
		assert.deepEqual([condense.ok, condense.landed, condense.packed], [false, [], [dive]]);
		// Landed (and dropped once condensed): no longer open, so the push may go.
		h.commit("land(0000aa.chat.x): landed", { [`kb/${dive}.md`]: `---\nkind: dive\nid: ${dive}\nname: 0000aa.chat.x\nmeta:\n  feat: x\n  outcome: landed\n---\n` });
		h.push();
		const landed = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.ok(landed.refusals.some((r) => /landed dives not yet dropped/.test(r.why)), "a landed dive is condensed first");
		h.commit("feat(chat.x): drop its landed dive 0000aa", { [`kb/${dive}.md`]: null });
		h.push();
		const clean = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(clean.refusals, []);
		assert.ok(clean.tip);
	} finally {
		h.t.done();
	}
});

test("realign skips a worktree with commits the old tip lacks, and one with uncommitted changes", async () => {
	const h = await hero();
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.push();
		const old = sh(h.o.main, "rev-parse", "HEAD");
		sh(h.o.main, "branch", "-q", "--set-upstream-to", "origin/nosedive/effort/alpha", "alpha");
		const tip = sh(h.o.main, "commit-tree", `${old}^{tree}`, "-p", "origin/main", "-m", "compacted");
		writeFileSync(join(h.o.main, "chat.txt"), "dirty");
		const r = await realign(h.o.main, "nosedive/effort/alpha", old, tip);
		assert.deepEqual(r.map((x) => [x.result, x.why]), [["skipped", "uncommitted changes"]]);
		sh(h.o.main, "checkout", "--", "chat.txt");
		h.commit("feat(chat.x): local", { "l.txt": "l" });
		const r2 = await realign(h.o.main, "nosedive/effort/alpha", old, tip);
		assert.equal(r2[0]!.result, "skipped");
		assert.match(r2[0]!.why!, /holds commits the old tip lacks: git -C .* rebase --onto/);
	} finally {
		h.t.done();
	}
});

test("planPush by feat (a core without the functions, the check off) never drops work resolved in a merge commit: on the trunk's tip the compacted tree must be the branch's own; off it, a range with merges is refused (moot on katy#29)", async () => {
	const h = await hero({ oldCore: true });
	try {
		h.commit("feat(a.x): call the old name", { "caller.txt": "calls old\n" });
		h.push();
		// The trunk renames what the caller calls.
		const m = join(h.t.root, "m-trunk");
		sh(h.t.root, "clone", "-q", h.t.remote, m);
		writeFileSync(join(m, "lib.txt"), "fn new\n");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "add", ".");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qm", "rename old to new");
		sh(m, "push", "-q", "origin", "main");
		sh(h.o.main, "fetch", "-q", "origin");
		// The merge brings the rename in and updates the caller, an edit only the merge commit holds.
		sh(h.o.main, "merge", "-q", "--no-commit", "origin/main");
		writeFileSync(join(h.o.main, "caller.txt"), "calls new\n");
		sh(h.o.main, "add", "-A");
		sh(h.o.main, "commit", "-q", "-m", "Merge main: callers follow the rename");
		h.push();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		if (plan.tip) assert.equal(sh(h.o.main, "show", `${plan.tip}:caller.txt`), "calls new", "the merge's edit is kept");
		else assert.ok(plan.refusals.some((r) => /isn't the branch's own tree/.test(r.why)), plan.refusals.map((r) => r.why).join("\n"));
		assert.equal(plan.tree?.equal, false, "the compacted tree is checked against the branch's tree, which holds the merge's edit");

		// The trunk moves on again: the branch isn't on its tip, and its range holds a merge: refused, never replayed past it.
		writeFileSync(join(m, "other.txt"), "x\n");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "add", ".");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qm", "more trunk");
		sh(m, "push", "-q", "origin", "main");
		const off = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.equal(off.tip, null);
		assert.ok(off.refusals.some((r) => /merge commits .* bring origin\/main in/.test(r.why)), off.refusals.map((r) => r.why).join("\n"));
	} finally {
		h.t.done();
	}
});

test("a helper on another pilot's effort: katy:push, pr --ensure and pr --attach are its pilot's (code helper); dry runs still plan; nothing moves", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	try {
		const o = t.machines[0]!;
		await createEffort(o, "shaping", { pilot: "pilot-b" });
		await switchEffort(o, "shaping");
		const tip = sh(o.main, "rev-parse", "HEAD");
		const remote = sh(o.main, "ls-remote", "origin", "refs/heads/nosedive/effort/shaping");
		const env = { cwd: o.main };
		const refused = (name: string, params: Record<string, unknown>) => runCommand(name, params, env).then(() => "ok", (e: { code?: string; message?: string }) => `${e.code}: ${e.message}`);
		for (const [name, params, what] of [["push", {}, "katy:push compacts and force-pushes its branch"], ["pr", { ensure: true }, "katy:pr --ensure writes its PR's title and description"], ["pr", { attach: "7" }, "katy:pr --attach writes its root's hero-pr"]] as const) {
			const got = await refused(name, params);
			assert.ok(got.startsWith(`helper: You're helping on shaping; its lead pilot-b does this (${what}`), `${name} ${JSON.stringify(params)}: ${got}`);
			assert.match(got, /ask pilot-b to run it\.$/);
		}
		// A dry run only plans: it gets past the helper gate.
		assert.doesNotMatch(await refused("push", { "dry-run": true }), /^helper: /);
		assert.doesNotMatch(await refused("pr", { ensure: true, "dry-run": true }), /^helper: /);
		assert.equal(existsSync(pendingFile(o.main)), false, "no pending push written");
		assert.equal(sh(o.main, "rev-parse", "HEAD"), tip);
		assert.equal(sh(o.main, "ls-remote", "origin", "refs/heads/nosedive/effort/shaping"), remote, "the effort's branch on origin is untouched");
		// Its own pilot's effort: no helper gate.
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		assert.doesNotMatch(await refused("push", {}), /^helper: /);
	} finally {
		t.done();
	}
});
