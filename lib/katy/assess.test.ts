import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assessCommand, assessmentDue, azSource, chunksFor, newestAssessment, ghSource, katyMetrics, linkAllowed, plannedBranches, pull, renderReport, runBig, targetOf, trunkHealth, unsafeLines, windowsFor, writeReport, type Pull } from "./assess.ts";
import { runCommand } from "./commands.ts";
import { findHero } from "./hero.ts";
import { parseOrigin, providerFor, type Runner } from "./pr.ts";
import { makeHero } from "./test-hero.ts";
import { commit, fakeHost, sh, team } from "./test-team.ts";

// No test reaches GitHub or Azure DevOps: gh and az are fakes answering by their arguments, and the trunk is a temp bare remote.

const NOW = Date.parse("2026-12-09T12:00:00Z");
const iso = (d: string) => `${d}T10:00:00Z`;

/** A fake CLI: the first rule whose words all appear in the call answers; anything else fails. */
function fake(rules: [string[], { code?: number | string; stdout?: unknown; stderr?: string }][], calls: string[][] = []): Runner {
	return async (cmd, args) => {
		calls.push([cmd, ...args]);
		const line = [cmd, ...args];
		for (const [words, answer] of rules) {
			if (words.every((w) => line.includes(w))) return { code: answer.code ?? 0, stdout: typeof answer.stdout === "string" ? answer.stdout : JSON.stringify(answer.stdout ?? ""), stderr: answer.stderr ?? "" };
		}
		// az's repo lookup (its id and default branch), unless a rule above answers it.
		if (cmd === "az" && args[0] === "repos" && args[1] === "show") return { code: 0, stdout: JSON.stringify({ id: "00000000-0000-4000-8000-0000000000a2", defaultBranch: "refs/heads/main" }), stderr: "" };
		return { code: 1, stdout: "", stderr: `unexpected ${line.join(" ")}` };
	};
}

/** Registers repo docs in a hero, committed, with a `katy` repo doc first (its commit day is when katy came). */
function repos(hero: string, list: { id: string; name: string; origin: string; trunk?: string }[]) {
	mkdirSync(join(hero, ".nosedive", "repos"), { recursive: true });
	for (const r of list) {
		writeFileSync(join(hero, ".nosedive", "repos", `${r.id}.md`), `---\nkind: repo\nid: ${r.id}\nname: ${r.name}\ngist: "${r.name}"\nscopes: []\nmeta:\n  remotes:\n    origin: ${r.origin}\n${r.trunk ? `  trunk: ${r.trunk}\n` : ""}---\n\n# ${r.name}\n`);
	}
}

const GH_PRS = [
	// Baseline (before 2026-11-11): one plain PR, reviewed twice with changes requested.
	{ number: 1, url: "https://github.com/acme/app/pull/1", title: "Add the widget", headRefName: "feature/widget", createdAt: iso("2026-10-01"), mergedAt: iso("2026-10-03"), author: { login: "annx9" }, files: [{ path: "src/widget.ts" }], reviews: [{ author: { login: "bobx9" }, state: "CHANGES_REQUESTED", body: "secret-ish review text" }, { author: { login: "bobx9" }, state: "CHANGES_REQUESTED", body: "" }, { author: { login: "bobx9" }, state: "APPROVED", body: "" }], comments: [{ author: { login: "bobx9" }, body: "a comment" }, { author: { login: "annx9" }, body: "mine" }, { author: { login: "dependabot[bot]" }, body: "bot" }] },
	// This period (2026-11-25..2026-12-10): a PR, a follow-up fix touching its file, and a revert.
	{ number: 7, url: "https://github.com/acme/app/pull/7", title: "Speed up the grid", headRefName: "features/grid", createdAt: iso("2026-11-26"), mergedAt: iso("2026-11-27"), author: { login: "annx9" }, files: [{ path: "src/grid.ts" }], reviews: [], comments: [] },
	{ number: 8, url: "https://github.com/acme/app/pull/8", title: "fix: grid crash on empty rows", headRefName: "fix/grid", createdAt: iso("2026-11-28"), mergedAt: iso("2026-11-29"), author: { login: "annx9" }, files: [{ path: "src/grid.ts" }], reviews: [], comments: [] },
	{ number: 9, url: "https://github.com/acme/app/pull/9", title: "Revert \"Speed up the grid\"", headRefName: "revert-7-features/grid", createdAt: iso("2026-12-01"), mergedAt: iso("2026-12-01"), author: { login: "annx9" }, files: [{ path: "src/grid.ts" }], reviews: [], comments: [] },
];
const GH_TRUNK = [
	{ conclusion: "success", createdAt: "2026-11-26T00:00:00Z", updatedAt: "2026-11-26T01:00:00Z", workflowName: "ci", headBranch: "main", status: "completed" },
	{ conclusion: "failure", createdAt: "2026-11-27T00:00:00Z", updatedAt: "2026-11-27T01:00:00Z", workflowName: "ci", headBranch: "main", status: "completed" },
	{ conclusion: "failure", createdAt: "2026-11-27T02:00:00Z", updatedAt: "2026-11-27T03:00:00Z", workflowName: "ci", headBranch: "main", status: "completed" },
	{ conclusion: "success", createdAt: "2026-11-27T05:00:00Z", updatedAt: "2026-11-27T07:00:00Z", workflowName: "ci", headBranch: "main", status: "completed" },
];
const GH_PR_RUNS = [{ conclusion: "failure", createdAt: "2026-11-28T12:00:00Z", headBranch: "fix/grid", status: "completed" }, { conclusion: "success", createdAt: "2026-11-28T13:00:00Z", headBranch: "fix/grid", status: "completed" }];

const ghRules = (): Parameters<typeof fake>[0] => [
	[["gh", "pr", "list", "acme/app"], { stdout: GH_PRS }],
	[["gh", "run", "list", "acme/app", "push"], { stdout: GH_TRUNK }],
	[["gh", "run", "list", "acme/app", "pull_request"], { stdout: GH_PR_RUNS }],
];

test("windows: 14 days each, ending tomorrow, back to the baseline's end, at most six", () => {
	assert.deepEqual(windowsFor("2026-11-11", NOW), [{ from: "2026-11-12", to: "2026-11-26" }, { from: "2026-11-26", to: "2026-12-10" }], "a 1-day stub is left out");
	assert.deepEqual(windowsFor("2026-11-02", NOW)[0], { from: "2026-11-02", to: "2026-11-12" }, "the oldest is cut at the baseline's end");
	assert.deepEqual(windowsFor("2026-12-08", NOW), [{ from: "2026-12-08", to: "2026-12-10" }], "a stub that is all there is stays");
	assert.equal(windowsFor("2025-01-01", NOW).length, 6);
});

test("ssh:// Azure DevOps origins, as team heroes clone, are read (katy:pr's provider too)", () => {
	assert.deepEqual(parseOrigin("ssh://example-org@vs-ssh.visualstudio.com/v3/example-org/example-project/nosedive"), { host: "ado", org: "example-org", project: "example-project", repo: "nosedive" });
	assert.deepEqual(parseOrigin("git@ssh.dev.azure.com:v3/o/p/r"), { host: "ado", org: "o", project: "p", repo: "r" });
});

test("gh: every metric per window and baseline, with counts and links only kept", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	// A dive of the hero named features/grid as its work branch a day before it merged: plan to merge 48 h... from this commit's time.
	mkdirSync(join(hero, "kb"), { recursive: true });
	writeFileSync(join(hero, "kb", "dive.md"), "---\nkind: dive\nid: x\nscopes:\n  - 01a25000-0000-7000-8000-0000000000a1:\n      work-branch: features/grid\n---\n");
	spawnSync("git", ["-C", hero, "add", "-A"]);
	spawnSync("git", ["-C", hero, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "dive"], { env: { ...process.env, GIT_COMMITTER_DATE: "2026-11-25T10:00:00Z", GIT_AUTHOR_DATE: "2026-11-25T10:00:00Z" } });
	const calls: string[][] = [];
	const run = fake(ghRules(), calls);
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", run });
	assert.deepEqual(p.unread, []);
	assert.deepEqual(p.baseline, { from: "2026-08-13", until: "2026-11-11" });
	const app = p.repos[0]!;
	assert.equal(app.provider, "gh");
	assert.deepEqual(app.baseline, { merged: 1, reverts: 0, fixes: 0, followUpFixes: 0, trunkRuns: 0, trunkFailed: 0, redSpells: 0, hoursRed: 0, reviewRounds: 2, reviewerComments: 2, checkCatches: 0, openToMerge: 48, planToMerge: null, planned: 0 });
	const now = app.windows[app.windows.length - 1]!;
	assert.deepEqual(now, { merged: 3, reverts: 1, fixes: 1, followUpFixes: 1, trunkRuns: 4, trunkFailed: 2, redSpells: 1, hoursRed: 6, reviewRounds: 0, reviewerComments: 0, checkCatches: 1, openToMerge: 24, planToMerge: 48, planned: 1 });
	assert.deepEqual(app.links, { reverts: ["https://github.com/acme/app/pull/9"], followUpFixes: ["https://github.com/acme/app/pull/8"] });
	// The draft keeps no title, branch, file path, author or comment text.
	const draft = readFileSync(p.draft, "utf8");
	for (const leak of ["Speed up", "grid crash", "features/grid", "src/grid.ts", "annx9", "bobx9", "secret-ish", "a comment"]) assert.equal(draft.includes(leak), false, `draft holds ${leak}`);
	assert.ok(calls.every(([cmd]) => cmd === "gh"));
});

test("az: threads give review rounds and comments (cached as counts), runs filtered to the repo; no files, so no follow-up fixes", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000b1", name: "svc", origin: "ssh://org@vs-ssh.visualstudio.com/v3/org/Proj/svc", trunk: "master" }]);
	const prs = [
		{ pullRequestId: 41, title: "Hotfix: null ref", sourceRefName: "refs/heads/hotfix/null", creationDate: iso("2026-12-01"), closedDate: iso("2026-12-02"), createdBy: { id: "u1", uniqueName: "ann@corp.example" } },
		{ pullRequestId: 40, title: "Old", sourceRefName: "refs/heads/feature/old", creationDate: iso("2025-01-01"), closedDate: iso("2025-01-02"), createdBy: { id: "u1", uniqueName: "ann@corp.example" } },
	];
	const threads = { value: [
		{ properties: { CodeReviewThreadType: { $value: "VoteUpdate" }, CodeReviewVoteResult: { $value: "-5" } }, comments: [{ commentType: "system", author: { id: "u2" } }] },
		{ properties: {}, comments: [{ commentType: "text", author: { id: "u2", uniqueName: "bob@corp.example" }, content: "private words" }, { commentType: "text", author: { id: "u1" } }] },
	] };
	const runs = [
		{ status: "completed", result: "failed", reason: "pullRequest", sourceBranch: "refs/pull/41/merge", startTime: iso("2026-12-01"), finishTime: iso("2026-12-01"), repository: { name: "svc" } },
		{ status: "completed", result: "failed", reason: "pullRequest", sourceBranch: "refs/pull/41/merge", startTime: iso("2026-12-01"), finishTime: iso("2026-12-01"), repository: { name: "other" } },
		{ status: "completed", result: "succeeded", reason: "individualCI", sourceBranch: "refs/heads/master", startTime: iso("2026-12-02"), finishTime: iso("2026-12-02"), definition: { name: "ci" }, repository: { name: "svc" } },
	];
	const calls: string[][] = [];
	const run = fake([
		[["az", "devops", "invoke", "pullRequests"], { stdout: prs }],
		[["az", "devops", "invoke", "pullRequestId=41"], { stdout: threads }],
		[["az", "devops", "invoke", "builds", "reasonFilter=pullRequest"], { stdout: runs.filter((r) => r.reason === "pullRequest") }],
		[["az", "devops", "invoke", "builds", "branchName=refs/heads/master"], { stdout: runs }],
	], calls);
	const cache = join(hero, ".nosedive", "local", "katy", "assess", "cache");
	const h = findHero(hero);
	const p = await pull(h, { now: NOW, baselineUntil: "2026-11-11", sources: { gh: ghSource(run), az: azSource(run, cache) } });
	const svc = p.repos[0]!;
	const w = svc.windows[svc.windows.length - 1]!;
	assert.deepEqual([w.merged, w.fixes, w.followUpFixes, w.reviewRounds, w.reviewerComments, w.checkCatches, w.trunkRuns, w.trunkFailed], [1, 1, null, 1, 1, 1, 1, 0]);
	assert.deepEqual(svc.links.reverts, []);
	assert.equal(calls.filter((c) => c.includes("pullRequestThreads")).length, 1, "only PRs since the baseline's start are read");
	const cached = readFileSync(join(cache, "az", "org", "Proj", "svc", "41.json"), "utf8");
	assert.deepEqual(JSON.parse(cached), { rounds: 1, comments: 1 });
	await pull(h, { now: NOW, baselineUntil: "2026-11-11", sources: { gh: ghSource(run), az: azSource(run, cache) } });
	assert.equal(calls.filter((c) => c.includes("pullRequestThreads")).length, 1, "a merged PR's threads come from the cache the second time");
	assert.equal(readFileSync(p.draft, "utf8").includes("private words") || readFileSync(p.draft, "utf8").includes("corp.example"), false);
});

test("a missing or logged-out CLI lists its repos as unread, with the fix, and the rest are still assessed", async () => {
	const hero = makeHero();
	repos(hero, [
		{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" },
		{ id: "01a25000-0000-7000-8000-0000000000b1", name: "svc", origin: "https://dev.azure.com/org/Proj/_git/svc", trunk: "master" },
		{ id: "01a25000-0000-7000-8000-0000000000c1", name: "web", origin: "https://github.com/acme/web.git", trunk: "main" },
		{ id: "01a25000-0000-7000-8000-0000000000d1", name: "odd", origin: "https://gitlab.com/x/y.git" },
	]);
	const run = fake([
		...ghRules(),
		[["gh", "pr", "list", "acme/web"], { code: 4, stderr: "To get started with GitHub CLI, please run:  gh auth login" }],
		[["az"], { code: "ENOENT" }],
	]);
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", run });
	assert.deepEqual(p.repos.map((r) => r.repo), ["app"]);
	assert.deepEqual(p.unread.map((u) => u.repo).sort(), ["odd", "svc", "web"]);
	assert.match(p.unread.find((u) => u.repo === "web")!.why, /gh isn't logged in: run gh auth login/);
	assert.match(p.unread.find((u) => u.repo === "svc")!.why, /az CLI isn't installed/);
	assert.match(p.unread.find((u) => u.repo === "odd")!.why, /neither GitHub nor Azure DevOps/);
});

test("repos: the hero's own and the capes it wears are left out by default; the newest assessment's list sticks", async () => {
	const t = team(1, "https://github.com/acme/hero.git");
	try {
		const main = t.machines[0]!.main;
		repos(main, [
			{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" },
			{ id: "01a25000-0000-7000-8000-0000000000e1", name: "self", origin: "git@github.com:acme/hero.git" },
			{ id: "01a25000-0000-7000-8000-0000000000f1", name: "katy", origin: "https://github.com/KnowBoss/nosedive-katy.git" },
		]);
		mkdirSync(join(main, ".nosedive", "capes"), { recursive: true });
		writeFileSync(join(main, ".nosedive", "capes", "manifest.json"), JSON.stringify([{ repo: "01a25000-0000-7000-8000-0000000000f1" }]));
		commit(main, "katy comes", { ".nosedive/repos/01a25000-0000-7000-8000-0000000000f1.md": readFileSync(join(main, ".nosedive", "repos", "01a25000-0000-7000-8000-0000000000f1.md"), "utf8") });
		const run = fake(ghRules());
		// The katy repo doc was committed just now: the pull runs now too, whatever today is.
		const p = await pull(findHero(main), { now: Date.now(), run });
		assert.deepEqual(p.repos.map((r) => r.repo), ["app"]);
		assert.equal(p.baseline.until, new Date().toISOString().slice(0, 10), "the katy repo doc's first commit is when katy came");
	} finally {
		t.done();
	}
});

test("katy's own log: the pilot overruling a recommendation, denying an approval, declining a proposal, retracting", () => {
	const at = "2026-12-01T00:00:00Z";
	const log = [
		{ kind: "message", id: "m1", at, from: "pilot", text: "hi", user: "test-pilot" },
		{ kind: "question", id: "q1", at, text: "Which?", options: [{ id: "o1", label: "A" }, { id: "o2", label: "B" }], recommended: "o1", session: "s" },
		// Katy logs `recommended` as the option's id: the pilot taking it is no overrule.
		{ kind: "question", id: "q2", at, text: "Which again?", options: [{ id: "o3", label: "C" }, { id: "o4", label: "D" }], recommended: "o3", session: "s" },
		{ kind: "answer", id: "a2", at, question: "q2", option: "o3", user: "test-pilot" },
		{ kind: "answer", id: "a1", at, question: "q1", option: "o2", user: "test-pilot" },
		{ kind: "signal", id: "g1", at, type: "approval", data: { approval: "x", outcome: "deny", command: "git push" } },
		{ kind: "signal", id: "g2", at, type: "request", data: { action: "find-work-decline" } },
		{ kind: "withdraw", at, id: "m1", retract: "r1" },
		{ kind: "message", id: "m0", at: "2026-01-01T00:00:00Z", from: "pilot", text: "old", user: "test-pilot" },
	].map((e) => JSON.stringify(e)).join("\n");
	assert.deepEqual(katyMetrics(log, { from: "2026-11-26", to: "2026-12-10" }), { pilotMessages: 1, questions: 2, overruled: 1, denied: 1, declined: 1, retracted: 1, mootCatches: null });
});

test("what a write-up may say: no secrets, emails, code, quotes or links outside the assessed repos", () => {
	const hosts = ["gh:acme/app", "ado:org/proj/svc"];
	assert.deepEqual(unsafeLines("- Reverts fell from 4 to 1 per 100 merged ([#9](https://github.com/acme/app/pull/9)).\n- Trunk red 6 h: https://dev.azure.com/org/Proj/_git/svc/pullrequest/41", { hosts }), []);
	const bad = (text: string) => unsafeLines(text, { hosts, secrets: ["s3cr3t-brij-token"] }).map((u) => u.why).join(" ");
	assert.match(bad("token: ghp_abcdefghijklmnopqrstuvwxyz0123"), /GitHub token/);
	assert.match(bad("ask ann@corp.example"), /email/);
	assert.match(bad("```\ncode\n```"), /code/);
	assert.match(bad("> the reviewer said"), /quotes/);
	assert.match(bad("see https://github.com/acme/other/pull/1"), /links to/);
	assert.match(bad("the token s3cr3t-brij-token"), /redacts/);
	assert.match(bad("AccountKey=abcdefghijklmnopqrstuvwxyz0123456789"), /connection string/);
	assert.match(bad("x".repeat(7000)), /over 6000/);
	assert.equal(linkAllowed("https://github.com/acme/app/actions/runs/1", hosts), true);
	assert.equal(linkAllowed("https://github.com/acme/application", hosts), false);
});

function pulled(): Pull {
	return {
		assessed: "2026-12-09", every: 14, baseline: { from: "2026-08-13", until: "2026-11-11" }, windows: [{ from: "2026-11-26", to: "2026-12-10" }], period: { from: "2026-11-26", to: "2026-12-10" },
		repos: [{ repo: "app", id: "x", provider: "gh", trunk: "main", baseline: { merged: 1, reverts: 0, fixes: 0, followUpFixes: 0, trunkRuns: null, trunkFailed: null, redSpells: null, hoursRed: null, reviewRounds: 2, reviewerComments: 2, checkCatches: 0, openToMerge: 48, planToMerge: null, planned: 0 }, windows: [{ merged: 3, reverts: 1, fixes: 1, followUpFixes: 1, trunkRuns: 4, trunkFailed: 2, redSpells: 1, hoursRed: 6, reviewRounds: 0, reviewerComments: 0, checkCatches: 1, openToMerge: 24, planToMerge: 48, planned: 1 }], links: { reverts: ["https://github.com/acme/app/pull/9"], followUpFixes: [] }, notes: [] }],
		unread: [{ repo: "svc", why: "az isn't logged in: run az login (and az extension add -n azure-devops)", code: "az-logged-out" }], katy: null, hosts: ["gh:acme/app"],
	};
}

test("the report: katy's kind and meta, findings, a table per repo, unread repos", () => {
	const doc = renderReport(pulled(), "- Reverts are up.", { id: "01a25000-0000-7000-8000-000000000123", heroRoot: "kb/root.md" });
	assert.equal(doc.path, "kb/01a25000-0000-7000-8000-000000000123.md");
	assert.match(doc.text, /^kind: katy:assessment\nid: 01a25000-0000-7000-8000-000000000123\nname: quality-2026-12-09\n/m);
	assert.match(doc.text, /^ {2}assessed: "2026-12-09"$/m);
	assert.match(doc.text, /^ {4}- "app"$/m);
	assert.match(doc.text, /^ {4}- repo: "svc"$/m);
	assert.match(doc.text, /^ {2}- kb\/root\.md:\n {6}rel: assesses$/m);
	assert.match(doc.text, /^## Findings\n\n- Reverts are up\.$/m);
	assert.match(doc.text, /^\| Reverts per 100 merged \| 0 \| 33\.3 \|$/m);
	assert.match(doc.text, /^\| Trunk CI runs failed \(of runs\) \| n\/a \| 2 of 4 \|$/m);
	assert.match(doc.text, /This period: reverts \[#9\]\(https:\/\/github\.com\/acme\/app\/pull\/9\)\./);
	assert.match(doc.text, /^- svc: az isn't logged in/m);
});

/** A team hero on a bare remote with the last pull's draft in place. */
function withDraft(t: ReturnType<typeof team>) {
	const main = t.machines[0]!.main;
	const hero = findHero(main);
	const dir = join(hero.local, "katy", "assess");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "2026-12-09.json"), JSON.stringify(pulled()));
	writeFileSync(join(dir, "latest.json"), JSON.stringify({ draft: join(dir, "2026-12-09.json"), at: NOW }));
	return { main, hero };
}

test("--write commits the doc alone on a branch of its own for the trunk's PR, never pushing the trunk or touching the pilot's checkout, and onboard stops saying due", async () => {
	const t = team(1);
	try {
		const { main, hero } = withDraft(t);
		const trunkBefore = sh(t.remote, "rev-parse", "main");
		sh(main, "checkout", "-q", "-b", "nosedive/effort/x");
		writeFileSync(join(main, "wip.txt"), "the pilot's work in progress\n");
		const before = { head: sh(main, "rev-parse", "HEAD"), branch: sh(main, "branch", "--show-current"), status: sh(main, "status", "--porcelain") };
		assert.equal((await assessmentDue(main, NOW)).due, true, "none yet: due");
		const w = await writeReport(hero, "- Reverts are up: [#9](https://github.com/acme/app/pull/9).", { now: NOW });
		assert.equal(w.pushed, true);
		assert.equal(w.retried, false);
		assert.deepEqual({ head: sh(main, "rev-parse", "HEAD"), branch: sh(main, "branch", "--show-current"), status: sh(main, "status", "--porcelain") }, before);
		const remote = (...args: string[]) => sh(t.remote, ...args);
		assert.deepEqual([w.branch, w.into, w.created], ["nosedive/katy/assess/2026-12-09", "main", true]);
		assert.equal(remote("rev-parse", "main"), trunkBefore, "the trunk is never pushed");
		assert.equal(remote("rev-parse", w.branch), w.commit);
		assert.equal(remote("rev-parse", `${w.branch}^`), trunkBefore, "made from the trunk's tip");
		assert.equal(remote("log", "-1", "--format=%s", w.branch), "root(hero): quality report 2026-11-26..2026-12-10");
		assert.equal(remote("diff-tree", "--no-commit-id", "--name-only", "-r", w.branch), w.path, "the commit holds only the doc");
		assert.match(remote("show", `${w.branch}:${w.path}`), /^kind: katy:assessment$/m);
		assert.deepEqual((await newestAssessment(main, undefined, undefined, { now: NOW }))?.repos, ["app", "svc"], "the next pull assesses the same repos, the unread ones included");
		assert.equal((await newestAssessment(main, undefined, undefined, { now: NOW }))?.until, "2026-11-11", "and the same baseline");
		const due = await assessmentDue(main, NOW);
		assert.deepEqual([due.due, due.ageDays, due.last?.path], [false, 0, w.path]);
		assert.equal((await assessmentDue(main, NOW + 14 * 86_400_000)).due, true, "14 days on: due again");
		// Without KATY.md's Quality assessment section the hero hasn't opted in: onboard and status list no chore.
		const onboard = await runCommand("onboard", {}, { cwd: main, now: () => NOW });
		assert.deepEqual(onboard.due, []);
		const status = await runCommand("status", {}, { cwd: main, now: () => NOW });
		assert.deepEqual(status.due, []);
	} finally {
		t.done();
	}
});

test("--write rebuilds on the new tip and pushes once more when its branch moved; a refusal says so; nothing is forced", async () => {
	const t = team(2);
	try {
		const { main, hero } = withDraft(t);
		const other = t.machines[1]!.main;
		// The first push races another machine's: a pre-push hook lands its commit on the report branch first, once.
		const hook = join(main, ".git", "hooks", "pre-push");
		writeFileSync(hook, `#!/bin/sh\nif [ ! -f "${main}/.raced" ]; then touch "${main}/.raced"; git -C "${other}" -c user.name=o -c user.email=o@example.com commit -q --allow-empty -m other; git -C "${other}" push -q origin HEAD:refs/heads/nosedive/katy/assess/2026-12-09; exit 0; fi\nexit 0\n`);
		chmodSync(hook, 0o755);
		const w = await writeReport(hero, "- Fine.", { now: NOW });
		assert.deepEqual([w.pushed, w.retried], [true, true]);
		assert.equal(sh(t.remote, "log", "-1", "--format=%s", `${w.branch}^`), "other", "built on the other machine's commit, not over it");
	} finally {
		t.done();
	}
});

test("--write fails `refused` when origin refuses the push, and the trunk stays as it was", async () => {
	const t = team(1);
	try {
		const { hero } = withDraft(t);
		const tip = sh(t.remote, "rev-parse", "main");
		writeFileSync(join(t.remote, "hooks", "pre-receive"), "#!/bin/sh\necho 'TF402455: Pushes to this branch are not permitted' >&2\nexit 1\n");
		chmodSync(join(t.remote, "hooks", "pre-receive"), 0o755);
		await assert.rejects(writeReport(hero, "- Fine.", { now: NOW }), (e: { code?: string }) => e.code === "refused");
		assert.equal(sh(t.remote, "rev-parse", "main"), tip);
	} finally {
		t.done();
	}
});

test("--write works on a hero whose trunk refuses direct pushes: the report goes up on its own branch", async () => {
	const t = team(1);
	try {
		const { hero } = withDraft(t);
		const tip = sh(t.remote, "rev-parse", "main");
		writeFileSync(join(t.remote, "hooks", "pre-receive"), "#!/bin/sh\nwhile read old new ref; do [ \"$ref\" = refs/heads/main ] && { echo 'pushes to the trunk are not permitted' >&2; exit 1; }; done\nexit 0\n");
		chmodSync(join(t.remote, "hooks", "pre-receive"), 0o755);
		const w = await writeReport(hero, "- Fine.", { now: NOW });
		assert.deepEqual([w.pushed, w.branch, w.into], [true, "nosedive/katy/assess/2026-12-09", "main"]);
		assert.equal(sh(t.remote, "rev-parse", "main"), tip);
		assert.equal(sh(t.remote, "log", "-1", "--format=%s", w.branch), "root(hero): quality report 2026-11-26..2026-12-10");
	} finally {
		t.done();
	}
});

test("--write refuses an unsafe write-up and pushes nothing; --dry-run prints the doc", async () => {
	const t = team(1);
	try {
		const { hero } = withDraft(t);
		const tip = sh(t.remote, "rev-parse", "main");
		await assert.rejects(writeReport(hero, "- The reviewer wrote:\n> please rename\n- mail ann@corp.example", { now: NOW }), (e: { code?: string; details?: { lines: unknown[] } }) => e.code === "unsafe" && e.details!.lines.length === 2);
		const dry = await writeReport(hero, "- Fine.", { now: NOW, dryRun: true });
		assert.equal(dry.pushed, false);
		assert.match(dry.text!, /^# Quality assessment 2026-11-26 to 2026-12-10$/m);
		assert.equal(sh(t.remote, "rev-parse", "main"), tip);
		await assert.rejects(writeReport(hero, "- Fine.", { now: NOW + 3 * 86_400_000 }), (e: { code?: string }) => e.code === "stale");
	} finally {
		t.done();
	}
});

test("the secret checks read links to the assessed repos too: a token, key, JWT or password in one is refused", () => {
	const hosts = ["gh:acme/app", "ado:org/proj/svc"];
	const why = (text: string) => unsafeLines(text, { hosts }).map((u) => u.why).join(" ");
	assert.match(why("- see https://github.com/acme/app/pull/ghp_abcdefghijklmnopqrstuvwxyz0123"), /GitHub token/);
	assert.match(why("- see https://github.com/acme/app/blob/main/AKIAABCDEFGHIJKLMNOP"), /AWS key/);
	assert.match(why("- see https://github.com/acme/app/pull/9#eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV"), /JWT/);
	assert.match(why("- see https://dev.azure.com/org/proj/_git/svc/pullrequest/41?password=hunter2hunter2"), /credential assignment/);
	assert.match(why("- see https://github.com/acme/app/pull/9?x=password%3Dhunter2hunter2"), /credential assignment/, "percent-encoded too");
	assert.match(why("- see [#9](https://github.com/acme/app/pull/9?sig=abcdefghijklmnopqrstuvwxyz012345)"), /SAS/);
	// A commit's sha in a link to an assessed repo is no secret; the same 40 hex anywhere else still is.
	const sha = "0123456789abcdef0123456789abcdef01234567";
	assert.deepEqual(unsafeLines(`- reverted in https://github.com/acme/app/commit/${sha}`, { hosts }), []);
	assert.match(why(`- see https://github.com/acme/app/pull/9/${sha}`), /high-entropy/);
});

test("--write refuses a token hidden in an assessed repo's link and pushes nothing", async () => {
	const t = team(1);
	try {
		const { hero } = withDraft(t);
		const tip = sh(t.remote, "rev-parse", "main");
		for (const leak of [
			"- [#9](https://github.com/acme/app/pull/ghp_abcdefghijklmnopqrstuvwxyz0123)",
			"- https://github.com/acme/app/tree/AKIAABCDEFGHIJKLMNOP",
			"- https://github.com/acme/app/pull/9?password=hunter2hunter2",
			"- https://github.com/acme/app/pull/9/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV",
		]) await assert.rejects(writeReport(hero, leak, { now: NOW }), (e: { code?: string }) => e.code === "unsafe", leak);
		assert.equal(sh(t.remote, "rev-parse", "main"), tip);
	} finally {
		t.done();
	}
});

test("--write takes a report whose unread repo says to install gh (the cape's own hint link)", async () => {
	const t = team(1);
	try {
		const main = t.machines[0]!.main;
		repos(main, [
			{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" },
			{ id: "01a25000-0000-7000-8000-0000000000c1", name: "web", origin: "https://github.com/acme/web.git", trunk: "main" },
		]);
		const hero = findHero(main);
		const run = fake([...ghRules(), [["gh", "pr", "list", "acme/web"], { code: "ENOENT" }]]);
		const p = await pull(hero, { now: NOW, baselineUntil: "2026-11-11", run });
		assert.match(p.unread[0]!.why, /https:\/\/cli\.github\.com/);
		const w = await writeReport(hero, "- Fine.", { now: NOW });
		assert.equal(w.pushed, true);
		assert.match(sh(t.remote, "show", `${w.branch}:${w.path}`), /^- web: the gh CLI isn't installed: install it, then run gh auth login$/m);
		// Only the cape's own hint links: any other link outside the assessed repos is still refused.
		assert.match(unsafeLines("see https://cli.github.com.evil.example/x", { hosts: p.hosts }).map((u) => u.why).join(" "), /links to/);
	} finally {
		t.done();
	}
});

test("trunk CI: a trunk already red going into a window counts its red hours there, not as a new spell", async () => {
	const runs = [
		{ at: Date.parse("2026-11-25T00:00:00Z"), end: Date.parse("2026-11-25T01:00:00Z"), ok: true, workflow: "ci" },
		{ at: Date.parse("2026-11-25T20:00:00Z"), end: Date.parse("2026-11-25T21:00:00Z"), ok: false, workflow: "ci" },
		{ at: Date.parse("2026-11-26T03:00:00Z"), end: Date.parse("2026-11-26T05:00:00Z"), ok: true, workflow: "ci" },
	];
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	const raw = runs.map((r) => ({ conclusion: r.ok ? "success" : "failure", createdAt: new Date(r.at).toISOString(), updatedAt: new Date(r.end).toISOString(), workflowName: r.workflow, headBranch: "main", status: "completed" }));
	const run = fake([[["gh", "pr", "list", "acme/app"], { stdout: [] }], [["gh", "run", "list", "acme/app", "push"], { stdout: raw }], [["gh", "run", "list", "acme/app", "pull_request"], { stdout: [] }]]);
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", run });
	const [before, now] = p.repos[0]!.windows;
	assert.deepEqual([before!.redSpells, before!.hoursRed], [1, 3], "11-25 21:00 to midnight");
	assert.deepEqual([now!.redSpells, now!.hoursRed], [0, 5], "midnight to the green run's end, 05:00");
});

test("--write is idempotent per period: a second run, or another machine's, finds the report and writes none", async () => {
	const t = team(2);
	try {
		const { hero } = withDraft(t);
		const first = await writeReport(hero, "- Fine.", { now: NOW });
		assert.equal(first.pushed, true);
		const again = await writeReport(hero, "- Fine, again.", { now: NOW });
		assert.deepEqual([again.pushed, again.existing?.path], [false, first.path]);
		// Another machine, with its own pull of the same period a day later, finds it on origin's report branch, its PR
		// into the trunk not merged yet.
		const trunk = sh(t.remote, "rev-parse", "main");
		const other = findHero(t.machines[1]!.main);
		const dir = join(other.local, "katy", "assess");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "d.json"), JSON.stringify({ ...pulled(), assessed: "2026-12-10" }));
		writeFileSync(join(dir, "latest.json"), JSON.stringify({ draft: join(dir, "d.json"), at: NOW + 86_400_000 }));
		const theirs = await writeReport(other, "- Also fine.", { now: NOW + 86_400_000 });
		assert.deepEqual([theirs.pushed, theirs.existing?.path, theirs.branch], [false, first.path, first.branch]);
		assert.equal(sh(t.remote, "rev-parse", "main"), trunk, "the trunk untouched");
		assert.equal(sh(t.remote, "rev-parse", first.branch), first.commit, "one report, on its branch");
		assert.equal(sh(t.remote, "for-each-ref", "--format=%(refname)", "refs/heads/nosedive/katy/assess/"), `refs/heads/${first.branch}`, "and no second report branch");
		// Fourteen days on, the next period's report is written.
		writeFileSync(join(dir, "d.json"), JSON.stringify({ ...pulled(), assessed: "2026-12-23" }));
		writeFileSync(join(dir, "latest.json"), JSON.stringify({ draft: join(dir, "d.json"), at: NOW + 14 * 86_400_000 }));
		assert.equal((await writeReport(other, "- Next.", { now: NOW + 14 * 86_400_000 })).pushed, true);
	} finally {
		t.done();
	}
});

test("az: the thread cache stays under its dir whatever the origin's parts say", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000b1", name: "svc", origin: "git@ssh.dev.azure.com:v3/org/../..", trunk: "master" }]);
	const prs = [{ pullRequestId: 41, title: "x", sourceRefName: "refs/heads/x", creationDate: iso("2026-12-01"), closedDate: iso("2026-12-02"), createdBy: { id: "u1", uniqueName: "u" } }];
	const run = fake([
		[["az", "devops", "invoke", "pullRequests"], { stdout: prs }],
		[["az", "devops", "invoke"], { stdout: { value: [] } }],
		[["az", "devops", "invoke", "builds"], { stdout: [] }],
	]);
	const base = join(hero, ".nosedive", "local", "katy", "assess");
	const cache = join(base, "cache");
	await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", sources: { gh: ghSource(run), az: azSource(run, cache) } });
	const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name]));
	assert.deepEqual(files(cache), ["az/org/_.._/_.._/41.json"]);
	assert.equal(existsSync(join(base, "41.json")) || existsSync(join(cache, "41.json")), false);
});

test("an unreadable repo never makes the report unwritable: the report says a fixed reason, never an origin, URL or CLI message", async () => {
	const t = team(1, "https://github.com/acme/hero.git");
	try {
		const main = t.machines[0]!.main;
		repos(main, [
			{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" },
			{ id: "01a25000-0000-7000-8000-0000000000c1", name: "web", origin: "https://github.com/acme/web.git", trunk: "main" },
			{ id: "01a25000-0000-7000-8000-0000000000d1", name: "tools", origin: "git@gitlab.com:acme/tools.git" },
			{ id: "01a25000-0000-7000-8000-0000000000d2", name: "docs", origin: "https://gitlab.com/acme/docs.git" },
			{ id: "01a25000-0000-7000-8000-0000000000e1", name: "example-engineering-workflow-tools-services", origin: "https://github.com/acme/example-engineering-workflow-tools-services.git", trunk: "main" },
		]);
		const hero = findHero(main);
		const long = "acme/example-engineering-workflow-tools-services";
		const run = fake([
			...ghRules(),
			[["gh", "pr", "list", "acme/web"], { code: 1, stderr: "HTTP 404: Not Found (https://api.github.com/repos/acme/web/pulls), ask admin@acme.example" }],
			[["gh", "pr", "list", long], { stdout: [] }],
			[["gh", "run", "list", long], { stdout: [] }],
		]);
		const p = await pull(hero, { now: NOW, baselineUntil: "2026-11-11", run });
		assert.deepEqual(p.unread.map((u) => [u.repo, u.code]).sort(), [["docs", "other-host"], ["tools", "other-host"], ["web", "gh-failed"]]);
		assert.match(p.unread.find((u) => u.repo === "web")!.why, /api\.github\.com/, "the pull keeps the detail for katy");
		const w = await writeReport(hero, "- Fine: see [the plan](https://github.com/acme/hero/blob/main/kb/plan.md), the hero's own.", { now: NOW });
		assert.equal(w.pushed, true);
		const doc = sh(t.remote, "show", `${w.branch}:${w.path}`);
		assert.match(doc, /^- tools: its origin is neither GitHub nor Azure DevOps$/m);
		assert.match(doc, /^- web: gh couldn't read it/m);
		assert.match(doc, /^### example-engineering-workflow-tools-services \(gh, main\)$/m, "a 40+ character repo name in a heading is the cape's, not a secret");
		for (const leak of ["gitlab.com", "api.github.com", "admin@"]) assert.equal(doc.includes(leak), false, leak);
	} finally {
		t.done();
	}
});

test("a mistyped --repos name is left out of the report and the next assessment; a gone repo doc isn't tried again", async () => {
	const t = team(1);
	try {
		const main = t.machines[0]!.main;
		repos(main, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
		const hero = findHero(main);
		const p = await pull(hero, { now: NOW, baselineUntil: "2026-11-11", repos: ["app", "ap@p.example"], run: fake(ghRules()) });
		assert.deepEqual(p.unread.map((u) => u.code), ["no-doc"]);
		const w = await writeReport(hero, "- Fine.", { now: NOW });
		assert.equal(sh(t.remote, "show", `${w.branch}:${w.path}`).includes("ap@p"), false);
		assert.deepEqual((await newestAssessment(main, undefined, undefined, { now: NOW }))?.repos, ["app"]);
		// A report that lists a gone repo doc: the next pull drops it rather than listing it unread for good.
		const gone = renderReport({ ...pulled(), assessed: "2026-12-10", unread: [{ repo: "old", why: "its repo doc is gone", code: "doc-gone" }, { repo: "svc", why: "x", code: "az-logged-out" }] }, "- Fine.", { id: "01a25000-0000-7000-8000-000000000777", heroRoot: null });
		commit(main, "report", { [gone.path]: gone.text });
		assert.deepEqual((await newestAssessment(main, undefined, undefined, { now: NOW }))?.repos, ["app", "svc"]);
	} finally {
		t.done();
	}
});

test("links: any scheme in any case, www. and //host are refused; the assessed repos and the hero's own pass in any case", () => {
	const hosts = ["gh:acme/app", "gh:acme/hero"];
	const why = (text: string) => unsafeLines(text, { hosts }).map((u) => u.why).join(" ");
	for (const bad of ["see HTTPS://evil.example/x", "[x](Https://evil.example/track?u=1)", "see www.evil.example/x", "[x](//evil.example/x)", "see ftp://evil.example/x", "see <//evil.example/x>"]) assert.match(why(bad), /links to/, bad);
	assert.deepEqual(unsafeLines("- [#9](HTTPS://GitHub.com/acme/app/pull/9) and [kb](https://github.com/acme/hero/blob/main/kb/x.md); a/b // c", { hosts }), []);
});

test("az is read slice by slice, by the repo's id and the build's finish time: one slice at its cap reads n/a, the rest count", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000b1", name: "app", origin: "https://dev.azure.com/org/Proj/_git/app", trunk: "main" }]);
	const build = (at: number) => ({ status: "completed", result: "succeeded", reason: "individualCI", sourceBranch: "refs/heads/main", startTime: new Date(at).toISOString(), finishTime: new Date(at).toISOString(), definition: { name: "ci" }, repository: { name: "app", id: "00000000-0000-4000-8000-0000000000a2" } });
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		if (args[0] === "repos") return { code: 0, stdout: JSON.stringify({ id: "00000000-0000-4000-8000-0000000000a2", defaultBranch: "refs/heads/main" }), stderr: "" };
		if (args.includes("builds") && args.includes("reasonFilter=individualCI,batchedCI")) {
			const from = args.find((a) => a.startsWith("minTime="))!.slice(8, 18);
			// The newest slice is busy (1000 builds); every older one has two.
			const busy = from >= "2026-11-26";
			return { code: 0, stdout: JSON.stringify(busy ? Array.from({ length: 1000 }, (_, i) => ({ ...build(NOW - i * 60_000), id: i })) : [build(Date.parse(`${from}T12:00:00Z`)), build(Date.parse(`${from}T13:00:00Z`))]), stderr: "" };
		}
		return { code: 0, stdout: "[]", stderr: "" };
	};
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", sources: { gh: ghSource(run), az: azSource(run) } });
	const app = p.repos[0]!;
	assert.ok((app.baseline.trunkRuns ?? 0) > 0, "the baseline counts");
	assert.equal(app.windows[app.windows.length - 1]!.trunkRuns, null, "the busy slice's window reads n/a");
	assert.ok(app.notes.some((n) => /az lists 1000 trunk CI runs at most: 2026-11-26\.\.2026-12-10 hit it/.test(n)), app.notes.join("; "));
	const builds = calls.filter((c) => c.includes("builds"));
	assert.ok(builds.every((c) => c.includes("repositoryId=00000000-0000-4000-8000-0000000000a2") && c.some((a) => a.startsWith("minTime=")) && c.some((a) => a.startsWith("maxTime="))));
	const slices = builds.filter((c) => c.includes("reasonFilter=individualCI,batchedCI")).map((c) => [c.find((a) => a.startsWith("minTime="))!.slice(8, 18), c.find((a) => a.startsWith("maxTime="))!.slice(8, 18)]);
	assert.ok(slices.every(([f, t]) => (Date.parse(t!) - Date.parse(f!)) / 86_400_000 <= 14), JSON.stringify(slices));
});

test("az PRs are read by close date, a page of 1000 at a time, until a page comes back short", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000b1", name: "app", origin: "https://dev.azure.com/org/Proj/_git/app", trunk: "main" }]);
	const pr = (n: number) => ({ pullRequestId: n, title: "x", sourceRefName: "refs/heads/x", creationDate: iso("2026-12-01"), closedDate: iso("2026-12-02"), createdBy: { id: "u", uniqueName: "u" } });
	const pages: string[] = [];
	const run: Runner = async (cmd, args) => {
		if (args[0] === "repos") return { code: 0, stdout: JSON.stringify({ id: "00000000-0000-4000-8000-0000000000a2", defaultBranch: "refs/heads/main" }), stderr: "" };
		if (args.includes("pullRequests")) {
			const from = args.find((a) => a.startsWith("searchCriteria.minTime="))!.slice(23, 33);
			const skip = Number(args.find((a) => a.startsWith("$skip="))!.slice(6));
			if (!args.includes("searchCriteria.queryTimeRangeType=closed")) return { code: 1, stdout: "", stderr: "not by close date" };
			// Like the real API: with no searchCriteria.repositoryId, the project's PRs (a sibling repo's included).
			if (!args.includes("searchCriteria.repositoryId=00000000-0000-4000-8000-0000000000a2")) return { code: 0, stdout: JSON.stringify([{ ...pr(1), repository: { id: "sibling" } }]), stderr: "" };
			pages.push(`${from}+${skip}`);
			const all = from === "2026-11-26" ? [...Array.from({ length: 1500 }, (_, i) => ({ ...pr(10_000 + i), repository: { id: "00000000-0000-4000-8000-0000000000a2" } }))] : [{ ...pr(9), repository: { id: "sibling" } }];
			return { code: 0, stdout: JSON.stringify(all.slice(skip, skip + 1000)), stderr: "" };
		}
		return { code: 0, stdout: args.includes("pullRequestThreads") ? JSON.stringify({ value: [] }) : "[]", stderr: "" };
	};
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", sources: { gh: ghSource(run), az: azSource(run) } });
	assert.equal(p.repos[0]!.windows[p.repos[0]!.windows.length - 1]!.merged, 1500, "this repo's PRs only, all pages");
	assert.deepEqual(pages.filter((x) => x.startsWith("2026-11-26")), ["2026-11-26+0", "2026-11-26+1000"]);
});

test("links hidden by markdown emphasis, raw HTML, entities or dot segments are refused; nested bullets are prose", () => {
	const hosts = ["gh:acme/app"];
	const why = (text: string) => unsafeLines(text, { hosts }).map((u) => u.why).join(" ");
	for (const bad of [
		"_https://evil.example/leak?d=x_", "_www.evil.example/leak_", "See <a href=\"//evil.example/x\">this</a>.", "<img src='//evil.example/p.png'>",
		"see <a href=\"https:&#x2F;&#x2F;evil.example/leak\">here</a>", "<img src=\"https&#58;//evil.example/p.png\">", "x=\"//evil.example/x\"",
	]) assert.notEqual(why(bad), "", bad);
	assert.match(why("see https://github.com/acme/app/../../evil/repo"), /links to/);
	assert.match(why("see https://github.com/acme/app/%2e%2e/%2e%2e/evil/repo"), /links to/);
	assert.deepEqual(unsafeLines("- Trends:\n    - reverts fell\n    1. fixes held", { hosts }), [], "4-space nested bullets aren't code");
});

test("gh: a PR's link is built from the origin's slug, so a renamed repo's canonical URL can't make the report unwritable", async () => {
	const t = team(1);
	try {
		const main = t.machines[0]!.main;
		repos(main, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
		const renamed = GH_PRS.map((p) => ({ ...p, url: p.url.replace("acme/app", "acme/webapp") }));
		const run = fake([[["gh", "pr", "list", "acme/app"], { stdout: renamed }], ...ghRules().slice(1)]);
		const hero = findHero(main);
		const p = await pull(hero, { now: NOW, baselineUntil: "2026-11-11", run });
		assert.deepEqual(p.repos[0]!.links.reverts, ["https://github.com/acme/app/pull/9"]);
		assert.equal((await writeReport(hero, "- Fine.", { now: NOW })).pushed, true);
	} finally {
		t.done();
	}
});

test("gh is queried span by span: one busy window hitting the cap reads n/a, the baseline and the other windows still count", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	// 1100 PRs merged in the newest window (more than one query holds), and one a week back to the baseline.
	const pr = (n: number, merged: number) => ({ number: n, url: "", title: "x", headRefName: `b${n}`, createdAt: new Date(merged - 3_600_000).toISOString(), mergedAt: new Date(merged).toISOString(), author: { login: "a" }, files: [], reviews: [], comments: [] });
	const all = [
		...Array.from({ length: 1100 }, (_, i) => pr(5000 + i, NOW - i * 900_000)),
		...Array.from({ length: 20 }, (_, i) => pr(100 + i, Date.parse("2026-11-25T00:00:00Z") - i * 7 * 86_400_000)),
	];
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		if (args[0] === "pr") {
			const [from, to] = args[args.indexOf("--search") + 1]!.replace("merged:", "").split("..");
			const inRange = all.filter((p) => p.mergedAt.slice(0, 10) >= from! && p.mergedAt.slice(0, 10) <= to!);
			return { code: 0, stdout: JSON.stringify(inRange.slice(0, 1000)), stderr: "" };
		}
		return { code: 0, stdout: "[]", stderr: "" };
	};
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-09-01", run });
	const app = p.repos[0]!;
	assert.ok(calls.filter((c) => c[1] === "pr").length >= 3, "one PR query per span");
	assert.ok((app.baseline.merged ?? 0) > 0, "the baseline counts");
	assert.equal(app.windows[app.windows.length - 1]!.merged, null, "the capped window reads n/a");
	assert.ok((app.windows[app.windows.length - 2]!.merged ?? -1) >= 0, "the window before it counts");
	assert.ok(app.notes.some((n) => /1000 merged PRs at most: 2026-11-26\.\.2026-12-10 hit it/.test(n)), app.notes.join("; "));
	assert.match(renderReport(p, "- Fine.", { id: "01a25000-0000-7000-8000-000000000999", heroRoot: null }).text, /^\| Merged PRs \| [\d.]+ \|.* n\/a \|$/m);
});

test("--write finds this period's report though another machine's pull, a day later, wrote it first", async () => {
	const t = team(2);
	try {
		const later = findHero(t.machines[1]!.main);
		const dir = join(later.local, "katy", "assess");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "d.json"), JSON.stringify({ ...pulled(), assessed: "2026-12-10" }));
		writeFileSync(join(dir, "latest.json"), JSON.stringify({ draft: join(dir, "d.json"), at: NOW + 86_400_000 }));
		const first = await writeReport(later, "- Later machine.", { now: NOW + 86_400_000 });
		const { hero } = withDraft(t);
		const second = await writeReport(hero, "- Earlier pull.", { now: NOW });
		assert.deepEqual([second.pushed, second.existing?.path], [false, first.path]);
	} finally {
		t.done();
	}
});

test("the checks read the write-up as it renders: backslash escapes don't hide a link, token, password or email; an autolink to an assessed repo passes", () => {
	const hosts = ["gh:acme/app"];
	const why = (text: string) => unsafeLines(text, { hosts, secrets: ["s3cr3t-brij-token"] }).map((u) => u.why).join(" ");
	assert.match(why("- see [run](https\\://evil.example/x?leak=1)"), /links to/);
	assert.match(why("- see [run](https:\\/\\/evil.example/x)"), /links to/);
	assert.match(why("[ref]: https\\://evil.example"), /links to/);
	assert.match(why("- ghp\\_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"), /GitHub token/);
	assert.match(why("- password\\=hunter2"), /credential assignment/);
	assert.match(why("- mail test-pilot\\@example.com"), /email/);
	assert.match(why("- the token s3cr3t\\-brij\\-token"), /redacts/);
	assert.deepEqual(unsafeLines("- see <https://github.com/acme/app/pull/3>", { hosts }), []);
	assert.match(why("- see <https://evil.example/x>"), /links to/);
});

test("trunk CI: a spell still red counts hours until now, not to the window's end; the baseline has no plan-to-merge", async () => {
	const now = Date.parse("2026-12-09T06:00:00Z");
	const runs = [
		{ at: Date.parse("2026-12-09T03:00:00Z"), end: Date.parse("2026-12-09T04:00:00Z"), ok: true, workflow: "ci" },
		{ at: Date.parse("2026-12-09T04:30:00Z"), end: Date.parse("2026-12-09T05:00:00Z"), ok: false, workflow: "ci" },
	];
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	mkdirSync(join(hero, "kb"), { recursive: true });
	writeFileSync(join(hero, "kb", "dive.md"), "---\nkind: dive\nid: x\nscopes:\n  - 01a25000-0000-7000-8000-0000000000a1:\n      work-branch: features/old\n---\n");
	spawnSync("git", ["-C", hero, "add", "-A"]);
	spawnSync("git", ["-C", hero, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "dive"], { env: { ...process.env, GIT_COMMITTER_DATE: "2026-08-30T10:00:00Z", GIT_AUTHOR_DATE: "2026-08-30T10:00:00Z" } });
	const prs = [{ number: 3, url: "", title: "old", headRefName: "features/old", createdAt: iso("2026-09-01"), mergedAt: iso("2026-09-03"), author: { login: "a" }, files: [], reviews: [], comments: [] }];
	const raw = runs.map((r) => ({ conclusion: r.ok ? "success" : "failure", createdAt: new Date(r.at).toISOString(), updatedAt: new Date(r.end).toISOString(), workflowName: r.workflow, headBranch: "main", status: "completed" }));
	const run = fake([[["gh", "pr", "list", "acme/app"], { stdout: prs }], [["gh", "run", "list", "acme/app", "push"], { stdout: raw }], [["gh", "run", "list", "acme/app", "pull_request"], { stdout: [] }]]);
	const p = await pull(findHero(hero), { now, baselineUntil: "2026-11-01", run });
	const app = p.repos[0]!;
	assert.equal(app.windows[app.windows.length - 1]!.hoursRed, 1, "05:00 to now, 06:00");
	assert.deepEqual([app.baseline.merged, app.baseline.planToMerge, app.baseline.planned], [1, null, 0]);
});

test("link destinations without // are checked too: http:host, /\\host, \\\\host, references and autolinks", () => {
	const hosts = ["gh:acme/app"];
	const why = (text: string) => unsafeLines(text, { hosts }).map((u) => u.why).join(" ");
	for (const bad of ["[here](http:evil.example/x)", "<http:evil.example/x>", "[here](https:/\\evil.example/x)", "[x](/\\evil.example)", "[x](\\\\evil.example)", "[1]: http:evil.example", "![img](http:evil.example/pixel.png)", "[x](kb/other.md)"]) {
		assert.match(why(bad), /links to/, bad);
	}
	assert.deepEqual(unsafeLines("- [#9](https://github.com/acme/app/pull/9), [numbers](#numbers)\n[9]: https://github.com/acme/app/pull/9", { hosts }), []);
});

test("the length check reads slashes and bearer tokens; an assessed repo's long path passes", () => {
	const hosts = ["gh:acme/example-engineering-workflow-tools-services"];
	const why = (text: string) => unsafeLines(text, { hosts }).map((u) => u.why).join(" ");
	assert.match(why("- key Xk3p9Qz8Lm2Vb7Nc4Rt6Yw1Ae5Sd0Fg/Hj8Kl3Zx9Cv4Bn2Mq7Wt5Er1Ty6Ui/Op0As3Df8Gh2Jk5Lz9Xc4Vb7Nm1Qw6Er3Ty8==="), /long high-entropy/);
	assert.match(why("- sent Authorization: Bearer Xk3p9Qz8Lm2Vb7Nc4Rt6Yw1Ae5Sd0Fg"), /authorization header/);
	assert.deepEqual(unsafeLines("- [#3](https://github.com/acme/example-engineering-workflow-tools-services/pull/3)", { hosts }), []);
});

test("az: a project or repo name with parentheses or an apostrophe still makes a whole link; an origin's credentials stay out of the pull", async () => {
	const t = team(1);
	try {
		const main = t.machines[0]!.main;
		repos(main, [
			{ id: "01a25000-0000-7000-8000-0000000000b1", name: "svc", origin: "https://dev.azure.com/acme/Ops%20(EU)/_git/Bob's%20app", trunk: "main" },
			{ id: "01a25000-0000-7000-8000-0000000000d1", name: "tools", origin: "https://bob:glpat-SuperSecretToken123@gitlab.example.com/acme/app.git" },
		]);
		const prs = [{ pullRequestId: 41, title: "Revert \"x\"", sourceRefName: "refs/heads/revert-x", creationDate: iso("2026-12-01"), closedDate: iso("2026-12-02"), createdBy: { id: "u1", uniqueName: "u" } }];
		const run = fake([[["az", "devops", "invoke", "pullRequests"], { stdout: prs }], [["az", "devops", "invoke"], { stdout: { value: [] } }], [["az", "devops", "invoke", "builds"], { stdout: [] }]]);
		const hero = findHero(main);
		const p = await pull(hero, { now: NOW, baselineUntil: "2026-11-11", run });
		assert.deepEqual(p.repos[0]!.links.reverts, ["https://dev.azure.com/acme/Ops%20%28EU%29/_git/Bob%27s%20app/pullrequest/41"]);
		assert.equal(JSON.stringify(p).includes("SuperSecret"), false);
		assert.equal(readFileSync(p.draft, "utf8").includes("SuperSecret"), false);
		assert.equal((await writeReport(hero, "- Fine.", { now: NOW })).pushed, true);
	} finally {
		t.done();
	}
});

test("a refused link is named once per line", () => {
	assert.equal(unsafeLines("- see [run](https\\://evil.example/x?leak=1) and [it](https://evil.example/y)", { hosts: ["gh:acme/app"] }).length, 2);
});

test("destinations are read as CommonMark reads them: across a line break, in a list item, with balanced parentheses; a bad escape refuses, never throws", () => {
	const hosts = ["gh:acme/app"];
	const why = (text: string) => unsafeLines(text, { hosts }).map((u) => `${u.line}: ${u.why}`).join(" | ");
	assert.match(why("- [docs]: http:evil.example/x\n- See [docs]."), /^1: it links to http:evil\.example/);
	assert.match(why("- See [the run](\nhttp:evil.example/x)."), /it links to http:evil\.example/);
	assert.match(why("- See [#1](https://github.com/acme/app/(x)/../../../attacker/repo)."), /links to/);
	assert.match(why("- [#1](https://dev.azure.com/org/my%zzproject/_git/repo)"), /links to/);
	assert.deepEqual(unsafeLines("- See [#9](https://github.com/acme/app/pull/9). And [it](https://github.com/acme/app/pull/10), done.", { hosts }), []);
});

test("the next assessment reads its repos from the front matter only, not from the findings' text", async () => {
	const t = team(1);
	try {
		const main = t.machines[0]!.main;
		const doc = renderReport({ ...pulled(), unread: [] }, "- Note:\n    - repo: \"secret-internal-repo\"\n      why: \"x\"", { id: "01a25000-0000-7000-8000-000000000888", heroRoot: null });
		commit(main, "report", { [doc.path]: doc.text });
		assert.deepEqual((await newestAssessment(main, undefined, undefined, { now: NOW }))?.repos, ["app"]);
	} finally {
		t.done();
	}
});

test("a lone CR ends a line as markdown reads it: no link or quote hides behind one", () => {
	const hosts = ["gh:acme/app"];
	const why = (text: string) => unsafeLines(text, { hosts }).map((u) => u.why).join(" ");
	assert.match(why("See [a](\rhttp:evil.example) for more"), /links to/);
	assert.match(why("See [a](\rjavascript:alert(1)) for more"), /links to/);
	assert.match(why("Reverts rose.\r> \"LGTM\" said a reviewer"), /quotes/);
});

test("a quote or a code fence inside a list item is refused too", () => {
	const why = (text: string) => unsafeLines(text, { hosts: ["gh:acme/app"] }).map((u) => u.why).join(" ");
	assert.match(why("- > Bob wrote: this module is garbage"), /quotes/);
	assert.match(why("1. > quoted review text"), /quotes/);
	assert.match(why("- ```\n  code\n  ```"), /code/);
	assert.deepEqual(unsafeLines("- Reverts > fixes this period", { hosts: [] }), []);
});

test("PR CI catches match the PR's own commits, not just its branch name; bots by gh's is_bot and known apps don't count as reviewers", async () => {
	const pr = (n: number, sha: string) => ({ number: n, url: "", title: "x", headRefName: "patch-1", createdAt: iso("2026-11-27"), mergedAt: iso("2026-11-29"), author: { login: `fork${n}` }, files: [], headRefOid: sha, reviews: [],
		comments: [{ author: { login: "codecov" }, body: "coverage" }, { author: { login: "some-preview", is_bot: true }, body: "preview" }, { author: { login: "coderabbitai" }, body: "review" }, { author: { login: "human" }, body: "nice" }] });
	const runs = [{ conclusion: "failure", createdAt: "2026-11-28T12:00:00Z", headBranch: "patch-1", headSha: "aaa", status: "completed" }];
	const run = fake([[["gh", "pr", "list", "acme/app"], { stdout: [pr(1, "aaa"), pr(2, "bbb")] }], [["gh", "run", "list", "acme/app", "push"], { stdout: [] }], [["gh", "run", "list", "acme/app", "pull_request"], { stdout: runs }]]);
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", run });
	const w = p.repos[0]!.windows[p.repos[0]!.windows.length - 1]!;
	assert.deepEqual([w.merged, w.checkCatches, w.reviewerComments], [2, 1, 1]);
});

test("a reference definition with an escaped ] or a label over two lines is still checked", () => {
	const why = (text: string) => unsafeLines(text, { hosts: ["gh:acme/app"] }).map((u) => u.why).join(" ");
	assert.match(why("See [the run][a\\]b].\n\n[a\\]b]: http:evil.example/x"), /links to/);
	assert.match(why("See [the run][a b].\n\n[a\nb]: http:evil.example/x"), /links to/);
	assert.deepEqual(unsafeLines("- Note: reverts fell. Ratio: 2 to 1.", { hosts: [] }), []);
});

test("a PR CI catch on a commit force-pushed away still counts for its PR", async () => {
	const pr = { number: 1, url: "", title: "x", headRefName: "feat", createdAt: iso("2026-11-27"), mergedAt: iso("2026-11-29"), author: { login: "a" }, files: [], headRefOid: "bbbb", reviews: [], comments: [] };
	const runs = [
		{ conclusion: "failure", createdAt: "2026-11-27T12:00:00Z", headBranch: "feat", headSha: "aaaa", status: "completed" },
		{ conclusion: "success", createdAt: "2026-11-28T12:00:00Z", headBranch: "feat", headSha: "bbbb", status: "completed" },
	];
	const run = fake([[["gh", "pr", "list", "acme/app"], { stdout: [pr] }], [["gh", "run", "list", "acme/app", "push"], { stdout: [] }], [["gh", "run", "list", "acme/app", "pull_request"], { stdout: runs }]]);
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", run });
	assert.equal(p.repos[0]!.windows[p.repos[0]!.windows.length - 1]!.checkCatches, 1);
});

test("the baseline column is per 14 days: a steady repo reads the same there as in its windows", () => {
	const p = pulled();
	const steady = { ...p, repos: [{ ...p.repos[0]!, baseline: { ...p.repos[0]!.baseline, merged: 90, reverts: 9, trunkRuns: 103, trunkFailed: 13, redSpells: 13, hoursRed: 130 } }] };
	const text = renderReport(steady, "- Fine.", { id: "01a25000-0000-7000-8000-000000000124", heroRoot: null }).text;
	assert.match(text, /^\| {2}\| Baseline per 14 days \|/m);
	assert.match(text, /^\| Merged PRs \| 14 \| 3 \|$/m);
	assert.match(text, /^\| Reverts per 100 merged \| 10 \|/m, "rates are as they were");
	assert.match(text, /^\| Trunk red spells \| 2 \| 1 \|$/m);
	assert.match(text, /^\| Trunk hours red \| 20\.2 \| 6 \|$/m);
});

test("the report links the root core picks, in any config form; with no configured user it commits as katy, not git's implicit identity", async () => {
	const t = team(1);
	const saved = { global: process.env.GIT_CONFIG_GLOBAL, system: process.env.GIT_CONFIG_NOSYSTEM, email: process.env.GIT_AUTHOR_EMAIL, name: process.env.GIT_AUTHOR_NAME };
	try {
		const { main, hero } = withDraft(t);
		const config = join(main, ".nosedive", "config.yaml");
		const id = /^id: (\S+)/m.exec(readFileSync(config, "utf8"))![1]!;
		writeFileSync(config, `id: ${id}\nroots:\n  - root: efforts/alpha/01a25000-0000-7000-8000-000000000009.md\n    capes: []\n  - { root: kb/${id}.md, capes: [] }\n`);
		const dry = await writeReport(hero, "- Fine.", { now: NOW, dryRun: true });
		assert.match(dry.text!, new RegExp(`^links:\\n {2}- kb/${id}\\.md:\\n {6}rel: assesses$`, "m"));
		sh(main, "config", "--unset", "user.email");
		sh(main, "config", "--unset", "user.name");
		process.env.GIT_CONFIG_GLOBAL = "/dev/null";
		process.env.GIT_CONFIG_NOSYSTEM = "1";
		delete process.env.GIT_AUTHOR_EMAIL;
		delete process.env.GIT_AUTHOR_NAME;
		const w = await writeReport(hero, "- Fine.", { now: NOW });
		assert.equal(sh(t.remote, "log", "-1", "--format=%an <%ae>", w.branch), "katy <katy@katy.invalid>");
		assert.equal(w.pushed, true);
	} finally {
		for (const [key, env] of [["global", "GIT_CONFIG_GLOBAL"], ["system", "GIT_CONFIG_NOSYSTEM"], ["email", "GIT_AUTHOR_EMAIL"], ["name", "GIT_AUTHOR_NAME"]] as const) {
			if (saved[key] === undefined) delete process.env[env];
			else process.env[env] = saved[key];
		}
		t.done();
	}
});

test("GitLab tokens and PGP private key blocks are refused", () => {
	const why = (text: string) => unsafeLines(text, { hosts: [] }).map((u) => u.why).join(" ");
	assert.match(why("- token glpat-AbCdEfGhIjKlMnOpQrSt"), /GitLab token/);
	assert.match(why("-----BEGIN PGP PRIVATE KEY BLOCK-----"), /private key/);
});

test("the pull's runner takes 1000 big az items (no 4 MiB cap), and says when output is too big", async () => {
	const bin = join(makeHero(), "bin");
	mkdirSync(bin, { recursive: true });
	const script = join(bin, "fake-az");
	writeFileSync(script, `#!/usr/bin/env node\nconst run = { status: "completed", result: "succeeded", reason: "individualCI", pad: "x".repeat(6500) };\nprocess.stdout.write(JSON.stringify(Array.from({ length: 1000 }, () => run)));\n`);
	chmodSync(script, 0o755);
	const r = await runBig(script, []);
	assert.equal(r.code, 0);
	assert.equal((JSON.parse(r.stdout) as unknown[]).length, 1000);
});

test("az is asked for only the fields assess reads", async () => {
	const calls: string[][] = [];
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000b1", name: "svc", origin: "https://dev.azure.com/org/Proj/_git/svc", trunk: "main" }]);
	const run = fake([[["az", "devops", "invoke", "pullRequests"], { stdout: [] }], [["az", "devops", "invoke", "builds"], { stdout: [] }]], calls);
	await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", sources: { gh: ghSource(run), az: azSource(run) } });
	for (const call of calls) assert.ok(call.includes("--query"), call.join(" "));
});

test("an indented code block is code after a blank line, a continuation line is prose; a 32-hex key is refused", () => {
	const why = (text: string) => unsafeLines(text, { hosts: ["gh:acme/app"] }).map((u) => u.why).join(" ");
	assert.match(why("Findings:\n\n     const key = load();"), /code/);
	assert.match(why("- item\n\n      const k = 1;"), /code/);
	assert.equal(why("prose\n    continued line of the paragraph"), "");
	assert.match(why("- api key 9f86d081884c7d659a2feaeb0e6d2f1b used"), /32-hex/);
});

test("a shorter oldest window is shown per 14 days too", () => {
	const p = pulled();
	const two = { ...p, windows: [{ from: "2026-11-14", to: "2026-11-21" }, ...p.windows], repos: [{ ...p.repos[0]!, windows: [{ ...p.repos[0]!.windows[0]!, merged: 3 }, ...p.repos[0]!.windows] }] };
	assert.match(renderReport(two, "- Fine.", { id: "01a25000-0000-7000-8000-000000000125", heroRoot: null }).text, /^\| Merged PRs \| [\d.]+ \| 6 \| 3 \|$/m);
});

test("baseline rates come from its raw counts, not from scaled and rounded ones", () => {
	const p = pulled();
	const same = { ...p, repos: [{ ...p.repos[0]!, baseline: { ...p.repos[0]!.baseline, merged: 2, reverts: 1, fixes: 1, checkCatches: 1 }, windows: [{ ...p.repos[0]!.windows[0]!, merged: 2, reverts: 1, fixes: 1, checkCatches: 1 }] }] };
	const text = renderReport(same, "- Fine.", { id: "01a25000-0000-7000-8000-000000000126", heroRoot: null }).text;
	assert.match(text, /^\| Merged PRs \| 0\.3 \| 2 \|$/m);
	for (const row of ["Reverts", "Fix PRs", "PR CI catches"]) assert.match(text, new RegExp(`^\\| ${row} per 100 merged \\| 50 \\| 50 \\|$`, "m"), row);
});

test("a dive's work-branch in flow form is read without its trailing comma or brace", async () => {
	const hero = makeHero();
	mkdirSync(join(hero, "kb"), { recursive: true });
	writeFileSync(join(hero, "kb", "d.md"), "---\nkind: dive\nid: d\nscopes:\n  - 01a1: {work-branch: work/x, read-only: false}\n  - 01a2: {work-branch: work/y}\n---\n");
	spawnSync("git", ["-C", hero, "add", "-A"]);
	spawnSync("git", ["-C", hero, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "dive"]);
	assert.deepEqual([...(await plannedBranches(hero)).keys()].sort(), ["work/x", "work/y"]);
});

test("gh's baseline is queried in 14-day slices: a busy repo's baseline CI counts, not n/a", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	// 30 trunk runs a day: 2700 in the 90-day baseline, 420 in each 14-day slice.
	const all = Array.from({ length: 30 * 200 }, (_, i) => { const at = NOW - i * 48 * 60_000; return { databaseId: i, conclusion: "success", createdAt: new Date(at).toISOString(), updatedAt: new Date(at + 60_000).toISOString(), workflowName: "ci", headBranch: "main", status: "completed" }; });
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		if (args[0] === "run" && args.includes("push")) {
			const [from, to] = args[args.indexOf("--created") + 1]!.split("..");
			return { code: 0, stdout: JSON.stringify(all.filter((r) => r.createdAt.slice(0, 10) >= from! && r.createdAt.slice(0, 10) <= to!).slice(0, 1000)), stderr: "" };
		}
		return { code: 0, stdout: "[]", stderr: "" };
	};
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", run });
	const app = p.repos[0]!;
	assert.ok((app.baseline.trunkRuns ?? 0) > 2000, String(app.baseline.trunkRuns));
	assert.ok(calls.filter((c) => c[1] === "run" && c.includes("push")).every((c) => { const [f, t] = c[c.indexOf("--created") + 1]!.split(".."); return (Date.parse(t!) - Date.parse(f!)) / 86_400_000 < 14; }));
});

test("az trunk CI is push-triggered runs only; a first window under 7 days is shown as it is; decoded emails and prose 'Basic' are handled", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000b1", name: "svc", origin: "https://dev.azure.com/org/Proj/_git/svc", trunk: "main" }]);
	const runs = [
		{ status: "completed", result: "succeeded", reason: "individualCI", sourceBranch: "refs/heads/main", startTime: iso("2026-12-01"), finishTime: iso("2026-12-01"), definition: { name: "ci" }, repository: { name: "svc" } },
		{ status: "completed", result: "failed", reason: "schedule", sourceBranch: "refs/heads/main", startTime: iso("2026-12-02"), finishTime: iso("2026-12-02"), definition: { name: "nightly" }, repository: { name: "svc" } },
		{ status: "completed", result: "failed", reason: "manual", sourceBranch: "refs/heads/main", startTime: iso("2026-12-03"), finishTime: iso("2026-12-03"), definition: { name: "deploy" }, repository: { name: "svc" } },
	];
	const run = fake([[["az", "devops", "invoke", "pullRequests"], { stdout: [] }], [["az", "devops", "invoke", "builds"], { stdout: runs }]]);
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", sources: { gh: ghSource(run), az: azSource(run) } });
	const w = p.repos[0]!.windows[p.repos[0]!.windows.length - 1]!;
	assert.deepEqual([w.trunkRuns, w.trunkFailed, w.redSpells], [1, 0, 0]);
	const first = { ...pulled(), windows: [{ from: "2026-12-09", to: "2026-12-10" }], repos: [{ ...pulled().repos[0]!, windows: [{ ...pulled().repos[0]!.windows[0]!, merged: 3 }] }] };
	assert.match(renderReport(first, "- Fine.", { id: "01a25000-0000-7000-8000-000000000127", heroRoot: null }).text, /^\| Merged PRs \| [\d.]+ \| 3 \|$/m);
	const why = (text: string) => unsafeLines(text, { hosts: [] }).map((u) => u.why).join(" ");
	assert.match(why("- Contact test-pilot%40example.com"), /email/);
	assert.equal(why("- Basic misconfigurations dominated fixes"), "");
	assert.match(why("- sent Authorization: Basic dXNlcjpwYXNzd29yZDEyMw=="), /authorization header/);
});

test("plan to merge counts from the latest plan naming the branch before the PR, not its first ever; a rule line isn't a secret", async () => {
	const hero = makeHero();
	repos(hero, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	mkdirSync(join(hero, "kb"), { recursive: true });
	const plan = (name: string, date: string) => {
		writeFileSync(join(hero, "kb", `${name}.md`), `---\nkind: dive\nid: ${name}\nscopes:\n  - 01a25000-0000-7000-8000-0000000000a1:\n      work-branch: work/feat-x\n---\n`);
		spawnSync("git", ["-C", hero, "add", "-A"]);
		spawnSync("git", ["-C", hero, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", name], { env: { ...process.env, GIT_COMMITTER_DATE: `${date}T00:00:00Z`, GIT_AUTHOR_DATE: `${date}T00:00:00Z` } });
	};
	plan("d1", "2026-09-01");
	plan("d2", "2026-12-07");
	const prs = [{ number: 3, url: "", title: "x", headRefName: "work/feat-x", createdAt: "2026-12-07T12:00:00Z", mergedAt: "2026-12-08T00:00:00Z", author: { login: "a" }, files: [], reviews: [], comments: [] }];
	const run = fake([[["gh", "pr", "list", "acme/app"], { stdout: prs }], [["gh", "run", "list"], { stdout: [] }]]);
	const p = await pull(findHero(hero), { now: NOW, baselineUntil: "2026-11-11", run });
	assert.equal(p.repos[0]!.windows[p.repos[0]!.windows.length - 1]!.planToMerge, 24);
	assert.deepEqual(unsafeLines("Findings\n==========================================\n- fine\n------------------------------------------", { hosts: [] }), []);
});

test("a pull queries each span and the 14 days before it, never the gap between the baseline and the windows shown", () => {
	const baseline = { from: "2025-09-03", to: "2025-12-02" };
	const windows = [{ from: "2026-11-12", to: "2026-11-26" }, { from: "2026-11-26", to: "2026-12-10" }];
	const chunks = chunksFor(Date.parse("2025-08-20T00:00:00Z"), [baseline, ...windows]);
	assert.ok(chunks.every((c) => c.to <= "2025-12-02" || c.from >= "2026-10-29"), JSON.stringify(chunks));
	assert.ok(chunks.every((c) => (Date.parse(c.to) - Date.parse(c.from)) / 86_400_000 <= 14));
	assert.deepEqual(chunks.slice(-3), [{ from: "2026-10-29", to: "2026-11-12" }, ...windows], "each window is one slice, after its 14-day margin");
	assert.equal(chunks[0]!.from, "2025-08-20");
});

test("trunk hours red: latest finished run only; a failure is red until the next green in any workflow, or until now", () => {
	const at = (d: string) => Date.parse(`${d}Z`);
	const span = { from: "2026-11-26", to: "2026-12-10" };
	const now = at("2026-12-08T00:00:00");
	// The same workflow red twice, then green: red from the first failure's end to the green's end.
	assert.equal(trunkHealth([
		{ at: at("2026-12-01T00:00:00"), end: at("2026-12-01T01:00:00"), ok: false, workflow: "ci" },
		{ at: at("2026-12-01T05:00:00"), end: at("2026-12-01T06:00:00"), ok: false, workflow: "ci" },
		{ at: at("2026-12-01T09:00:00"), end: at("2026-12-01T10:00:00"), ok: true, workflow: "ci" },
	], span, now).hoursRed, 9);
	// A single-pipeline repo stays red until its own next green, days later.
	const single = trunkHealth([
		{ at: at("2026-11-30T00:00:00"), end: at("2026-11-30T01:00:00"), ok: true, workflow: "ci" },
		{ at: at("2026-12-01T00:00:00"), end: at("2026-12-01T01:00:00"), ok: false, workflow: "ci" },
		{ at: at("2026-12-02T00:00:00"), end: at("2026-12-02T01:00:00"), ok: false, workflow: "ci" },
		{ at: at("2026-12-03T09:00:00"), end: at("2026-12-03T10:00:00"), ok: true, workflow: "ci" },
	], span, now);
	assert.deepEqual([single.redSpells, single.hoursRed], [1, 57], "12-01 01:00 to 12-03 10:00");
	// CI fails, Docs passes after: the trunk's latest run is green, so red ends at the Docs green's end.
	assert.equal(trunkHealth([
		{ at: at("2026-12-01T00:00:00"), end: at("2026-12-01T00:30:00"), ok: false, workflow: "CI" },
		{ at: at("2026-12-01T02:00:00"), end: at("2026-12-01T02:30:00"), ok: true, workflow: "Docs" },
		{ at: at("2026-12-05T00:00:00"), end: at("2026-12-05T01:00:00"), ok: true, workflow: "CI" },
	], span, now).hoursRed, 2);
	// Two workflows failing one after the other: red from the first failure until a green finishes.
	assert.equal(trunkHealth([
		{ at: at("2026-12-01T00:00:00"), end: at("2026-12-01T01:00:00"), ok: false, workflow: "a" },
		{ at: at("2026-12-01T01:00:00"), end: at("2026-12-01T02:00:00"), ok: false, workflow: "b" },
		{ at: at("2026-12-01T03:00:00"), end: at("2026-12-01T04:00:00"), ok: true, workflow: "a" },
	], span, now).hoursRed, 3);
	// A failure and a green finishing at the same moment: the green is taken as the later, so no red.
	assert.equal(trunkHealth([
		{ at: at("2026-12-01T00:00:00"), end: at("2026-12-01T01:00:00"), ok: true, workflow: "a" },
		{ at: at("2026-12-01T00:30:00"), end: at("2026-12-01T01:00:00"), ok: false, workflow: "b" },
	], span, now).hoursRed, 0);
	// Cancelled runs (no verdict) neither end nor start red.
	assert.equal(trunkHealth([
		{ at: at("2026-12-01T00:00:00"), end: at("2026-12-01T01:00:00"), ok: false, workflow: "ci" },
		{ at: at("2026-12-01T02:00:00"), end: at("2026-12-01T03:00:00"), ok: null, workflow: "ci" },
		{ at: at("2026-12-01T04:00:00"), end: at("2026-12-01T05:00:00"), ok: true, workflow: "ci" },
	], span, now).hoursRed, 4);
	// Nothing has run since the failure: the trunk is red now.
	assert.equal(trunkHealth([{ at: at("2026-12-07T00:00:00"), end: at("2026-12-07T01:00:00"), ok: false, workflow: "ci" }], span, now).hoursRed, 23);
	// Parallel red workflows count each hour once: never more than the window.
	const three = ["a", "b", "c"].map((workflow) => ({ at: at("2026-11-27T00:00:00"), end: at("2026-11-27T01:00:00"), ok: false, workflow }));
	assert.equal(trunkHealth(three, span, at("2026-12-20T00:00:00")).hoursRed, 311, "11-27 01:00 to the window's end, once");
});

test("trunk hours red in a monorepo: a forgotten red pipeline counts only until another pipeline's next green", () => {
	const at = (d: string) => Date.parse(`${d}Z`);
	const day = (d: number) => new Date(at("2026-11-26T10:00:00") + d * 86_400_000).toISOString().slice(0, 19);
	const runs = [];
	// A busy pipeline, green daily at 10:00-10:10; six path-filtered ones, each failing once and never running again.
	for (let d = 0; d < 14; d++) runs.push({ at: at(day(d)), end: at(day(d)) + 600_000, ok: true, workflow: "ci-api" });
	for (let k = 0; k < 6; k++) runs.push({ at: at(`2026-11-2${7 + (k % 3)}T0${k}:00:00`), end: at(`2026-11-2${7 + (k % 3)}T0${k}:30:00`), ok: false, workflow: `svc-${k}` });
	const health = trunkHealth(runs, { from: "2026-11-26", to: "2026-12-10" }, at("2026-12-09T12:00:00"));
	assert.equal(health.redSpells, 6);
	// Each day's first failure to that day's 10:10 green: from 11-27 00:30, 11-28 01:30 and 11-29 02:30, 9h40 + 8h40 + 7h40.
	assert.equal(health.hoursRed, 26);
});

test("trunk hours red, through gh and az: a failed pipeline stops counting at the next green in any other pipeline", async () => {
	const t = (d: string) => `2026-12-0${d}Z`;
	// "api" fails 12-02 01:00 and never runs again; "web" builds green 12-02 04:00, then fails 12-05 00:30 until it is green 12-05 02:30.
	const plan = [
		{ start: t("2T00:00:00"), finish: t("2T01:00:00"), ok: false, flow: "api" },
		{ start: t("2T03:00:00"), finish: t("2T04:00:00"), ok: true, flow: "web" },
		{ start: t("5T00:00:00"), finish: t("5T00:30:00"), ok: false, flow: "web" },
		{ start: t("5T02:00:00"), finish: t("5T02:30:00"), ok: true, flow: "web" },
	];
	const gh = makeHero();
	repos(gh, [{ id: "01a25000-0000-7000-8000-0000000000a1", name: "app", origin: "https://github.com/acme/app.git", trunk: "main" }]);
	const raw = plan.map((r) => ({ conclusion: r.ok ? "success" : "failure", createdAt: r.start, updatedAt: r.finish, workflowName: r.flow, headBranch: "main", status: "completed" }));
	const ghRun = fake([[["gh", "pr", "list", "acme/app"], { stdout: [] }], [["gh", "run", "list", "acme/app", "push"], { stdout: raw }], [["gh", "run", "list", "acme/app", "pull_request"], { stdout: [] }]]);
	const az = makeHero();
	repos(az, [{ id: "01a25000-0000-7000-8000-0000000000b1", name: "svc", origin: "https://dev.azure.com/org/Proj/_git/svc", trunk: "main" }]);
	const builds = plan.map((r) => ({ status: "completed", result: r.ok ? "succeeded" : "failed", reason: "individualCI", sourceBranch: "refs/heads/main", startTime: r.start, finishTime: r.finish, definition: { name: r.flow }, repository: { name: "svc" } }));
	const azRun = fake([[["az", "devops", "invoke", "pullRequests"], { stdout: [] }], [["az", "devops", "invoke", "builds"], { stdout: builds }]]);
	for (const p of [await pull(findHero(gh), { now: NOW, baselineUntil: "2026-11-11", run: ghRun }), await pull(findHero(az), { now: NOW, baselineUntil: "2026-11-11", sources: { gh: ghSource(azRun), az: azSource(azRun) } })]) {
		const w = p.repos[0]!.windows[p.repos[0]!.windows.length - 1]!;
		assert.deepEqual([w.trunkRuns, w.trunkFailed, w.redSpells, w.hoursRed], [4, 2, 2, 5], `${p.repos[0]!.repo}: api from its failure to web's green (3 h), web's own spell (2 h)`);
	}
});

// ---- KATY.md's Quality assessment section (goal katy-quality-assessment, katy-md-section)

const DAYS = 86_400_000;

/** Commits KATY.md (with the section) to the trunk and pushes it: the config every pilot shares. */
function optIn(main: string, section: string) {
	commit(main, "katy: opt in", { "KATY.md": `# KATY\n\n## Pushes\n\n- never force\n\n${section}` });
	sh(main, "push", "-q", "origin", "main");
}

/** A draft of another period, so the next --write is a new report. */
function draftAt(hero: ReturnType<typeof findHero>, assessed: string, at: number, change: (p: Pull) => Pull = (p) => p) {
	const dir = join(hero.local, "katy", "assess");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${assessed}.json`), JSON.stringify(change({ ...pulled(), assessed })));
	writeFileSync(join(dir, "latest.json"), JSON.stringify({ draft: join(dir, `${assessed}.json`), at }));
}

test("reports to a separate branch: made from the trunk when missing, the doc and its Reports link in one commit; the trunk untouched; onboard reads them back by git", async () => {
	const t = team(1);
	try {
		const { main, hero } = withDraft(t);
		optIn(main, "## Quality assessment\n\n- **Repos**: app\n- **Adopted**: 2026-11-11\n- **Reports to**: quality-reports\n");
		const trunkBefore = sh(t.remote, "rev-parse", "main");
		const due0 = (await runCommand("onboard", {}, { cwd: main, now: () => NOW })).due as Record<string, any>[];
		assert.equal(due0.length, 1, "opted in: the assessment is a chore");
		assert.deepEqual([due0[0]!.due, due0[0]!.target, due0[0]!.reports, due0[0]!.performance], [true, { branch: "quality-reports", effort: null, fetched: false }, [], null]);
		const w = await writeReport(hero, "- Reverts are up.", { now: NOW });
		assert.deepEqual([w.pushed, w.branch, w.created], [true, "quality-reports", true]);
		assert.equal(sh(t.remote, "rev-parse", "main"), trunkBefore, "the trunk is untouched");
		assert.equal(sh(t.remote, "rev-parse", "quality-reports^"), trunkBefore, "the branch is made from the trunk's tip");
		assert.deepEqual(sh(t.remote, "diff-tree", "--no-commit-id", "--name-only", "-r", "quality-reports").split("\n").sort(), ["KATY.md", w.path].sort(), "one commit: the doc and its link");
		const katyMd = sh(t.remote, "show", "quality-reports:KATY.md");
		assert.match(katyMd, new RegExp(`### Reports\\n\\n- 2026-12-09: \\[quality-2026-12-09\\]\\(${w.path}\\), 3 merged PRs, reverts 33\\.3 per 100 \\(baseline 0\\), trunk hours red 6 \\(baseline n/a\\)$`));
		assert.match(katyMd, /## Pushes\n\n- never force/, "the rest of KATY.md as the trunk has it");
		assert.match(sh(t.remote, "show", `quality-reports:${w.path}`), /^ {2}headline:\n {4}merged: \{"period":3,"baseline":0\.2\}$/m);
		// Onboard, on the pilot's checkout (still on the trunk): due no more, the report listed, katy's performance read.
		const due1 = ((await runCommand("onboard", {}, { cwd: main, now: () => NOW })).due as Record<string, any>[])[0]!;
		assert.deepEqual([due1.due, due1.last.path, due1.target.fetched], [false, w.path, true]);
		assert.deepEqual(due1.reports.map((r: { path: string }) => r.path), [w.path]);
		assert.deepEqual(due1.performance.last.headline.revertsPer100, { period: 33.3, baseline: 0 });
		assert.equal(due1.performance.trend.find((x: { metric: string }) => x.metric === "revertsPer100").vs, "worse");
		assert.equal(due1.performance.trend.find((x: { metric: string }) => x.metric === "merged").vs, "better");
		assert.match(due1.performance.say, /^Last report 2026-12-09, against the baseline per 14 days: merged 3 vs 0\.2 \(better\); revertsPer100 33\.3 vs 0 \(worse\)/);
		// Fourteen days on: a second report on the same branch, linked first; the trend runs oldest first.
		draftAt(hero, "2026-12-23", NOW + 14 * DAYS, (p) => ({ ...p, repos: p.repos.map((r) => ({ ...r, windows: r.windows.map((m) => ({ ...m, merged: 4, reverts: 0 })) })) }));
		assert.equal(((await runCommand("status", {}, { cwd: main, now: () => NOW })).due as { due: boolean }[])[0]!.due, false, "status reads it too");
		const w2 = await writeReport(hero, "- Reverts are down.", { now: NOW + 14 * DAYS });
		assert.deepEqual([w2.pushed, w2.created], [true, undefined]);
		assert.equal(sh(t.remote, "rev-parse", "quality-reports^"), w.commit, "built on the branch, never forced");
		const due2 = ((await runCommand("onboard", {}, { cwd: main, now: () => NOW + 14 * DAYS })).due as Record<string, any>[])[0]!;
		assert.deepEqual(due2.reports.map((r: { path: string }) => r.path), [w2.path, w.path]);
		assert.deepEqual(due2.performance.trend.find((x: { metric: string }) => x.metric === "revertsPer100").series, [33.3, 0]);
		assert.equal(due2.performance.trend.find((x: { metric: string }) => x.metric === "revertsPer100").vs, "flat");
		assert.equal(sh(t.remote, "rev-parse", "main"), trunkBefore, "still nothing on the trunk");
	} finally {
		t.done();
	}
});

test("reports to the trunk (the default): one commit, on its own branch for the trunk's PR, holds the doc and the link in the trunk's own section", async () => {
	const t = team(1);
	try {
		const { main, hero } = withDraft(t);
		optIn(main, "## Quality assessment\n\n- Adopted: 2026-11-11\n\n### Reports\n\n- 2026-11-25: [quality-2026-11-25](kb/gone.md)\n");
		const trunk = sh(t.remote, "rev-parse", "main");
		const w = await writeReport(hero, "- Fine.", { now: NOW });
		assert.deepEqual([w.pushed, w.branch, w.into, w.created], [true, "nosedive/katy/assess/2026-12-09", "main", true]);
		assert.equal(sh(t.remote, "rev-parse", "main"), trunk, "the trunk is never pushed");
		assert.deepEqual(sh(t.remote, "diff-tree", "--no-commit-id", "--name-only", "-r", w.branch).split("\n").sort(), ["KATY.md", w.path].sort());
		assert.match(sh(t.remote, "show", `${w.branch}:KATY.md`), new RegExp(`### Reports\\n\\n- 2026-12-09: \\[quality-2026-12-09\\]\\(${w.path}\\).*\\n- 2026-11-25: `));
		// Its PR merges by rebase and fast-forward: the trunk takes the commit as it is.
		sh(t.remote, "update-ref", "refs/heads/main", w.commit!, trunk);
		sh(main, "pull", "-q", "--ff-only");
		const due = ((await runCommand("onboard", {}, { cwd: main, now: () => NOW })).due as Record<string, any>[])[0]!;
		assert.deepEqual(due.performance.missing, ["kb/gone.md"], "a listed report the branch doesn't hold is named, not fatal");
		assert.deepEqual(due.performance.trend.find((x: { metric: string }) => x.metric === "merged").series, [3]);
		// The rules fold leaves the section out: the link landing changed no rule.
		const onboard = await runCommand("onboard", {}, { cwd: main, now: () => NOW });
		assert.doesNotMatch(JSON.stringify((onboard.katyRules as { rules: unknown[] }).rules), /quality-2026/);
	} finally {
		t.done();
	}
});

test("reports to an effort: its name means its branch; a bad section value is a warning, never a failure", async () => {
	const t = team(1);
	try {
		const { main, hero } = withDraft(t);
		const effort = "efforts/quality/01a25000-0000-7000-8000-00000000e001.md";
		commit(main, "effort", {
			[effort]: "---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-00000000e001\nname: quality\ngist: The quality effort\nmeta:\n  pilot: test-pilot\n  branch: nosedive/effort/quality\n---\n\n# quality\n",
			".nosedive/config.yaml": `${readFileSync(join(main, ".nosedive", "config.yaml"), "utf8")}  - ${effort}\n`,
		});
		optIn(main, "## Quality assessment\n\n- Reports to: quality\n- Cadence: fortnightly\n");
		const w = await writeReport(hero, "- Fine.", { now: NOW });
		assert.deepEqual([w.branch, w.effort, w.created], ["nosedive/effort/quality", "quality", true]);
		const due = ((await runCommand("onboard", {}, { cwd: main, now: () => NOW })).due as Record<string, any>[])[0]!;
		assert.deepEqual([due.every, due.target.effort, due.warnings.length], [14, "quality", 1]);
	} finally {
		t.done();
	}
});

test("reports to an effort that only its own branch on origin holds, in either folder efforts live in", async () => {
	const t = team(1);
	try {
		const { main } = t.machines[0]!;
		const config = { reportsTo: "quality" } as Parameters<typeof targetOf>[1];
		const effort = "efforts/quality/01a25000-0000-7000-8000-00000000e001.md";
		for (const branch of ["nosedive/effort/quality", "nosedive/katy/effort/quality"]) {
			sh(main, "checkout", "-q", "-B", "held", "origin/main");
			commit(main, "effort", {
				[effort]: `---\nkind: katy:effort\nid: 01a25000-0000-7000-8000-00000000e001\nname: quality\ngist: g\nmeta:\n  lead: test-pilot\n  hero-branch: ${branch}\n---\n\n# quality\n`,
				".nosedive/config.yaml": `${readFileSync(join(main, ".nosedive", "config.yaml"), "utf8")}  - ${effort}\n`,
			});
			sh(main, "push", "-q", "origin", `held:refs/heads/${branch}`);
			sh(main, "checkout", "-q", "--detach", "origin/main");
			assert.deepEqual(await targetOf(main, config, "main"), { branch, effort: "quality" });
			sh(main, "push", "-q", "origin", `:refs/heads/${branch}`);
			assert.deepEqual(await targetOf(main, config, "main"), { branch: "quality", effort: null });
		}
	} finally {
		t.done();
	}
});

test("the pull: the section's repos (not every repo doc), progress on stderr, three repos at a time, and a budget that marks what it didn't read", async () => {
	const hero = makeHero();
	repos(hero, Array.from({ length: 5 }, (_, i) => ({ id: `01a25000-0000-7000-8000-00000000f00${i}`, name: `r${i}`, origin: `https://github.com/acme/r${i}.git`, trunk: "main" })));
	writeFileSync(join(hero, "KATY.md"), "## Quality assessment\n\n- Repos: r0, r1, r2, r3\n- Adopted: 2026-11-11\n");
	let open = 0;
	let most = 0;
	const slow: Runner = async (cmd, args) => {
		open++;
		most = Math.max(most, open);
		await new Promise((r) => setTimeout(r, 15));
		open--;
		return { code: 0, stdout: "[]", stderr: "" };
	};
	const lines: string[] = [];
	const h = findHero(hero);
	const all = await pull(h, { now: NOW, run: slow, progress: (l) => lines.push(l) });
	assert.deepEqual(all.repos.map((r) => r.repo), ["r0", "r1", "r2", "r3"], "the section's repos, in its order; r4 isn't read");
	assert.equal(most, 3, "three at a time");
	assert.equal(all.partial, undefined);
	assert.match(lines[0]!, /^katy:assess: 4 repos, 3 at a time, budget 480s/);
	assert.ok(lines.some((l) => /^r2 \(gh\): merged PRs 2026-\d\d-\d\d\.\.2026-\d\d-\d\d \[\d+\/\d+\]$/.test(l)), "each slice is said");
	assert.match(lines.at(-1)!, /^katy:assess: done in \d+s, 4 read, 0 unread$/);
	// A budget that runs out partway: repos not started are unread (`budget`), a repo under way reads n/a past it.
	const slower: Runner = async () => (await new Promise((r) => setTimeout(r, 300)), { code: 0, stdout: "[]", stderr: "" });
	const cut = await pull(h, { now: NOW, run: slower, budgetMs: 500, concurrency: 1, progress: () => {} });
	assert.equal(cut.partial, true);
	assert.ok(cut.unread.some((u) => u.code === "budget"), "a repo not started is unread");
	assert.ok(cut.repos.length >= 1);
	assert.match(cut.repos[0]!.notes.join("\n"), /the pull's time budget ran out before/);
	assert.equal(cut.repos[0]!.windows.at(-1)!.merged, null, "what it didn't read reads n/a, not 0");
	const doc = renderReport(cut, "- Partial.", { id: "01a25000-0000-7000-8000-000000000124", heroRoot: null });
	assert.match(doc.text, /^ {2}partial: true$/m);
	assert.match(doc.text, /^Partial: the pull's time budget ran out/m);
	assert.match(doc.text, /^- r\d: the pull's time budget ran out before it was read/m);
});

test("katy:assess without the section refuses with a template; with it, the pull's progress goes to stderr, not stdout", async () => {
	const hero = makeHero();
	const off = await runCommand("assess", { "baseline-until": "2026-11-01" }, { cwd: hero }).catch((e) => e);
	assert.equal(off.code, "opt-in");
	assert.match(off.message, /## Quality assessment\n\n- \*\*Repos\*\*: app, api/);
	assert.deepEqual(await assessmentDueOf(hero), [], "and no chore is due");
});

async function assessmentDueOf(hero: string) {
	return (await runCommand("status", {}, { cwd: hero })).due;
}

test("a section only in the pilot's checkout is never published: --write links nothing it would have to copy", async () => {
	const t = team(1);
	try {
		const { main, hero } = withDraft(t);
		writeFileSync(join(main, "KATY.md"), "# KATY\n\n## Quality assessment\n\n- Reports to: q\n- Private note: not pushed\n");
		const w = await writeReport(hero, "- Fine.", { now: NOW });
		assert.deepEqual([w.pushed, w.branch, w.katyMd], [true, "q", undefined]);
		assert.equal(sh(t.remote, "diff-tree", "--no-commit-id", "--name-only", "-r", "q"), w.path, "the doc only: the local section stays local");
	} finally {
		t.done();
	}
});

test("katy:assess --write opens the report's PR into the trunk, retries a failed open on the next run, skips an abandoned report branch, and due reads only branches origin still has", async () => {
	const t = team(1, "https://github.com/acme/hero.git");
	try {
		const { main, hero } = withDraft(t);
		optIn(main, "## Quality assessment\n\n- Adopted: 2026-11-11\n");
		const file = join(t.root, "findings.md");
		writeFileSync(file, "- Fine.\n");
		// The PR host refuses the create: the report is up, its PR not.
		const down = fakeHost([], { create: "HTTP 502" });
		const first = await assessCommand({ write: file }, { cwd: main, hero, now: () => NOW, run: down.run });
		const branch = (first.written as { branch: string }).branch;
		assert.deepEqual([branch, (first.reportPr as { action: string }).action], ["nosedive/katy/assess/2026-12-09", "failed"]);
		// The next run finds the report there, writes none, and opens the PR it couldn't before.
		const host = fakeHost();
		const again = await assessCommand({ write: file }, { cwd: main, hero, now: () => NOW, run: host.run });
		assert.deepEqual([(again.written as { existing?: unknown }).existing !== undefined, (again.written as { branch: string }).branch, (again.reportPr as { action: string }).action], [true, branch, "created"]);
		assert.deepEqual(host.prs.map((p) => [p.branch, p.target, p.title]), [[branch, "main", "root(hero): katy's quality report (quality-2026-12-09)"]]);
		// Its PR abandoned: the same day's run skips that branch, its own, and writes the period's report on the next one.
		host.prs[0]!.state = "closed";
		const anew = await assessCommand({ write: file }, { cwd: main, hero, now: () => NOW, run: host.run });
		const next = (anew.written as { branch: string }).branch;
		assert.deepEqual([(anew.written as { pushed: boolean }).pushed, next, (anew.reportPr as { action: string }).action], [true, "nosedive/katy/assess/2026-12-09-2", "created"]);
		// due reads no network: the abandoned branch, recorded by --write, is skipped there too.
		assert.equal((await newestAssessment(main, undefined, undefined, { now: NOW }))?.ref, `refs/remotes/origin/${next}`);
		sh(t.remote, "update-ref", "-d", `refs/heads/${next}`);
		sh(main, "update-ref", "-d", `refs/remotes/origin/${next}`);
		assert.equal(await newestAssessment(main, undefined, undefined, { now: NOW }), null, "the abandoned branch's report never counts");
	} finally {
		t.done();
	}
});

test("katy:assess --write: a report merged into the trunk by rebase (new sha) is on the trunk, gets no second PR, and a deleted report branch is pruned for due", async () => {
	const t = team(1, "https://github.com/acme/hero.git");
	try {
		const { main, hero } = withDraft(t);
		optIn(main, "## Quality assessment\n\n- Adopted: 2026-11-11\n");
		const file = join(t.root, "findings.md");
		writeFileSync(file, "- Fine.\n");
		const host = fakeHost();
		const first = await assessCommand({ write: file }, { cwd: main, hero, now: () => NOW, run: host.run });
		const branch = (first.written as { branch: string; commit: string }).branch;
		const commit = (first.written as { commit: string }).commit;
		assert.equal(host.prs.length, 1);
		// The PR merges by rebase: the trunk takes a copy with a new sha; the report branch is deleted on origin.
		const trunk = sh(t.remote, "rev-parse", "main");
		const other = sh(main, "commit-tree", "-p", trunk, "-m", "feat(x): other", sh(main, "rev-parse", `${trunk}^{tree}`));
		const copy = sh(main, "commit-tree", "-p", other, "-m", "root(hero): quality report", sh(main, "rev-parse", `${commit}^{tree}`));
		sh(main, "push", "-q", "origin", `${copy}:refs/heads/main`);
		host.prs[0]!.state = "merged";
		sh(t.remote, "update-ref", "-d", `refs/heads/${branch}`);
		const again = await assessCommand({ write: file }, { cwd: main, hero, now: () => NOW, run: host.run });
		assert.deepEqual([(again.written as { branch: string }).branch, (again.written as { existing?: unknown }).existing !== undefined, again.reportPr], ["main", true, undefined]);
		assert.equal(host.prs.length, 1, "no second PR");
		assert.equal(sh(main, "for-each-ref", "--format=%(refname)", "refs/remotes/origin/nosedive/katy/assess/"), "", "the deleted report branch is pruned, so due no longer reads it");
		assert.equal((await newestAssessment(main, undefined, undefined, { now: NOW }))?.ref, "refs/remotes/origin/main");
	} finally {
		t.done();
	}
});

test("abandoned(): only the newest PR from a branch counts, on gh and az", async () => {
	const pr = (id: string, state: "open" | "merged" | "closed") => ({ id, title: "t", body: "", draft: false, branch: "b", target: "main", state });
	for (const origin of ["https://github.com/o/hero.git", "https://dev.azure.com/example-org/example-project/_git/hero"]) {
		const ask = async (prs: ReturnType<typeof pr>[]) => {
			const chosen = providerFor(origin, { run: fakeHost(prs).run });
			assert.ok(chosen.provider, origin);
			return chosen.provider.abandoned("b", "main");
		};
		assert.equal(await ask([pr("41", "closed")]), true, origin);
		assert.equal(await ask([pr("41", "closed"), pr("42", "open")]), false, `${origin}: a newer open PR beats an older abandoned one`);
		assert.equal(await ask([pr("41", "open"), pr("42", "closed")]), true, `${origin}: the newest is abandoned`);
		assert.equal(await ask([]), false, `${origin}: none`);
	}
});

test("abandoned.json (per machine): a reopened PR counts again, an entry whose branch is gone is dropped, and due skips a report branch a cadence old that never merged", async () => {
	const t = team(1, "https://github.com/acme/hero.git");
	try {
		const { main, hero } = withDraft(t);
		optIn(main, "## Quality assessment\n\n- Adopted: 2026-11-11\n");
		const file = join(t.root, "findings.md");
		writeFileSync(file, "- Fine.\n");
		const record = join(hero.local, "katy", "assess", "abandoned.json");
		const host = fakeHost();
		await assessCommand({ write: file }, { cwd: main, hero, now: () => NOW, run: host.run });
		host.prs[0]!.state = "closed";
		const second = await assessCommand({ write: file }, { cwd: main, hero, now: () => NOW, run: host.run });
		assert.equal((second.written as { branch: string }).branch, "nosedive/katy/assess/2026-12-09-2");
		assert.deepEqual(JSON.parse(readFileSync(record, "utf8")), ["nosedive/katy/assess/2026-12-09"]);
		// The PR reopened, and an entry for a branch origin no longer has: the next run drops both.
		host.prs[0]!.state = "open";
		writeFileSync(record, JSON.stringify(["nosedive/katy/assess/2026-12-09", "nosedive/katy/assess/gone"]));
		const third = await assessCommand({ write: file }, { cwd: main, hero, now: () => NOW, run: host.run });
		assert.deepEqual([(third.written as { branch: string }).branch, (third.written as { existing?: unknown }).existing !== undefined, (third.reportPr as { action: string }).action], ["nosedive/katy/assess/2026-12-09", true, "found"]);
		assert.deepEqual(JSON.parse(readFileSync(record, "utf8")), []);
		// due (no network): the reports on these branches stand for their period, but not once a cadence old unmerged.
		assert.equal((await newestAssessment(main, undefined, undefined, { now: NOW }))?.assessed, "2026-12-09");
		assert.equal(await newestAssessment(main, undefined, undefined, { now: NOW + 14 * 86_400_000 }), null);
		assert.equal((await assessmentDue(main, NOW + 14 * 86_400_000)).due, true);
	} finally {
		t.done();
	}
});
