import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, diverToken, switchEffort } from "./efforts.ts";
import { type Commit, divesAt, featLabel, featMessage, groupCommits, isRecordCommit, pendingFile, planPush, realign } from "./push.ts";
import { EMAIL, fakeHost, sh, team } from "./test-team.ts";

// Ported from an earlier bridge cape's --push tests. Every remote is a temp bare repo: never origin, never a real
// branch. No test runs the printed force push against anything but that temp remote; gh is a fake.

const c = (subject: string, ...files: string[]): Commit => ({ sha: Math.random().toString(16).slice(2).padEnd(40, "0"), subject, files });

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

/** A hero on a GitHub origin (rewritten to the bare remote) whose effort `alpha` (branch nosedive/katy/effort/alpha, checked out as `alpha`) holds feat commits and records. */
async function hero() {
	const t = team(1, "git@github.com:o/hero.git");
	const o = t.machines[0]!;
	await createEffort(o, "alpha");
	await switchEffort(o, "alpha");
	const commit = (subject: string, files: Record<string, string> = {}) => {
		for (const [f, text] of Object.entries(files)) {
			mkdirSync(join(o.main, f, ".."), { recursive: true });
			writeFileSync(join(o.main, f), text);
		}
		sh(o.main, "add", "-A");
		sh(o.main, "commit", "-q", "--allow-empty", "-m", subject);
		return sh(o.main, "rev-parse", "HEAD");
	};
	const push = () => sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/katy/effort/alpha");
	return { t, o, commit, push, effort: { name: "alpha", branch: "nosedive/katy/effort/alpha" } };
}

test("planPush: one commit per feat on the trunk, records dropped, tree equal to the rebased tip; refs untouched", async () => {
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
		sh(h.o.main, "push", "-q", "origin", "main:refs/heads/side");
		const m = join(h.t.root, "m-trunk");
		sh(h.t.root, "clone", "-q", h.t.remote, m);
		writeFileSync(join(m, "trunk.txt"), "trunk\n");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "add", ".");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qm", "trunk work");
		sh(m, "push", "-q", "origin", "main");
		const before = sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/katy/effort/alpha").split(/\s/)[0]!;
		const local = sh(h.o.main, "rev-parse", "alpha");

		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals, []);
		assert.equal(plan.commits, 7, "the effort's mint, 3 feat commits and 3 records");
		assert.equal(plan.records, 3);
		assert.equal(plan.how, "by-commits");
		assert.deepEqual(plan.feats.map((f) => [f.feat, f.commits, f.records]), [["alpha", 1, 0], ["chat.x", 5, 3], ["state.x", 1, 0]]);
		assert.ok(plan.tree?.equal);
		const subjects = sh(h.o.main, "log", "--format=%s", `origin/main..${plan.tip}`).split("\n");
		assert.deepEqual(subjects, ["feat(state.x): the ref", "feat(chat.x): threads (and 1 more)", "feat(alpha): mint the alpha effort"]);
		assert.equal(sh(h.o.main, "rev-parse", `${plan.tip}^^^`), sh(h.o.main, "rev-parse", "origin/main"), "on the trunk's new tip");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:trunk.txt`), "trunk");
		assert.equal(sh(h.o.main, "show", `${plan.tip}:kb/dive.md`), "dive\nturn", "the records' changes are kept");
		assert.equal(plan.command, `git -C ${h.o.main} push --force-with-lease=nosedive/katy/effort/alpha:${before} origin ${plan.tip}:refs/heads/nosedive/katy/effort/alpha`);
		assert.equal(sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/katy/effort/alpha").split(/\s/)[0], before, "nothing pushed");
		assert.equal(sh(h.o.main, "rev-parse", "alpha"), local, "no local ref moved");
		assert.equal(sh(h.o.main, "status", "--porcelain", "--untracked-files=no"), "", "no working tree touched");
	} finally {
		h.t.done();
	}
});

test("planPush: feats whose commits interleave on one file are rebuilt by files, still one commit each, same tree", async () => {
	const h = await hero();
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
		assert.deepEqual(sh(h.o.main, "log", "--format=%s", `origin/main..${plan.tip}`).split("\n"), ["feat(b.x): two", "feat(a.x): one (and 1 more)", "feat(alpha): mint the alpha effort"]);
		assert.equal(sh(h.o.main, "show", `${plan.tip}~1:README.md`), "1\n2\n3", "README goes with a.x, which changed it most");
		assert.equal(sh(h.o.main, "show", "--format=", "--name-only", plan.tip!), "b.txt");
	} finally {
		h.t.done();
	}
});

test("planPush refuses: a dive on deck, a dirty or ahead worktree, a landed dive not dropped, an unlabelled commit no feat owns", async () => {
	const h = await hero();
	try {
		const dive = "01a25730-0000-7000-8000-000000000001";
		const feat = "01a25730-0000-7000-8000-000000000002";
		h.commit("feat(chat.x): mint", { [`kb/${feat}.md`]: `---\nkind: goal\nid: ${feat}\nname: chat.x\nlinks:\n  - kb/${dive}.md:\n      rel: landed.dive\n---\n` , [`kb/${dive}.md`]: "---\nkind: dive\n---\n" });
		h.commit("tidy by hand", { "loose.txt": "x\n" });
		h.push();
		// A feat worktree whose branch records to the effort's branch, then a dive on deck in it.
		const wt = join(h.o.main, ".nosedive", "local", "feats", "chat");
		sh(h.o.main, "worktree", "add", "-q", "-b", "chat-home", wt, "origin/nosedive/katy/effort/alpha");
		sh(h.o.main, "branch", "-q", "--set-upstream-to", "origin/nosedive/katy/effort/alpha", "chat-home");
		const token = diverToken(sh(wt, "rev-parse", "--show-toplevel"), "chat-home", EMAIL);
		sh(wt, "switch", "-q", "-c", `nosedive-${token}-${dive}`);
		writeFileSync(join(h.o.main, "chat.txt"), "dirty");
		sh(h.o.main, "add", "chat.txt");
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		const why = plan.refusals.map((r) => `${r.step}: ${r.why} [${(r.items ?? []).join("; ")}]`);
		assert.ok(why.some((w) => /^check: a dive is on deck recording to nosedive\/katy\/effort\/alpha/.test(w) && w.includes(dive)), why.join("\n"));
		assert.ok(why.some((w) => /^check: uncommitted changes/.test(w) && w.includes(h.o.main)), why.join("\n"));
		assert.ok(why.some((w) => /^condense: landed dives not yet dropped: drop them first \(katy condenses\)/.test(w) && w.includes(dive)), why.join("\n"));
		assert.ok(why.some((w) => /^compact: commits with no feat label/.test(w) && w.includes("tidy by hand")), why.join("\n"));
		assert.equal(plan.command, null);

		// Unpushed commits in a worktree recording to the branch: refused too.
		sh(h.o.main, "reset", "-q", "--hard");
		sh(wt, "switch", "-q", "chat-home");
		writeFileSync(join(wt, "w.txt"), "w");
		sh(wt, "add", ".");
		sh(wt, "commit", "-qm", "feat(chat.x): local only");
		const again = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.ok(again.refusals.some((r) => /a worktree holds commits origin\/nosedive\/katy\/effort\/alpha lacks/.test(r.why) && r.items!.some((i) => i.includes(wt))));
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

test("katy:push: --dry-run plans and changes nothing; a run answers the push; once pushed, a rerun describes the PR and realigns", async () => {
	const h = await hero();
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("jump(abcdef.chat.x): picked");
		h.commit("feat(state.x): the ref", { "state.txt": "ref\n" });
		h.push();
		const wt = join(h.o.main, ".nosedive", "local", "feats", "state");
		sh(h.o.main, "worktree", "add", "-q", "--track", "-b", "state-home", wt, "origin/nosedive/katy/effort/alpha");
		const before = sh(h.o.main, "rev-parse", "origin/nosedive/katy/effort/alpha");
		const host = fakeHost();
		const env = { cwd: h.o.main, run: host.run };

		const dry = await runCommand("push", { "dry-run": true }, env);
		const steps = dry.steps as Record<string, any>[];
		assert.deepEqual(steps.map((s) => s.step), ["check", "condense", "compact"]);
		const compact = steps[2]!;
		assert.deepEqual([compact.commits, compact.records, compact.into, compact.tree.equal], [4, 1, 3, true]);
		assert.deepEqual(compact.feats.map((f: { subject: string; files: number }) => [f.subject, f.files]), [["feat(alpha): mint the alpha effort", 2], ["feat(chat.x): threads", 1], ["feat(state.x): the ref", 1]]);
		assert.equal(dry.dryRun, true);
		assert.ok(!existsSync(pendingFile(h.o.main)), "a dry run keeps nothing");

		const run = await runCommand("push", {}, env);
		const pending = JSON.parse(readFileSync(pendingFile(h.o.main), "utf8"));
		assert.equal(pending.old, before);
		assert.equal(sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/katy/effort/alpha").split(/\s/)[0], before, "katy:push never pushes itself");
		// a subagent runs the printed command with the pilot's word (here against the temp remote): one plain force push with a lease, literal values.
		const command = String(run.command);
		assert.match(command, /^git -C \S+ push --force-with-lease=nosedive\/katy\/effort\/alpha:[0-9a-f]{40} origin [0-9a-f]{40}:refs\/heads\/nosedive\/katy\/effort\/alpha$/);
		const argv = command.split(" ").slice(1);
		sh(argv[1]!, ...argv.slice(2));
		assert.equal(sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/katy/effort/alpha").split(/\s/)[0], pending.tip);

		const fin = await runCommand("push", {}, env);
		const done = fin.steps as Record<string, any>[];
		assert.deepEqual(done.map((s) => s.step), ["pushed", "realign", "describe"]);
		assert.equal(done[2]!.pr.action, "created", "the PR is ensured on the new tip");
		assert.equal(host.prs[0]!.branch, "nosedive/katy/effort/alpha");
		const moved = done[1]!.worktrees as { path: string; result: string }[];
		assert.deepEqual(moved.map((w) => [w.path, w.result]).sort(), [[h.o.main, "reset"], [wt, "reset"]].sort(), "realigned before the PR is described");
		assert.equal(sh(h.o.main, "rev-parse", "HEAD^"), pending.tip, "the hero-pr commit lands on the new tip");
		assert.equal(sh(h.o.main, "log", "-1", "--format=%s"), "feat(alpha): record its hero PR 41");
		assert.equal(sh(wt, "rev-parse", "HEAD"), pending.tip);
		assert.ok(!existsSync(pendingFile(h.o.main)));
	} finally {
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
		const refusal = plan.refusals.find((r) => r.step === "condense" && /open dives recorded on nosedive\/katy\/effort\/alpha/.test(r.why));
		assert.ok(refusal, plan.refusals.map((r) => r.why).join("\n"));
		assert.deepEqual(refusal.items, [dive]);
		assert.equal(plan.command, null);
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
		h.commit("feat(chat.x): drop its landed dive 0000aa", {});
		sh(h.o.main, "rm", "-q", `kb/${dive}.md`);
		h.commit("feat(chat.x): drop its landed dive 0000aa");
		h.push();
		const clean = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(clean.refusals, []);
		assert.ok(clean.command);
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
		sh(h.o.main, "branch", "-q", "--set-upstream-to", "origin/nosedive/katy/effort/alpha", "alpha");
		const tip = sh(h.o.main, "commit-tree", `${old}^{tree}`, "-p", "origin/main", "-m", "compacted");
		writeFileSync(join(h.o.main, "chat.txt"), "dirty");
		const r = await realign(h.o.main, "nosedive/katy/effort/alpha", old, tip);
		assert.deepEqual(r.map((x) => [x.result, x.why]), [["skipped", "uncommitted changes"]]);
		sh(h.o.main, "checkout", "--", "chat.txt");
		h.commit("feat(chat.x): local", { "l.txt": "l" });
		const r2 = await realign(h.o.main, "nosedive/katy/effort/alpha", old, tip);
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
		if (plan.command) assert.equal(sh(h.o.main, "show", `${plan.tip}:caller.txt`), "calls new", "the merge's edit is kept");
		else assert.ok(plan.refusals.some((r) => /isn't the branch's own tree/.test(r.why)), plan.refusals.map((r) => r.why).join("\n"));
		assert.equal(plan.tree?.equal, false, "the compacted tree is checked against the branch's tree, which holds the merge's edit");

		// The trunk moves on again: the branch isn't on its tip, and its range holds a merge: refused, never replayed past it.
		writeFileSync(join(m, "other.txt"), "x\n");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "add", ".");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qm", "more trunk");
		sh(m, "push", "-q", "origin", "main");
		const off = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.equal(off.command, null);
		assert.ok(off.refusals.some((r) => /merge commits .* bring origin\/main in/.test(r.why)), off.refusals.map((r) => r.why).join("\n"));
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

test("planPush: KATY.md-only changes compact into their own katy: commit touching KATY.md alone, by commits and by files", async () => {
	const h = await hero();
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("katy: a rule", { "KATY.md": "rule\n" });
		h.commit("root(alpha): the state", { "state.md": "state\n" });
		h.push();
		const plan = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(plan.refusals, []);
		assert.deepEqual(sh(h.o.main, "log", "--format=%s", `origin/main..${plan.tip}`).split("\n"), ["root(alpha): the state", "katy: a rule", "feat(chat.x): threads", "feat(alpha): mint the alpha effort"]);
		assert.equal(sh(h.o.main, "show", "--format=", "--name-only", `${plan.tip}~1`), "KATY.md");

		// A feat's commit changed KATY.md too and the feats interleave: by files, KATY.md still goes in the katy: commit.
		h.commit("feat(chat.x): more", { "chat.txt": "threads\nmore\n", "KATY.md": "rule\nmore\n" });
		h.commit("katy: another rule", { "KATY.md": "rule\nmore\nanother\n" });
		h.commit("feat(chat.x): and more", { "chat.txt": "threads\nmore\nand more\n", "KATY.md": "rule\nmore\nanother\nand more\n" });
		h.push();
		const by = await planPush({ main: h.o.main, pilot: h.o.pilot, effort: h.effort });
		assert.deepEqual(by.refusals, []);
		assert.equal(by.how, "by-files");
		const katy = by.feats.find((f) => f.feat === "katy:")!;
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

test("a helper on another pilot's effort: katy:push, pr --ensure and pr --attach are its pilot's (code helper); dry runs still plan; nothing moves", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	try {
		const o = t.machines[0]!;
		await createEffort(o, "shaping", { pilot: "pilot-b" });
		await switchEffort(o, "shaping");
		const tip = sh(o.main, "rev-parse", "HEAD");
		const remote = sh(o.main, "ls-remote", "origin", "refs/heads/nosedive/katy/effort/shaping");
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
		assert.equal(sh(o.main, "ls-remote", "origin", "refs/heads/nosedive/katy/effort/shaping"), remote, "the effort's branch on origin is untouched");
		// Its own pilot's effort: no helper gate.
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		assert.doesNotMatch(await refused("push", {}), /^helper: /);
	} finally {
		t.done();
	}
});
