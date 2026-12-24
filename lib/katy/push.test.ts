import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, diverToken, switchEffort } from "./efforts.ts";
import { divesAt, gistOf, isBookkeeping, isRecordCommit, pendingFile, planPush, realign, wordsFile } from "./push.ts";
import { capeBuckets, CORE_TOO_OLD, coreSubjects, recheck, useCore, wornCapeRepos } from "./subjects.ts";
import { TEST_CORE } from "./test-core.ts";
import { EMAIL, fakeHost, HERO_ID, PILOT, sh, team } from "./test-team.ts";

// Ported from an earlier bridge cape's --push tests. Every remote is a temp bare repo: never origin, never a real
// branch, and every hero a scratch one. katy:push runs its lease push itself, against that temp remote only; gh is a fake.
// The classifier and the check are core's, from the built core the tests load (lib/katy/test-core.ts).

test("isRecordCommit, isBookkeeping and gistOf: nosedive's records, bookkeeping subjects, a subject's gist", () => {
	for (const s of ["jump(a.b): x", "land(a.b): x", "pack(a.b): x", "bail(a.b): x", "feat(abcdef.x): pass turn"]) assert.ok(isRecordCommit(s), s);
	for (const s of ["feat(x): crud meta", "feat(x): a pass turnstile", "seed: render"]) assert.ok(!isRecordCommit(s), s);
	for (const s of ["crud: meta", "seed: render", "pass: turn", "crud(x): meta", "feat(x): crud meta", "feat(x): drop its landed dive 0000aa"]) assert.ok(isBookkeeping(s), s);
	for (const s of ["feat(x): threads", "misc: a script", "passing: x"]) assert.ok(!isBookkeeping(s), s);
	assert.deepEqual(["feat(chat.x): threads", "root(hero): wear katy", "misc: a script", "katy: a rule", "a plain subject"].map(gistOf), ["threads", "wear katy", "a script", "a rule", "a plain subject"]);
});

/** A hero on a GitHub origin (rewritten to the bare remote) whose effort `alpha` (branch nosedive/effort/alpha, checked out as `alpha`) holds feat commits and records. */
async function hero() {
	const t = team(1, "git@github.com:o/hero.git");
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

test("the tests run with a core that has the commit-subjects functions", () => {
	assert.ok(TEST_CORE, "nosedive-core is built next to this checkout (npm run core-types), or NOSEDIVE_CORE_DIR names one");
	assert.ok(coreSubjects(), CORE_TOO_OLD);
});

test("planPush: one commit per bucket on the trunk, in core's order, records' subjects dropped and their changes kept, the tree the rebased tip's; refs untouched", async () => {
	const h = await hero();
	try {
		h.commit("jump(abcdef.chat.x): someone picked it up", { "kb/dive.md": "dive\n" });
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("feat(state.x): the ref", { "state.txt": "ref\n" });
		h.commit("feat(abcdef.chat.x): pass turn", { "kb/dive.md": "dive\nturn\n" });
		h.commit("feat(chat.x): Esc undoes", { "chat.txt": "threads\nesc\n" });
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
		assert.equal(plan.commits, 8, "the effort's two mint commits, 3 feat commits and 3 records");
		assert.equal(plan.records, 3);
		assert.deepEqual(plan.subjects && [plan.subjects.mode, plan.subjects.commits], ["crud", 8], "the whole branch re-checked, the hero's check off: crud: subjects only");
		assert.deepEqual(plan.buckets.map((b) => [b.bucket, b.files]), [
			["root(hero)", [".nosedive/config.yaml", "kb/dive.md"]],
			["root(alpha)", [plan.buckets[1]!.files[0]!]],
			["misc", ["chat.txt", "state.txt"]],
		]);
		assert.match(plan.buckets[1]!.files[0]!, /^efforts\/alpha\/[0-9a-f-]{36}\.md$/);
		assert.ok(plan.tree?.equal);
		assert.deepEqual(subjectsOf(h.o.main, `origin/main..${plan.tip}`), ["root(hero): list the alpha effort's root", "root(alpha): mint the alpha effort", "misc: update 2 files"]);
		assert.equal(sh(h.o.main, "rev-parse", `${plan.tip}~3`), sh(h.o.main, "rev-parse", "origin/main"), "on the trunk's new tip");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:trunk.txt`), "trunk");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:kb/dive.md`), "dive\nturn", "the records' changes are kept");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:chat.txt`), "threads\nesc", "a file several commits touched lands once, with its end state");
		// The body lists every commit that fed the bucket, oldest first, with its short hash from before the compaction.
		const misc = sh(h.o.main, "log", "-1", "--format=%B", plan.tip!);
		const shas = sh(h.o.main, "log", "--reverse", "--format=%h %s", "--", "chat.txt", "state.txt").split("\n").filter((l) => !/trunk/.test(l));
		assert.equal(misc.trim(), ["misc: update 2 files", "", ...shas.map((l) => `${l.slice(0, l.indexOf(" ")).slice(0, 7)}${l.slice(l.indexOf(" "))}`)].join("\n"));
		const hero_ = sh(h.o.main, "log", "-1", "--format=%B", `${plan.tip}~2`);
		assert.match(hero_, /\n[0-9a-f]{7} jump\(abcdef\.chat\.x\): someone picked it up\n/, "records are listed in the body, though never the gist");
		assert.equal(h.remoteTip(), before, "nothing pushed");
		assert.equal(sh(h.o.main, "rev-parse", "alpha"), local, "no local ref moved");
		assert.equal(sh(h.o.main, "status", "--porcelain", "--untracked-files=no"), "", "no working tree touched");

		// The same range and tree give the same subjects and files; a gist given replaces the default.
		const again = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort, gists: { misc: "chat threads and the state ref" } });
		assert.deepEqual(again.buckets.map((b) => b.files), plan.buckets.map((b) => b.files));
		assert.deepEqual(again.buckets.map((b) => b.subject), ["root(hero): list the alpha effort's root", "root(alpha): mint the alpha effort", "misc: chat threads and the state ref"]);
		const wrong = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort, gists: { "feat(nope)": "x" } });
		assert.match(wrong.refusals.map((r) => r.why).join("\n"), /--gist names buckets this push writes no commit for: feat\(nope\); its buckets are root\(hero\), root\(alpha\), misc/);
	} finally {
		h.t.done();
	}
});

test("planPush splits a commit that spans buckets per file, orders feats by first appearance after the roots, cape buckets, agents then misc, and keeps the tree", async () => {
	const h = await hero();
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
		assert.deepEqual(plan.refusals, []);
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
		assert.equal(sh(h.o.main, "rev-parse", `${plan.tip}^{tree}`), sh(h.o.main, "rev-parse", "origin/nosedive/effort/alpha^{tree}"), "the final tree is the branch's own");
		// Each compacted commit is one bucket at its own tree, as core's check reads it.
		const core = coreSubjects()!;
		for (const b of plan.buckets) assert.deepEqual([...new Set(core.lib.commitBuckets(h.o.main, b.sha!, capeBuckets(h.o.main, core.id)).files.map((f) => core.lib.bucketLabel(f.bucket)))], [b.bucket]);
	} finally {
		h.t.done();
	}
});

test("planPush refuses: a dive on deck, a dirty or ahead worktree, a landed dive not dropped; a plain subject is just misc now", async () => {
	const h = await hero();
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
		assert.ok(!why.some((w) => w.includes("tidy by hand")), "a commit no feat labels is no refusal: its files decide its bucket");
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

test("katy:push: --dry-run plans and changes nothing; with no word it refuses; on the pilot's word it pushes itself, then describes the PR and realigns; it prints no push command", async () => {
	const h = await hero();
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
		assert.deepEqual([compact.commits, compact.records, compact.into, compact.tree.equal], [5, 1, 3, true]);
		assert.deepEqual(compact.buckets.map((b: { subject: string; files: string[]; sources: string[] }) => [b.subject, b.files.length, b.sources.length]), [["root(hero): list the alpha effort's root", 1, 1], ["root(alpha): mint the alpha effort", 1, 1], ["misc: update 2 files", 2, 2]]);
		assert.deepEqual(compact.buckets[2].sources.map((s: string) => s.slice(8)), ["feat(chat.x): threads", "feat(state.x): the ref"]);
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

test("the whole-branch re-check: with the hero's check on, compacted history passes core's check, and a commit pushed past the hook stops katy:push and pr --ensure, named with the subject it needs", async () => {
	const h = await hero();
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.push();
		const host = fakeHost();
		const env = { cwd: h.o.main, run: host.run };
		await runCommand("push", { request: await h.word() }, env);
		// The hero turns the check on, in a commit of its own bucket (pushed plainly: these tests' clones run no hook).
		const config = readFileSync(join(h.o.main, ".nosedive", "config.yaml"), "utf8");
		h.commit("root(hero): check commit subjects", { ".nosedive/config.yaml": `${config}commit-subjects:\n  check: mechanical\n  branches: ["nosedive/*"]\n` });
		h.push();
		const clean = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(clean.refusals, [], "katy's compacted commits, and the config commit, pass the mechanical check");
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

test("with no commit-subjects functions in the running core, katy:push refuses saying so, and pushes nothing", async () => {
	const h = await hero();
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.push();
		useCore({ id: "an-old-core", named: {} });
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals.map((r) => [r.step, r.why]), [["subjects", CORE_TOO_OLD]]);
		assert.equal(plan.tip, null);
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

test("planPush never drops work resolved in a merge commit: on the trunk's tip the compacted tree must be the branch's own; off it, a range with merges is refused (moot on katy#29)", async () => {
	const h = await hero();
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
		assert.equal(plan.tree?.equal, true, "by buckets, each file at its end state: the branch's tree, the merge's edit included");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:caller.txt`), "calls new");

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
