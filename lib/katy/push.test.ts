import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, diverToken, readEfforts, switchEffort } from "./efforts.ts";
import { type Commit, divesAt, featLabel, featMessage, groupCommits, isRecordCommit, pendingFile, planPush, realign } from "./push.ts";
import { commit, EMAIL, fakeHost, sh, team } from "./test-team.ts";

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

/** A hero on a GitHub origin (rewritten to the bare remote) whose effort `alpha` (branch nosedive/effort/alpha, checked out as `alpha`) holds feat commits and records. */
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
	const push = () => sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/nosedive/effort/alpha");
	return { t, o, commit, push, effort: { name: "alpha", branch: "nosedive/effort/alpha" } };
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
		const before = sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0]!;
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
		assert.equal(plan.command, `git -C ${h.o.main} push --force-with-lease=nosedive/effort/alpha:${before} origin ${plan.tip}:refs/heads/nosedive/effort/alpha`);
		assert.equal(sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0], before, "nothing pushed");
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
		assert.equal(plan.command, null);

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

test("katy:push: --dry-run plans and changes nothing; a run answers the push; once pushed, a rerun describes the PR and realigns", async () => {
	const h = await hero();
	try {
		h.commit("feat(chat.x): threads", { "chat.txt": "threads\n" });
		h.commit("jump(abcdef.chat.x): picked");
		h.commit("feat(state.x): the ref", { "state.txt": "ref\n" });
		h.push();
		const wt = join(h.o.main, ".nosedive", "local", "feats", "state");
		sh(h.o.main, "worktree", "add", "-q", "--track", "-b", "state-home", wt, "origin/nosedive/effort/alpha");
		const before = sh(h.o.main, "rev-parse", "origin/nosedive/effort/alpha");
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
		assert.equal(sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0], before, "katy:push never pushes itself");
		// katy runs the printed command (here against the temp remote): one plain force push with a lease, literal values.
		const command = String(run.command);
		assert.match(command, /^git -C \S+ push --force-with-lease=nosedive\/effort\/alpha:[0-9a-f]{40} origin [0-9a-f]{40}:refs\/heads\/nosedive\/effort\/alpha$/);
		const argv = command.split(" ").slice(1);
		sh(argv[1]!, ...argv.slice(2));
		assert.equal(sh(h.o.main, "ls-remote", h.t.remote, "refs/heads/nosedive/effort/alpha").split(/\s/)[0], pending.tip);

		const fin = await runCommand("push", {}, env);
		const done = fin.steps as Record<string, any>[];
		assert.deepEqual(done.map((s) => s.step), ["pushed", "realign", "describe"]);
		assert.equal(done[2]!.pr.action, "created", "the PR is ensured on the new tip");
		assert.equal(host.prs[0]!.branch, "nosedive/effort/alpha");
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

test("katy:push and pr --ensure are the lead's: a contributor is refused not-lead, may --dry-run, and runs them only with --as-lead", async () => {
	const t = team(1, "https://github.com/acme/hero.git");
	try {
		const o = t.machines[0]!;
		await createEffort(o, "theirs", { pilot: "someone-else" });
		await switchEffort(o, "theirs");
		const env = { cwd: o.main, run: fakeHost().run };
		const code = (params: Record<string, unknown>) => runCommand("push", params, env).then(() => "ok", (e: { code?: string; message: string }) => `${e.code}: ${e.message}`);
		const refused = await code({});
		assert.match(refused, /^not-lead: push refused: theirs is led by someone-else, and you contribute to it\./);
		assert.ok(!existsSync(pendingFile(o.main)), "nothing planned for a push");
		assert.equal(await code({ "dry-run": true }), "ok", "a contributor may still plan");
		assert.equal(await code({ "as-lead": true }), "ok", "on the lead's word");
		assert.ok(existsSync(pendingFile(o.main)));
		// pr --ensure (the PR's title, body and meta.hero-pr) is the lead's too: --dry-run looks, --as-lead runs it.
		const host = fakeHost();
		const ensure = (params: Record<string, unknown>) => runCommand("pr", { ensure: true, ...params }, { cwd: o.main, run: host.run }).then((r) => `ok ${(r.pr as { action: string }).action}`, (e: { code?: string; message: string }) => `${e.code}: ${e.message}`);
		const before = sh(o.main, "rev-parse", "HEAD");
		assert.match(await ensure({}), /^not-lead: PR not ensured: theirs is led by someone-else, and you contribute to it\./);
		assert.equal(host.calls.length, 0, "no PR call");
		assert.doesNotMatch(await ensure({ "dry-run": true }), /^not-lead/);
		assert.equal(host.prs.length, 0, "a dry run makes no PR");
		assert.equal(sh(o.main, "rev-parse", "HEAD"), before, "nor commits meta.hero-pr");
		assert.equal(await ensure({ "as-lead": true }), "ok created");
	} finally {
		t.done();
	}
});

test("--lead, --assign, --retire (--into) and pr --attach are the lead's: a contributor is refused not-lead, may --dry-run, and runs them only with --as-lead", async () => {
	const t = team(1, "https://github.com/acme/hero.git");
	try {
		const o = t.machines[0]!;
		await createEffort(o, "theirs", { pilot: "someone-else" });
		await createEffort(o, "mine");
		commit(o.main, "dash", { "kb/dash.md": "---\nkind: memo\nid: 01a25000-0000-7000-8000-00000000da5h\nname: dash-week-51\nmeta:\n  efforts:\n    theirs: test-pilot\n---\n" });
		const host = fakeHost([{ id: "41", title: "t", body: "", draft: true, branch: "nosedive/effort/theirs", target: "main", state: "open" }]);
		const env = { cwd: o.main, run: host.run };
		const code = (action: string, params: Record<string, unknown>) => runCommand(action, params, env).then(() => "ok", (e: { code?: string; message: string }) => `${e.code}: ${e.message}`);
		const refs = () => sh(o.main, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
		const before = refs();
		// --lead: a contributor making themself lead would slip past katy:push's gate.
		assert.match(await code("effort", { name: "theirs", lead: "test-pilot" }), /^not-lead: changing theirs's lead refused: theirs is led by someone-else, and you contribute to it\..*katy:effort theirs --lead test-pilot --as-lead\.$/);
		assert.equal(await code("effort", { name: "theirs", lead: "test-pilot", "dry-run": true }), "ok");
		assert.equal(await code("effort", { name: "theirs", lead: "test-pilot", "as-lead": true }), "ok", "on the lead's word");
		// --assign: refused before any commit is built when the dash hands over an effort the caller doesn't lead.
		assert.match(await code("effort", { assign: "kb/dash.md" }), /^not-lead: handing theirs over refused: theirs is led by someone-else/);
		assert.equal(await code("effort", { assign: "kb/dash.md", "dry-run": true }), "ok");
		assert.equal(await code("effort", { assign: "kb/dash.md", "as-lead": true }), "ok");
		// --retire and --retire --into: checked before the PR or the target is (an unmerged PR and a missing target answer otherwise).
		assert.match(await code("effort", { retire: "theirs" }), /^not-lead: retiring theirs refused: theirs is led by someone-else/);
		assert.doesNotMatch(await code("effort", { retire: "theirs", "dry-run": true }), /^not-lead/);
		assert.doesNotMatch(await code("effort", { retire: "theirs", "as-lead": true }), /^not-lead/);
		assert.match(await code("effort", { retire: "theirs", into: "nope" }), /^not-lead: retiring theirs refused: .*katy:effort --retire theirs --into nope --as-lead\.$/);
		assert.match(await code("effort", { retire: "theirs", into: "nope", "dry-run": true }), /^missing: /);
		assert.match(await code("effort", { retire: "theirs", into: "nope", "as-lead": true }), /^missing: /);
		// pr --attach commits meta.hero-pr to the effort's root, as --ensure does.
		assert.match(await code("pr", { attach: "41", effort: "theirs" }), /^not-lead: attaching PR 41 to theirs refused: theirs is led by someone-else/);
		assert.equal(refs(), before, "no branch moved: nothing committed while refused, nor on a dry run");
		assert.equal(await code("pr", { attach: "41", effort: "theirs", "as-lead": true }), "ok");
		assert.notEqual(refs(), before, "meta.hero-pr recorded on the lead's word");
		// The lead needs no --as-lead.
		assert.equal(await code("effort", { name: "mine", lead: "someone-else" }), "ok");
		assert.doesNotMatch(await code("effort", { retire: "mine" }), /^not-lead/);
	} finally {
		t.done();
	}
});

test("a former lead's stale local branch doesn't lead: origin's effort branch, ahead of it, says who leads", async () => {
	const t = team(2, "https://github.com/acme/hero.git");
	try {
		const [o, n] = [t.machines[0]!, t.machines[1]!];
		await createEffort(o, "gamma");
		await switchEffort(o, "gamma");
		const code = (main: string, params: Record<string, unknown>) => runCommand("effort", { name: "gamma", ...params }, { cwd: main }).then((r) => r.lead as { from: string; commit: string | null; skipped?: string }, (e: { code?: string; message: string }) => `${e.code}: ${e.message}`);
		// The lead hands gamma on, and its push is run: the local branch (checked out here) still says test-pilot.
		const handed = await code(o.main, { lead: "someone-else" });
		assert.ok(typeof handed !== "string" && handed.commit, String(handed));
		sh(o.main, "push", "-q", "origin", `${(handed as { commit: string }).commit}:refs/heads/nosedive/effort/gamma`);
		sh(o.main, "fetch", "-q", "origin");
		assert.match(sh(o.main, "show", "HEAD:.nosedive/config.yaml"), /gamma/);
		assert.equal((await readEfforts(o)).find((e) => e.name === "gamma")!.pilot, "someone-else", "origin's tip wins over the stale local one");
		// The former lead re-running it, or taking it back, is refused: no from-the-stale-lead no-op commit.
		const before = sh(o.main, "for-each-ref", "--format=%(refname) %(objectname)");
		assert.match(String(await code(o.main, { lead: "someone-else" })), /^not-lead: changing gamma's lead refused: gamma is led by someone-else/);
		assert.match(String(await code(o.main, { lead: "test-pilot" })), /^not-lead: changing gamma's lead refused: gamma is led by someone-else/);
		assert.equal(sh(o.main, "for-each-ref", "--format=%(refname) %(objectname)"), before, "nothing built");
		// The new lead, on their own machine: --lead to themself is skipped, and they may hand it on.
		sh(n.main, "config", "user.email", "someone-else@example.com");
		sh(n.main, "fetch", "-q", "origin");
		const again = await code(n.main, { lead: "someone-else" });
		assert.equal(typeof again === "string" ? again : again.skipped, "someone-else leads gamma already");
		const on = await code(n.main, { lead: "other-pilot" });
		assert.ok(typeof on !== "string" && on.from === "someone-else" && on.commit, String(on));
	} finally {
		t.done();
	}
});

test("--lead goes alone: with --new, --assign, --retire, --into or --check it is invalid, not silently ignored", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const head = sh(o.main, "rev-parse", "HEAD");
		for (const other of [{ new: "beta" }, { assign: "kb/dash.md" }, { retire: "alpha" }, { retire: "alpha", into: "beta" }, { check: "some-dive" }]) {
			const e = await runCommand("effort", { name: "alpha", lead: "someone-else", ...other }, { cwd: o.main }).then(() => null, (x: { code?: string; message: string }) => x);
			assert.equal(e?.code, "invalid", JSON.stringify(other));
			assert.match(e!.message, /^--lead goes alone with an effort's name, not with --/);
		}
		assert.equal(sh(o.main, "rev-parse", "HEAD"), head);
		assert.equal((await readEfforts(o)).some((x) => x.name === "beta"), false, "--new with --lead made nothing");
	} finally {
		t.done();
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

test("katy's quality reports on an effort branch are a feat of their own, never unclear", () => {
	assert.equal(featLabel("katy(assess): quality report 2026-11-27..2026-12-11"), "quality-assessment");
	const g = groupCommits([{ sha: "a", subject: "katy(assess): quality report x", files: ["kb/r.md", "KATY.md"] }]);
	assert.deepEqual([g.unclear.length, g.groups.map((x) => x.feat)], [0, ["quality-assessment"]]);
});
