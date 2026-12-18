import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { azProvider, ghProvider, HEAD_LOOKUP_LIMIT, HEAD_LOOKUP_MS, type Runner } from "./pr.ts";
import { rosterHero, tempDir } from "./test-hero.ts";
import { fakeHost, type FakePr } from "./test-team.ts";
import { ignoredWork, ownerOfFile, statusCounts, statusPaths, type AuditRow } from "./worktrees.ts";

// katy:worktrees --audit (issue 219): every repo here is a temp one, every PR a fake answer. Nothing reaches a host.

const ID = { name: "t", email: "t@example.com" };
const sh = (dir: string, ...args: string[]) => {
	const r = spawnSync("git", ["-C", dir, "-c", `user.name=${ID.name}`, "-c", `user.email=${ID.email}`, ...args], { encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
};
const try_ = (dir: string, ...args: string[]) => spawnSync("git", ["-C", dir, "-c", `user.name=${ID.name}`, "-c", `user.email=${ID.email}`, ...args], { encoding: "utf8" });
const commit = (dir: string, subject: string, files: Record<string, string> = {}) => {
	for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
	sh(dir, "add", "-A");
	sh(dir, "commit", "-q", "--allow-empty", "-m", subject);
	return sh(dir, "rev-parse", "HEAD");
};

const HERO_URL = "https://github.com/acme/hero.git";
const WIDGETS_URL = "https://github.com/acme/widgets.git";

/**
 * A gh answering `pr list --head <branch>` per repo from `prs` (`repo:branch`), and `api repos/<repo>/commits/<sha>/pulls`
 * (a commit's PRs) from `repo:commit:<sha>` (each PR's `name` its branch), failing where `fail` says (by the same keys).
 */
function fakeGh(prs: Record<string, { number: number; state: "OPEN" | "MERGED" | "CLOSED"; base?: string; head?: string; name?: string }[]>, fail: Record<string, string> = {}) {
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		const commit = cmd === "gh" && args[0] === "api" ? /^repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]{40})\/pulls\?per_page=\d+$/.exec(args[1] ?? "") : null;
		if (commit) {
			const key = `${commit[1]}:commit:${commit[2]}`;
			if (fail[key]) return { code: 1, stdout: "", stderr: fail[key]! };
			const list = (prs[key] ?? []).map((p) => ({ number: p.number, state: p.state === "OPEN" ? "open" : "closed", merged_at: p.state === "MERGED" ? "2026-01-01T00:00:00Z" : null, html_url: `https://github.com/${commit[1]}/pull/${p.number}`, head: { sha: p.head ?? "", ref: p.name ?? "" }, base: { ref: p.base ?? "main" } }));
			return { code: 0, stdout: JSON.stringify(list), stderr: "" };
		}
		const flag = (f: string) => args[args.indexOf(f) + 1] ?? "";
		const key = `${flag("--repo")}:${flag("--head")}`;
		if (cmd !== "gh" || args[1] !== "list") return { code: 1, stdout: "", stderr: `unexpected ${cmd} ${args.join(" ")}` };
		if (fail[key]) return { code: 1, stdout: "", stderr: fail[key]! };
		const list = (prs[key] ?? []).map((p) => ({ number: p.number, state: p.state, url: `https://github.com/${flag("--repo")}/pull/${p.number}`, headRefName: p.name ?? flag("--head"), baseRefName: p.base ?? "main", ...(p.head ? { headRefOid: p.head } : {}) }));
		return { code: 0, stdout: JSON.stringify(list), stderr: "" };
	};
	return { run, calls };
}

/**
 * The world the audit reads: a hero (with worktrees of its own), a widgets remote with clones of it in the user's
 * worktrees folder, a cache repo with a worktree, one clone that backs others, and loose files.
 */
function world() {
	const root = tempDir("katy-worktrees-");
	const user = join(root, "user");
	const wt = join(user, "worktrees");
	mkdirSync(wt, { recursive: true });
	const at = (name: string) => join(wt, name);

	// The hero: feats/a (pushed, PR merged) and feats/b (an agent's), on a remote it has fetched.
	const h = rosterHero();
	const heroBare = join(root, "hero.git");
	sh(root, "init", "-q", "--bare", "-b", "main", heroBare);
	sh(h.dir, "remote", "add", "origin", heroBare);
	commit(h.a, "a's work", { "a.txt": "a" });
	sh(h.dir, "push", "-q", "origin", "main", "a", "b");
	sh(h.dir, "worktree", "add", "-q", "-b", "notes", at("hero-notes"));
	commit(at("hero-notes"), "pass: a turn");
	commit(at("hero-notes"), "seed: tree rendered");
	sh(h.dir, "worktree", "add", "-q", "--detach", at("hero-detached"), "main");
	sh(h.dir, "fetch", "-q", "origin");
	sh(h.dir, "remote", "set-url", "origin", HERO_URL);
	sh(h.b, "config", "--worktree", "nosedive.agent", "milo-hart");

	// widgets: main at m1 then m2 (f changed), and eq, a branch whose one commit a clone will cherry-pick.
	const bare = join(root, "widgets.git");
	sh(root, "init", "-q", "--bare", "-b", "main", bare);
	const seed = join(root, "widgets-seed");
	sh(root, "init", "-q", "-b", "main", seed);
	const m1 = commit(seed, "m1", { "f.txt": "1\n" });
	commit(seed, "m2", { "f.txt": "2\n" });
	sh(seed, "switch", "-q", "-c", "eq");
	commit(seed, "eq: one change", { "eq.txt": "eq\n" });
	sh(seed, "switch", "-q", "main");
	for (const b of ["done", "feature", "mystery", "side", "done2"]) {
		sh(seed, "switch", "-q", "-c", b, "main");
		commit(seed, `${b} work`, { [`${b}.txt`]: b });
	}
	sh(seed, "push", "-q", bare, "main", "eq", "done", "feature", "mystery", "side", "done2");
	const clone = (name: string, ...args: string[]) => {
		sh(root, "clone", "-q", ...args, bare, at(name));
		return at(name);
	};
	const hosted = (dir: string) => sh(dir, "remote", "set-url", "origin", WIDGETS_URL);

	const merged = clone("w-merged", "-b", "done");
	const open = clone("w-open", "-b", "feature");
	const unknown = clone("w-unknown", "-b", "mystery");
	const unpushed = clone("w-unpushed");
	sh(unpushed, "switch", "-q", "-c", "wip");
	commit(unpushed, "wip: not pushed", { "wip.txt": "wip" });

	// A rebase paused on a conflict: topic from m1 changes f, rebased onto main, which changed it too.
	const rebase = clone("w-rebase");
	sh(rebase, "switch", "-q", "-c", "topic", m1);
	commit(rebase, "topic: f", { "f.txt": "topic\n" });
	sh(rebase, "push", "-q", "-u", "origin", "topic");
	assert.notEqual(try_(rebase, "rebase", "origin/main").status, 0, "the rebase stops on its conflict");

	// Local commits patch-equivalent to eq's, under new shas.
	const equiv = clone("w-equiv", "-b", "eq");
	sh(equiv, "reset", "-q", "--hard", "origin/main");
	sh(equiv, "-c", "user.name=someone-else", "cherry-pick", "origin/eq");

	// Clones that back other worktrees: one an open PR's (so it stays), one whose worktree is safe.
	const backer = clone("w-backer");
	sh(backer, "worktree", "add", "-q", "-b", "side", at("w-backer-wt"), "origin/side");
	const host = clone("w-host");
	sh(host, "worktree", "add", "-q", "-b", "done2", at("w-host-done"), "origin/done2");

	// An agent works in a dirty clone outside the hero: katy:agent's record.
	const held = clone("w-agent", "-b", "feature");
	writeFileSync(join(held, "in-progress.md"), "work in progress");
	mkdirSync(join(h.dir, ".nosedive", "local", "katy"), { recursive: true });
	writeFileSync(join(h.dir, ".nosedive", "local", "katy", "agents.json"), JSON.stringify({ worktrees: [{ path: held, agent: "ada-voss", repo: WIDGETS_URL, branch: "feature", pr: null, feat: null, dive: null, since: "2026-01-01T00:00:00.000Z" }] }));

	// A cache repo (a git dir of its own, as nosedive's are) with a detached worktree at main.
	const cache = join(user, "cache", "github.com", "0123456789abcdef.git");
	sh(root, "init", "-q", "--bare", cache);
	sh(cache, "remote", "add", "origin", bare);
	sh(cache, "fetch", "-q", "origin");
	sh(cache, "worktree", "add", "-q", "--detach", at("tester-widgets"), "origin/main");

	// Clones on a merged PR's branch, each SAFE but for one thing. Ignored files: a `.env` and notes an excludes file hides
	// (a global ignore, set on the repo so the test doesn't depend on the machine's), beside node_modules, which is skipped.
	const ignored = clone("w-ignored", "-b", "done");
	writeFileSync(join(root, "excludes"), "scratch*\n.env\nnode_modules/\n");
	sh(ignored, "config", "core.excludesFile", join(root, "excludes"));
	writeFileSync(join(ignored, "scratch-notes.txt"), "notes");
	writeFileSync(join(ignored, ".env"), "TOKEN=x");
	mkdirSync(join(ignored, "node_modules", "pkg"), { recursive: true });
	writeFileSync(join(ignored, "node_modules", "pkg", "index.js"), "");
	const stash = clone("w-stash", "-b", "done");
	writeFileSync(join(stash, "f.txt"), "stashed\n");
	sh(stash, "stash", "-q");
	const broken = clone("w-broken", "-b", "done");
	writeFileSync(join(broken, ".git", "refs", "heads", "broken"), `${"de".repeat(20)}\n`);
	const sub = clone("w-sub", "-b", "done");
	mkdirSync(join(sub, ".git", "modules", "lib"), { recursive: true });
	const bisect = clone("w-bisect", "-b", "done");
	sh(bisect, "bisect", "start");

	for (const dir of [merged, open, unknown, unpushed, rebase, equiv, backer, host, held, cache, ignored, stash, broken, sub, bisect]) hosted(dir);

	// Not a work tree, and loose files: two that belong to an entry, one that doesn't.
	mkdirSync(at("empty-dir"));
	writeFileSync(at("w-open.pr.md"), "draft body");
	writeFileSync(at("w-merged-notes.md"), "notes");
	writeFileSync(at("stray.txt"), "?");

	const gh = fakeGh({
		"acme/hero:a": [{ number: 11, state: "MERGED" }],
		"acme/widgets:done": [{ number: 21, state: "MERGED" }],
		"acme/widgets:feature": [{ number: 22, state: "OPEN" }],
		"acme/widgets:eq": [{ number: 23, state: "MERGED" }],
		"acme/widgets:side": [{ number: 24, state: "OPEN" }],
		"acme/widgets:done2": [{ number: 25, state: "MERGED" }],
	}, { "acme/widgets:mystery": "To get started with GitHub CLI, please run:  gh auth login" });
	const repos = [h.dir, merged, open, unknown, unpushed, rebase, equiv, backer, host, held, cache, ignored, stash, sub, bisect];
	return { root, user, wt, at, h, gh, repos, cache, backer, host };
}

/** Everything a run could change in a repo: its refs, HEADs, config (worktree config too) and status. */
function snapshot(dirs: string[]): string {
	return dirs.map((dir) => [
		sh(dir, "for-each-ref", "--format=%(refname) %(objectname)"),
		sh(dir, "worktree", "list", "--porcelain"),
		try_(dir, "config", "--list", "--show-origin").stdout,
		try_(dir, "status", "--porcelain").stdout,
	].join("\n")).join("\n---\n");
}

const row = (rows: AuditRow[], entry: string) => {
	const found = rows.find((r) => r.entry === entry);
	assert.ok(found, `a row for ${entry}`);
	return found;
};

test("worktrees --audit: one row per entry, the first matching rule's verdict, and it changes nothing", async () => {
	const w = world();
	const before = snapshot(w.repos);
	const env = { ...process.env, NOSEDIVE_USER_DIR: w.user, NOSEDIVE_HERO: "", KATY_PR_PROVIDER: "" };
	// Two hours on, so nothing made here is recently active (its own test below).
	const audit = await runCommand("worktrees", { audit: true }, { cwd: w.h.dir, env, run: w.gh.run, now: () => Date.now() + 2 * 3_600_000 });
	assert.equal(snapshot(w.repos), before, "no ref, HEAD, config or status changed");
	assert.ok(w.gh.calls.length && w.gh.calls.every((c) => (c[1] === "pr" && c[2] === "list") || (c[1] === "api" && c.length === 3 && /\/commits\/\w+\/pulls\?/.test(c[2]!))), "only PR lists, and a commit's PRs (a GET), were asked for");
	const rows = audit.rows as AuditRow[];

	// Hero worktrees.
	const a = row(rows, "feats/a");
	assert.deepEqual([a.kind, a.branch, a.pr.state, a.pr.id, a.verdict], ["hero", "a", "merged", "11", "SAFE"]);
	assert.equal(a.remove, `git -C ${w.h.dir} worktree remove ${w.h.a}`);
	const b = row(rows, "feats/b");
	assert.deepEqual([b.agent, b.verdict], ["milo-hart", "KEEP"]);
	assert.match(b.reason, /milo-hart works in it/);
	const notes = row(rows, "hero-notes");
	assert.deepEqual([notes.kind, notes.verdict, notes.unpushed.length, notes.unpushed.every((c) => c.localOnly && !c.upstream)], ["hero", "CHECK", 2, true]);
	assert.match(notes.reason, /2 unpushed commits with no upstream equivalent \(2 local-only nosedive bookkeeping, never push it\)/);
	const detached = row(rows, "hero-detached");
	assert.deepEqual([detached.branch, detached.pr.state, detached.verdict], [null, "n/a", "SAFE"]);
	assert.match(detached.reason, /detached at a commit already upstream/);

	// Clones.
	const merged = row(rows, "w-merged");
	assert.deepEqual([merged.kind, merged.repo, merged.pr.state, merged.verdict, merged.remove], ["clone", "widgets", "merged", "SAFE", `rm -rf ${w.at("w-merged")}`]);
	assert.deepEqual([row(rows, "w-open").verdict, row(rows, "w-open").reason], ["KEEP", "PR 22 is open"]);
	const unknown = row(rows, "w-unknown");
	assert.deepEqual([unknown.pr.state, unknown.verdict], ["unknown", "CHECK"]);
	assert.match(unknown.reason, /PR state unknown: gh isn't logged in/);
	const unpushed = row(rows, "w-unpushed");
	assert.deepEqual([unpushed.verdict, unpushed.unpushed.length, unpushed.unpushed[0]!.upstream, unpushed.upstream], ["CHECK", 1, false, null]);
	const rebase = row(rows, "w-rebase");
	assert.deepEqual([rebase.inProgress, rebase.rebasing, rebase.branch, rebase.verdict], ["rebase", "topic", null, "CHECK"]);
	assert.ok(rebase.dirty && rebase.dirty.conflicts >= 1, "its conflict is counted");
	assert.match(rebase.reason, /a rebase is in progress \(topic\)/);
	const equiv = row(rows, "w-equiv");
	assert.deepEqual([equiv.unpushed.length, equiv.unpushed[0]!.upstream, equiv.ahead, equiv.behind, equiv.verdict], [1, true, 1, 1, "SAFE"]);
	assert.match(equiv.reason, /PR 23 merged; its 1 local commit already upstream/);
	const held = row(rows, "w-agent");
	assert.deepEqual([held.agent, held.verdict, held.dirty?.untracked], ["ada-voss", "KEEP", 1]);

	// A clone backs other worktrees: kept while one of them is, removed after them once all are safe.
	const backerWt = row(rows, "w-backer-wt");
	assert.deepEqual([backerWt.kind, realpathSync(backerWt.owner!), backerWt.verdict], ["worktree", realpathSync(w.backer), "KEEP"]);
	const backer = row(rows, "w-backer");
	assert.deepEqual([backer.verdict, backer.backs.map((p) => realpathSync(p))], ["KEEP", [realpathSync(w.at("w-backer-wt"))]]);
	assert.match(backer.reason, /its git dir backs 1 worktree not safe to remove: w-backer-wt/);
	const hostWt = row(rows, "w-host-done");
	assert.deepEqual([hostWt.verdict, hostWt.pr.id, hostWt.remove], ["SAFE", "25", `git -C ${w.host} worktree remove ${w.at("w-host-done")}`]);
	const host = row(rows, "w-host");
	assert.equal(host.verdict, "SAFE");
	assert.match(host.reason, /on the trunk, nothing unpushed; remove after its worktrees: w-host-done/);
	const removal = audit.removal as string[];
	assert.ok(removal.indexOf(hostWt.remove!) < removal.indexOf(host.remove!), "a worktree goes before the clone that backs it");

	// A cache worktree is removed through its cache.
	const tester = row(rows, "tester-widgets");
	assert.deepEqual([tester.kind, realpathSync(tester.owner!), tester.verdict], ["cache", realpathSync(w.cache), "SAFE"]);
	assert.match(tester.remove!, /^git -C \S+0123456789abcdef\.git worktree remove \S+tester-widgets$/);

	// What a removal would lose beyond commits: ignored work, stashes, submodules; a bisect; a read that failed.
	const ign = row(rows, "w-ignored");
	assert.deepEqual([ign.dirty, ign.ignored.sort(), ign.verdict, ign.reason], [null, [".env", "scratch-notes.txt"], "CHECK", "ignored files: .env, scratch-notes.txt"]);
	assert.deepEqual([row(rows, "w-stash").stashes, row(rows, "w-stash").verdict, row(rows, "w-stash").reason], [1, "CHECK", "1 stash in it"]);
	assert.deepEqual([row(rows, "w-sub").verdict, row(rows, "w-sub").reason], ["CHECK", "has submodules; check their commits"]);
	assert.deepEqual([row(rows, "w-bisect").inProgress, row(rows, "w-bisect").verdict], ["bisect", "CHECK"]);
	const broken = row(rows, "w-broken");
	assert.equal(broken.verdict, "CHECK");
	assert.match(broken.reason, /^couldn't read: its unpushed commits/);
	assert.equal(row(rows, "w-merged").verdict, "SAFE", "a clone with none of these stays SAFE");

	// Not a work tree, and loose files.
	assert.deepEqual([row(rows, "empty-dir").kind, row(rows, "empty-dir").verdict], ["other", "CHECK"]);
	assert.deepEqual([row(rows, "w-open.pr.md").belongsTo, row(rows, "w-open.pr.md").verdict], ["w-open", "KEEP"]);
	assert.deepEqual([row(rows, "w-merged-notes.md").verdict, row(rows, "w-merged-notes.md").remove], ["SAFE", `rm ${w.at("w-merged-notes.md")}`]);
	assert.deepEqual([row(rows, "stray.txt").belongsTo, row(rows, "stray.txt").verdict], [null, "CHECK"]);
	assert.equal(removal.at(-1), `rm ${w.at("w-merged-notes.md")}`, "loose files last");

	// Totals on top, with the fetch caveat, and the same rows as the table.
	const totals = audit.totals as Record<string, number>;
	assert.equal(totals.entries, rows.length);
	assert.equal(totals.safe + totals.keep + totals.check, rows.length);
	assert.deepEqual([totals.files, totals.dirs], [3, rows.length - 3]);
	const md = audit.markdown as string;
	assert.match(md.split("\n")[0]!, new RegExp(`^\\*\\*${rows.length} entries\\*\\* .*SAFE ${totals.safe}, KEEP ${totals.keep}, CHECK ${totals.check}\\.$`));
	assert.match(md, /only as fresh as each repo's last fetch/);
	for (const r of rows) assert.ok(md.includes(`| ${r.entry} |`), `the table has ${r.entry}`);
	assert.match(md, /\| w-rebase \| widgets@detached \w+ \| standalone clone \| rebase in progress; 1 conflicted/);
});

test("worktrees --audit: an entry touched within the last hour is CHECK, recently active (an agent may not have registered)", async () => {
	const h = rosterHero();
	const root = tempDir("katy-worktrees-");
	const user = join(root, "user");
	mkdirSync(join(user, "worktrees"), { recursive: true });
	const bare = join(root, "r.git");
	sh(root, "init", "-q", "--bare", "-b", "main", bare);
	const seed = join(root, "seed");
	sh(root, "init", "-q", "-b", "main", seed);
	commit(seed, "m1", { "f.txt": "1" });
	sh(seed, "push", "-q", bare, "main");
	sh(root, "clone", "-q", bare, join(user, "worktrees", "fresh"));
	writeFileSync(join(user, "worktrees", "fresh.pr.md"), "body");
	const env = { ...process.env, NOSEDIVE_USER_DIR: user, NOSEDIVE_HERO: "", KATY_PR_PROVIDER: "" };
	const at = async (now: number) => (await runCommand("worktrees", { audit: true }, { cwd: h.dir, env, now: () => now })).rows as AuditRow[];
	const fresh = row(await at(Date.now()), "fresh");
	assert.equal(fresh.verdict, "CHECK");
	assert.match(fresh.reason, /^recently active \(/);
	const later = await at(Date.now() + 2 * 3_600_000);
	assert.deepEqual([row(later, "fresh").verdict, row(later, "fresh").reason, row(later, "fresh.pr.md").verdict], ["SAFE", "on the trunk, nothing unpushed", "SAFE"]);
});

test("worktrees --audit <dirs>...: a folder of clones and a lone work tree, each told merged, superseded or merely pushed", async () => {
	const h = rosterHero();
	const root = tempDir("katy-worktrees-");
	const user = join(root, "user");
	mkdirSync(join(user, "worktrees"), { recursive: true });
	const bare = join(root, "widgets.git");
	sh(root, "init", "-q", "--bare", "-b", "main", bare);
	const seed = join(root, "seed");
	sh(root, "init", "-q", "-b", "main", seed);
	commit(seed, "m1", { "f.txt": "1\n" });
	const branch = (name: string, ...subjects: string[]) => {
		sh(seed, "switch", "-q", "-c", name, "main");
		for (const s of subjects) commit(seed, s, { [`${name}.txt`]: s });
		sh(seed, "switch", "-q", "main");
	};
	branch("pushed", "pushed work");
	branch("landed", "landed work");
	branch("moved", "moved one", "moved two");
	branch("rebased", "rebased work");
	branch("current", "current work");
	branch("unmerged", "unmerged work");
	branch("review", "review work");
	// reused: its PR merged at its first commit; the name was then pushed again with new work the PR never had.
	branch("reused", "reused one");
	const reusedMerged = sh(seed, "rev-parse", "reused");
	sh(seed, "switch", "-q", "reused");
	commit(seed, "reused two", { "reused2.txt": "two" });
	sh(seed, "switch", "-q", "main");
	// landed's one change reaches main as a squash would: the same patch under a new sha.
	sh(seed, "-c", "user.name=someone-else", "cherry-pick", "landed");
	sh(seed, "push", "-q", bare, "main", "pushed", "landed", "moved", "rebased", "current", "unmerged", "review", "reused");

	const scratch = join(root, "scratch");
	mkdirSync(scratch);
	const clone = (dir: string, b: string) => {
		sh(root, "clone", "-q", "-b", b, bare, dir);
		sh(dir, "remote", "set-url", "origin", WIDGETS_URL);
		return dir;
	};
	const pushed = clone(join(scratch, "s-pushed"), "pushed");
	clone(join(scratch, "s-landed"), "landed");
	const moved = clone(join(scratch, "s-moved"), "moved");
	// A copy fetched before the branch's second commit: its upstream has moved on past it.
	sh(moved, "reset", "-q", "--hard", "HEAD~1");
	clone(join(scratch, "s-rebased"), "rebased");
	const current = clone(join(scratch, "s-current"), "current");
	clone(join(scratch, "s-unmerged"), "unmerged");
	writeFileSync(join(scratch, "s-pushed.notes.md"), "notes");
	writeFileSync(join(scratch, "s-landed.notes.md"), "notes");
	clone(join(scratch, "s-reused"), "reused");
	// A reviewer's copy of a PR under a local name with no upstream: its PR is the one of the origin branch holding it.
	const review = clone(join(scratch, "s-review"), "main");
	sh(review, "switch", "-q", "--no-track", "-c", "pr34", "origin/review");
	// A proof's folder: clones side by side with notes, opened as a folder of its own.
	mkdirSync(join(scratch, "proof"));
	clone(join(scratch, "proof", "c1"), "main");
	writeFileSync(join(scratch, "proof", "notes.txt"), "notes");
	const lone = clone(join(root, "lone"), "main");
	const repos = [pushed, moved, current, review, lone];
	const before = snapshot(repos);

	const gh = fakeGh({
		// rebased's PR was force-pushed from another copy: its head is no commit this one has.
		"acme/widgets:rebased": [{ number: 31, state: "OPEN", head: "f".repeat(40) }],
		"acme/widgets:current": [{ number: 32, state: "OPEN", head: sh(current, "rev-parse", "HEAD") }],
		"acme/widgets:unmerged": [{ number: 33, state: "CLOSED" }],
		"acme/widgets:review": [{ number: 34, state: "MERGED" }],
		"acme/widgets:reused": [{ number: 35, state: "MERGED", head: reusedMerged }],
	});
	const env = { ...process.env, NOSEDIVE_USER_DIR: user, NOSEDIVE_HERO: "", KATY_PR_PROVIDER: "" };
	const audit = await runCommand("worktrees", { audit: true, dirs: [scratch, lone] }, { cwd: h.dir, env, run: gh.run, now: () => Date.now() + 2 * 3_600_000 });
	assert.equal(snapshot(repos), before, "no ref, HEAD, config or status changed");
	const rows = audit.rows as AuditRow[];
	const at = (entry: string) => {
		const r = row(rows, entry);
		return [r.landed, r.verdict, r.reason];
	};
	assert.deepEqual(at("scratch/s-pushed"), ["pushed", "CHECK", "pushed, not merged: on origin/pushed, no PR for pushed; this copy may be the work's latest"]);
	assert.deepEqual(at("scratch/s-landed"), ["merged", "SAFE", "merged: its commits are on origin/main"]);
	assert.deepEqual(at("scratch/s-moved"), ["superseded", "SAFE", "superseded: origin/moved moved on 1 commit past it"]);
	const rebased = row(rows, "scratch/s-rebased");
	assert.deepEqual([rebased.landed, rebased.verdict, rebased.pr.state], ["superseded", "SAFE", "open"]);
	assert.match(rebased.reason, /^superseded: PR 31's head is now ffffffff; this copy is at \w{8}$/);
	assert.deepEqual(at("scratch/s-current"), ["pushed", "KEEP", "PR 32 is open"]);
	assert.deepEqual(at("scratch/s-unmerged"), ["superseded", "SAFE", "PR 33 closed unmerged (abandoned)"]);
	assert.deepEqual([row(rows, "scratch/s-pushed.notes.md").belongsTo, row(rows, "scratch/s-pushed.notes.md").verdict], ["scratch/s-pushed", "CHECK"]);
	const reviewRow = row(rows, "scratch/s-review");
	assert.deepEqual([reviewRow.branch, reviewRow.upstream, reviewRow.pr.id, reviewRow.pr.via, reviewRow.landed, reviewRow.verdict, reviewRow.reason], ["pr34", null, "34", "origin/review", "merged", "SAFE", "PR 34 (of origin/review) merged"]);
	// A merged PR speaks only for the work its head holds: a reused name's newer commits are merely pushed.
	const reused = row(rows, "scratch/s-reused");
	assert.deepEqual([reused.pr.id, reused.pr.state, reused.pr.beyond, reused.landed, reused.verdict], ["35", "merged", 1, "pushed", "CHECK"]);
	assert.match(reused.reason, new RegExp(`^pushed, not merged: 1 commit PR 35's head ${reusedMerged.slice(0, 8)} lacks \\(PR 35 merged\\)`));
	// A loose file in a folder named here is never removed on its name alone.
	assert.deepEqual([row(rows, "scratch/s-landed.notes.md").belongsTo, row(rows, "scratch/s-landed.notes.md").verdict], ["scratch/s-landed", "CHECK"]);
	assert.deepEqual(at("scratch/proof/c1"), ["merged", "SAFE", "on the trunk, nothing unpushed"]);
	assert.deepEqual([row(rows, "scratch/proof/notes.txt").kind, row(rows, "scratch/proof/notes.txt").verdict], ["file", "CHECK"]);
	assert.ok(!rows.some((r) => r.entry === "scratch/proof"), "a folder of clones is opened, not one 'not a git work tree' row");
	const loneRow = row(rows, lone);
	assert.deepEqual([loneRow.kind, loneRow.landed, loneRow.verdict, loneRow.remove], ["clone", "merged", "SAFE", `rm -rf ${lone}`]);
	assert.match(audit.markdown as string, /\| scratch\/s-moved \| widgets@moved \(behind 1\) \| standalone clone \| clean \| 0 \| none \| superseded \|  \| SAFE: superseded: /);

	// A directory that isn't there is refused, never read as an empty folder.
	await assert.rejects(runCommand("worktrees", { audit: true, dirs: [join(root, "nope")] }, { cwd: h.dir, env, run: gh.run }), /No directory .*nope to audit/);
});

test("worktrees --audit: a clone at a merged PR's head is SAFE, naming the PR, whatever its branch name; offline it stays CHECK", async () => {
	const h = rosterHero();
	const root = tempDir("katy-worktrees-");
	const user = join(root, "user");
	mkdirSync(join(user, "worktrees"), { recursive: true });
	const bare = join(root, "widgets.git");
	sh(root, "init", "-q", "--bare", "-b", "main", bare);
	const seed = join(root, "seed");
	sh(root, "init", "-q", "-b", "main", seed);
	commit(seed, "m1", { "f.txt": "1\n" });
	sh(seed, "push", "-q", bare, "main");
	const scratch = join(root, "scratch");
	mkdirSync(scratch);
	// Each clone's own commit on a local branch with no upstream, which no remote ref has (as last fetched): pushed from
	// here under another name (or its own, deleted since), its PR merged and its branch gone.
	const clone = (name: string, branch: string, url = WIDGETS_URL) => {
		const dir = join(scratch, name);
		sh(root, "clone", "-q", bare, dir);
		sh(dir, "remote", "set-url", "origin", url);
		sh(dir, "switch", "-q", "-c", branch);
		return { dir, sha: commit(dir, `${name} work`, { [`${name}.txt`]: name }) };
	};
	const same = clone("same", "same-name");
	const other = clone("other", "local-name");
	// On an origin of its own, so its failed lookup (which stops lookups on that origin for the run) touches no other.
	const offline = clone("offline", "offline-name", "https://github.com/acme/gadgets.git");
	const within = clone("within", "within-name");
	const spare = clone("spare", "spare-name");
	// A second branch with work of its own that HEAD lacks: the PR at HEAD doesn't cover it.
	sh(spare.dir, "switch", "-q", "-c", "spare-two", "main");
	commit(spare.dir, "spare two", { "two.txt": "two" });
	sh(spare.dir, "switch", "-q", "spare-name");
	const repos = [same.dir, other.dir, offline.dir, within.dir, spare.dir];
	const before = snapshot(repos);

	const gh = fakeGh({
		"acme/widgets:same-name": [{ number: 41, state: "MERGED", head: same.sha }],
		[`acme/widgets:commit:${other.sha}`]: [{ number: 42, state: "MERGED", head: other.sha, name: "pushed-as" }],
		// A PR that merely holds the commit, its head another: not this copy's.
		[`acme/widgets:commit:${within.sha}`]: [{ number: 43, state: "MERGED", head: "e".repeat(40), name: "later" }],
		[`acme/widgets:commit:${spare.sha}`]: [{ number: 44, state: "MERGED", head: spare.sha, name: "spare-pushed" }],
	}, { [`acme/gadgets:commit:${offline.sha}`]: "error connecting to api.github.com" });
	const env = { ...process.env, NOSEDIVE_USER_DIR: user, NOSEDIVE_HERO: "", KATY_PR_PROVIDER: "" };
	const audit = await runCommand("worktrees", { audit: true, dirs: [scratch] }, { cwd: h.dir, env, run: gh.run, now: () => Date.now() + 2 * 3_600_000 });
	assert.equal(snapshot(repos), before, "no ref, HEAD, config or status changed");
	const rows = audit.rows as AuditRow[];
	const at = (entry: string) => {
		const r = row(rows, entry);
		return [r.pr.id ?? null, r.pr.state, r.landed, r.verdict, r.reason];
	};
	const searched = (sha: string) => gh.calls.filter((c) => c[1] === "api" && c[2]!.includes(`/commits/${sha}/`)).length;

	// Its own name's PR merged at this HEAD: SAFE with no second lookup.
	assert.deepEqual(at("scratch/same"), ["41", "merged", "merged", "SAFE", "PR 41 merged at this HEAD; its 1 local commit already upstream"]);
	assert.equal(searched(same.sha), 0);
	// Another name: HEAD's sha finds the merged PR whose head it is, once.
	assert.deepEqual(at("scratch/other"), ["42", "merged", "merged", "SAFE", "PR 42 merged at this HEAD; its 1 local commit already upstream"]);
	assert.equal(row(rows, "scratch/other").pr.url, "https://github.com/acme/widgets/pull/42");
	assert.equal(searched(other.sha), 1);
	// No network: today's CHECK, as it was.
	assert.deepEqual(at("scratch/offline"), [null, "none", "unpushed", "CHECK", "1 unpushed commit with no upstream equivalent"]);
	assert.equal(searched(offline.sha), 1);
	// A PR whose head is another commit, or a clone whose other branch holds work HEAD lacks: CHECK.
	assert.deepEqual(at("scratch/within"), [null, "none", "unpushed", "CHECK", "1 unpushed commit with no upstream equivalent"]);
	assert.deepEqual(at("scratch/spare"), [null, "none", "unpushed", "CHECK", "2 unpushed commits with no upstream equivalent"]);
	assert.equal(searched(spare.sha), 0, "no lookup for a clone that can't be SAFE");
});

test("mergedByHead finds only a merged PR whose head is the commit; a failed gh is unknown", async () => {
	const seen: { args: string[]; timeoutMs?: number }[] = [];
	const gh = ghProvider({ host: "github", owner: "o", repo: "r" }, async (_cmd, args, opts) => {
		seen.push({ args, ...(opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) });
		if (args[1]!.includes("c".repeat(40))) return { code: 1, stdout: "", stderr: `gh: No commit found for SHA: ${"c".repeat(40)} (HTTP 422)` };
		const pr = (n: number, head: string, merged: boolean) => ({ number: n, state: "closed", merged_at: merged ? "2026-01-01T00:00:00Z" : null, html_url: `u${n}`, head: { sha: head, ref: `b${n}` }, base: { ref: "main" } });
		return { code: 0, stderr: "", stdout: JSON.stringify([pr(5, "f".repeat(40), true), pr(6, "a".repeat(40), true), pr(7, "b".repeat(40), false)]) };
	});
	assert.deepEqual(await gh.mergedByHead!("a".repeat(40)), { status: "found", id: "6", state: "merged", url: "u6", target: "main", head: "a".repeat(40) });
	assert.deepEqual(await gh.mergedByHead!("b".repeat(40)), { status: "none" }, "closed unmerged at the commit is no merged PR");
	assert.deepEqual(await gh.mergedByHead!("c".repeat(40)), { status: "none" }, "a commit the host doesn't have is in no PR");
	assert.deepEqual(seen[0], { args: ["api", `repos/o/r/commits/${"a".repeat(40)}/pulls?per_page=${HEAD_LOOKUP_LIMIT}`], timeoutMs: HEAD_LOOKUP_MS });
	// Not a full object id: never reaches gh.
	const calls = seen.length;
	assert.equal((await gh.mergedByHead!("HEAD/../../x")).status, "unknown");
	assert.equal(seen.length, calls);
	// GitHub Enterprise: the host goes as --hostname.
	const ghe = ghProvider({ host: "github", owner: "o", repo: "r", hostname: "git.example.com" }, async (_cmd, args) => ({ code: 0, stderr: "", stdout: JSON.stringify(args.slice(0, 3)) === JSON.stringify(["api", "--hostname", "git.example.com"]) ? "[]" : "x" }));
	assert.deepEqual(await ghe.mergedByHead!("a".repeat(40)), { status: "none" });
	// A full page of PRs that merely hold the commit may hide the one at it: unknown, never none.
	const full = ghProvider({ host: "github", owner: "o", repo: "r" }, async () => ({ code: 0, stderr: "", stdout: JSON.stringify(Array.from({ length: HEAD_LOOKUP_LIMIT }, (_, i) => ({ number: 100 + i, merged_at: "2026-01-01T00:00:00Z", head: { sha: "f".repeat(40) }, base: { ref: "main" } }))) }));
	assert.equal((await full.mergedByHead!("a".repeat(40))).status, "unknown");
	const off = ghProvider({ host: "github", owner: "o", repo: "r" }, async () => ({ code: "TIMEOUT", stderr: "", stdout: "" }));
	assert.deepEqual(await off.mergedByHead!("a".repeat(40)), { status: "unknown", hint: "gh timed out" });
});

test("byBranch asks for open PRs first, so an older open one is never lost behind newer closed ones", async () => {
	const states: string[] = [];
	const gh = ghProvider({ host: "github", owner: "o", repo: "r" }, async (_cmd, args) => {
		const state = args[args.indexOf("--state") + 1]!;
		states.push(state);
		const closed = Array.from({ length: 20 }, (_, i) => ({ number: 100 + i, state: "CLOSED", url: "u", headRefName: "x", baseRefName: "main" }));
		return { code: 0, stderr: "", stdout: JSON.stringify(state === "open" ? [{ number: 4, state: "OPEN", url: "u", headRefName: "x", baseRefName: "main" }] : closed) };
	});
	assert.equal(((await gh.byBranch("x")) as { id: string }).id, "4");
	assert.deepEqual(states, ["open"]);
	const none = ghProvider({ host: "github", owner: "o", repo: "r" }, async () => ({ code: 0, stderr: "", stdout: "[]" }));
	assert.deepEqual(await none.byBranch("x"), { status: "none" });
});

test("byBranch carries the head the host has for the PR", async () => {
	const gh = ghProvider({ host: "github", owner: "o", repo: "r" }, async () => ({ code: 0, stderr: "", stdout: JSON.stringify([{ number: 4, state: "OPEN", url: "u", headRefName: "x", baseRefName: "main", headRefOid: "abc123" }]) }));
	assert.deepEqual(await gh.byBranch("x"), { status: "found", id: "4", state: "open", url: "u", target: "main", head: "abc123" });
	const az = azProvider({ host: "ado", org: "a", project: "p", repo: "r" }, async () => ({ code: 0, stderr: "", stdout: JSON.stringify([{ pullRequestId: 4, status: "active", sourceRefName: "refs/heads/x", targetRefName: "refs/heads/main", lastMergeSourceCommit: { commitId: "def456" } }]) }));
	assert.equal(((await az.byBranch("x")) as { head: string }).head, "def456");
});

test("worktrees needs --audit", async () => {
	const h = rosterHero();
	await assert.rejects(runCommand("worktrees", {}, { cwd: h.dir, env: { ...process.env, NOSEDIVE_HERO: "" } }), /Give --audit/);
});

test("byBranch finds a branch's PR in any state and into any target: an open one first, else the newest", async () => {
	const pr = (o: Partial<FakePr> & { id: string; branch: string }): FakePr => ({ title: "t", body: "b", draft: false, target: "main", state: "open", ...o });
	const prs = [pr({ id: "5", branch: "x", state: "closed", target: "dev" }), pr({ id: "7", branch: "x", state: "merged" }), pr({ id: "3", branch: "y", state: "open", target: "release" }), pr({ id: "9", branch: "y", state: "merged" })];
	for (const provider of [ghProvider({ host: "github", owner: "o", repo: "r" }, fakeHost(prs).run), azProvider({ host: "ado", org: "a", project: "p", repo: "r" }, fakeHost(prs).run)]) {
		assert.deepEqual(await provider.byBranch("x"), { status: "found", id: "7", state: "merged", url: provider.name === "gh" ? "https://github.com/o/hero/pull/7" : "https://dev.azure.com/a/p/_git/r/pullrequest/7", target: "main", head: "" }, provider.name);
		assert.equal(((await provider.byBranch("y")) as { id: string }).id, "3", `${provider.name}: the open one beats a newer merged one`);
		assert.deepEqual(await provider.byBranch("z"), { status: "none" });
	}
	const out = await ghProvider({ host: "github", owner: "o", repo: "r" }, fakeHost([], { list: "gh auth login" }).run).byBranch("x");
	assert.equal(out.status, "unknown");
});

test("statusCounts reads porcelain -z: staged, modified, untracked and conflicts; a rename's old path skipped", () => {
	assert.deepEqual(statusCounts(["M  a", " M b", "MM c", "?? d", "UU e", "AA f", "R  new", "old", ""].join("\0")), { staged: 3, modified: 2, untracked: 1, conflicts: 2 });
	assert.deepEqual(statusCounts(""), { staged: 0, modified: 0, untracked: 0, conflicts: 0 });
	assert.deepEqual(statusCounts("!! .env\0"), { staged: 0, modified: 0, untracked: 0, conflicts: 0 }, "an ignored path is no change");
	assert.deepEqual(statusPaths(["M  a", "R  new", "old", "!! .env", "!! node_modules/", ""].join("\0")), { changed: ["a", "new"], ignored: [".env", "node_modules/"] });
	assert.deepEqual(ignoredWork([".env", "node_modules/", "web/dist/", "build", "notes/scratch.md", "coverage/x"]), [".env", "notes/scratch.md"]);
});

test("a loose file belongs to the longest entry name it starts with", () => {
	assert.equal(ownerOfFile("w-open.pr.md", ["w", "w-open", "w-op"]), "w-open");
	assert.equal(ownerOfFile("w-open-issue.md", ["w-open", "w-open-issue"]), "w-open-issue");
	assert.equal(ownerOfFile("w-openly.md", ["w-open"]), null);
	assert.equal(ownerOfFile("stray.txt", ["w-open"]), null);
});
