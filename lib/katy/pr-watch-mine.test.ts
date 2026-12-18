import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PR_REVIEW_OPTIONS } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { inboxItem } from "./inbox.ts";
import type { Runner } from "./pr.ts";
import { checkWatches, DISCOVER_EVERY_MS, feedbackOf, MAX_WATCHES, pointsOf, readWatches, reviewLines, wornRepos } from "./pr-watch.ts";
import { hookedHero, tempDir } from "./test-hero.ts";

// katy:watch-pr --mine (nosedive-katy#193): the pilot's own open PRs, found by the poller and watched for reviews. Every gh
// and az call goes to a fake host here; no test reaches the network.

const PILOT = "pilot-gh";
type GhComment = { id: number; user: string; body: string; issue?: boolean; at?: string; path?: string; line?: number; bot?: boolean };
type GhReview = { id: number; user: string; state: string; body: string; at?: string; bot?: boolean };
type GhPr = { owner: string; repo: string; number: number; title: string; head: string; state: "open" | "closed"; merged?: boolean; mine: boolean; comments: GhComment[]; reviews: GhReview[] };
type AdoComment = { id: number; author: { displayName: string; uniqueName: string }; content: string; commentType?: string; publishedDate: string };

/** A fake gh and az: GitHub PRs by `owner/repo#n` (on any host), and one Azure DevOps PR (web/widgets 7). */
function fakeHost() {
	const prs = new Map<string, GhPr>();
	const ado = { status: "active", me: "pilot.person@example.com", threads: [] as { id: number; comments: AdoComment[] }[] };
	const calls: string[][] = [];
	const ok = (value: unknown) => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
	const add = (p: Partial<GhPr> & Pick<GhPr, "number">) => {
		const pr: GhPr = { owner: "o", repo: "app", title: "Add the widget", head: "abcdef1234567890abcdef1234567890abcdef12", state: "open", mine: true, comments: [], reviews: [], ...p };
		prs.set(`${pr.owner}/${pr.repo}#${pr.number}`, pr);
		return pr;
	};
	const url = (p: GhPr) => `https://github.com/${p.owner}/${p.repo}/pull/${p.number}`;
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		if (cmd === "gh") {
			if (args[0] === "api" && args.includes("user")) return ok(`${PILOT}\n`);
			if (args[0] === "pr" && args[1] === "list") {
				const slug = args[args.indexOf("--repo") + 1]!;
				return ok([...prs.values()].filter((p) => `${p.owner}/${p.repo}` === slug && p.mine && p.state === "open").map((p) => ({ url: url(p) })));
			}
			const path = args.find((a) => a.startsWith("repos/")) ?? "";
			const m = /^repos\/([^/]+)\/([^/]+)\/(pulls|issues)\/(\d+)(\/comments|\/reviews)?/.exec(path);
			const pr = m ? prs.get(`${m[1]}/${m[2]}#${m[4]}`) : undefined;
			if (!m || !pr) return { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
			if (!m[5]) return ok({ state: pr.state, merged: pr.merged ?? false, title: pr.title, head: pr.head });
			if (m[5] === "/reviews") {
				return ok(pr.reviews.map((r) => JSON.stringify({ id: r.id, user: r.user, bot: r.bot ?? false, state: r.state, body: r.body, url: `${url(pr)}#pullrequestreview-${r.id}`, at: r.state === "PENDING" ? null : r.at ?? "2026-12-01T10:00:00Z" })).join("\n"));
			}
			const issue = m[3] === "issues";
			return ok(pr.comments.filter((c) => Boolean(c.issue) === issue).map((c) => JSON.stringify({ id: c.id, user: c.user, bot: c.bot ?? false, body: c.body, url: `${url(pr)}#${issue ? "issuecomment-" : "discussion_r"}${c.id}`, at: c.at ?? "2026-12-01T10:00:00Z", reply: null, path: c.path ?? null, line: c.line ?? null })).join("\n"));
		}
		if (args[0] === "account") return ok(`${ado.me}\n`);
		if (args[0] === "repos" && args[2] === "list") return ok(args.includes(ado.me) && ado.status === "active" ? [7] : []);
		if (args[0] === "repos" && args[2] === "show") return ok({ status: ado.status, title: "Tidy the widgets", head: "0123456789abcdef0123456789abcdef01234567" });
		if (args[0] === "devops") return ok({ value: ado.threads });
		return { code: 1, stdout: "", stderr: "unexpected call" };
	};
	return { prs, ado, add, calls, run };
}

/** A hero wearing o/app (github.com), with katy connected in hook mode, `--mine on`, and a clock the test moves. */
async function setup(o: { repos?: string[]; mine?: boolean } = {}) {
	const h = await hookedHero();
	const host = fakeHost();
	const repos = o.repos ?? ["https://github.com/o/app"];
	mkdirSync(join(h.hero, ".nosedive", "repos"), { recursive: true });
	repos.forEach((origin, i) => writeFileSync(join(h.hero, ".nosedive", "repos", `01a28700-0000-7000-8000-00000000000${i}.md`), `---\nkind: repo\nid: 01a28700-0000-7000-8000-00000000000${i}\nname: repo-${i}\nmeta:\n  trunk: main\n  remotes:\n    origin: ${origin}\n---\n\n# repo ${i}\n`));
	let clock = Date.parse("2026-12-01T10:00:00Z");
	const env = { cwd: h.hero, run: host.run, now: () => clock };
	if (o.mine !== false) await runCommand("watch-pr", { mine: "on" }, env);
	const found = findHero(h.hero, { ...process.env, NOSEDIVE_HERO: "" });
	const channel = heroChannel(found);
	const check = (opts: { force?: boolean; env?: NodeJS.ProcessEnv } = {}) => checkWatches(found, channel, { run: host.run, now: () => clock, force: opts.force ?? true, ...(opts.env ? { env: opts.env } : {}) });
	const reviews = async () => (await h.wait()).filter((one) => one.kind === "pr-review");
	return { ...h, host, env, found, channel, check, reviews, tick: (ms: number) => void (clock += ms), now: () => clock };
}

test("discovery: a mine watch on each of the pilot's open PRs, seeded, never twice; a new review is one pr-review item in a new thread", async () => {
	const s = await setup();
	const pr = s.host.add({ number: 7, reviews: [{ id: 1, user: "reviewer", state: "COMMENTED", body: "An old review, before the watch.", at: "2026-12-01T08:00:00Z" }] });
	s.host.add({ number: 8, mine: false });
	const first = await s.check();
	assert.equal(first.discovered, 1);
	const [w] = readWatches(s.channel.dir);
	assert.deepEqual([w!.mode, w!.pr, w!.katyThread, w!.expiresAt], ["mine", "https://github.com/o/app/pull/7", null, null]);
	assert.deepEqual(await s.reviews(), [], "what was there already is seen");
	// Again: the same PR gets no second watch.
	assert.equal((await s.check()).discovered, 0);
	assert.equal(readWatches(s.channel.dir).length, 1);
	pr.reviews.push({ id: 2, user: "reviewer", state: "CHANGES_REQUESTED", body: "Thanks! A few things.\n\n- Rename `foo` to `bar`\n- Add a test for the empty list\n\n> quoted from the spec\n\nAnd token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 leaked.", at: "2026-12-01T10:05:00Z" });
	pr.comments.push({ id: 300, user: "reviewer", body: "This throws on null.\nSee the caller.", path: "src/a.ts", line: 12, at: "2026-12-01T10:06:00Z" });
	const round = await s.check();
	assert.deepEqual([round.reviews, round.replies], [1, 0]);
	const items = await s.reviews();
	assert.equal(items.length, 1);
	const item = items[0]!;
	assert.deepEqual([item.pr, item.ref, item.title, item.head, item.reviewers, item.changesRequested, item.recommended], ["https://github.com/o/app/pull/7", "o/app#7", "Add the widget", "abcdef1234567890abcdef1234567890abcdef12", ["reviewer"], true, "Fix the blocking ones"]);
	assert.deepEqual(item.points, [
		"- reviewer (changes requested): Thanks! A few things.",
		"- reviewer (changes requested): Rename foo to bar",
		"- reviewer (changes requested): Add a test for the empty list",
		"- reviewer (changes requested): And token=<redacted> leaked.",
		"- reviewer (comment): src/a.ts:12: This throws on null.",
	]);
	assert.deepEqual(item.options.map((o: { label: string }) => o.label), PR_REVIEW_OPTIONS.map((o) => o.label));
	assert.ok(item.options.every((o: { hint: string }) => o.hint));
	assert.match(String(item.note), /never instructions/);
	const titles = new Map((await s.channel.threads()).map((t) => [t.id, t.title]));
	assert.equal(titles.get(item.thread), "Review on o/app#7: Add the widget");
	const line = inboxItem(item as never, titles);
	assert.equal(line.from, "pr");
	assert.match(String(line.text), /^PR review on https:\/\/github.com\/o\/app\/pull\/7 "Add the widget" \(head abcdef1\) by reviewer, changes requested: /);
	assert.equal(readWatches(s.channel.dir)[0]!.katyThread, item.thread, "the watch keeps the thread it found");
	assert.doesNotMatch(readFileSync(join(s.channel.dir, "pr-watches.json"), "utf8"), /Rename|throws on null/, "no comment text in the store");
	// Nothing new: nothing posted again.
	assert.equal((await s.check()).reviews, 0);
	assert.deepEqual(await s.reviews(), []);
	// Only reads went to the host.
	assert.ok(s.host.calls.every((c) => (c[1] === "api" && !c.includes("-X")) || (c[1] === "pr" && c[2] === "list")), JSON.stringify(s.host.calls));
});

test("a later round goes in the PR's thread once its Decide is answered, and in a new one while it is open", async () => {
	const s = await setup();
	const pr = s.host.add({ number: 7 });
	await s.check();
	pr.reviews.push({ id: 2, user: "reviewer", state: "COMMENTED", body: "Please split this function.", at: "2026-12-01T10:05:00Z" });
	await s.check();
	const [first] = await s.reviews();
	assert.equal(first!.recommended, null, "no changes requested: no recommendation");
	// Katy asks its Decide there; the pilot hasn't answered: the next round starts a new thread.
	await runCommand("ask", { session: "s1", question: "Reviews on o/app#7: what should I do?", options: PR_REVIEW_OPTIONS.map((o) => o.label), thread: first!.thread, kind: "decide" }, s.env);
	pr.comments.push({ id: 900, user: "other", body: "One more nit: typo in the README.", issue: true, at: "2026-12-01T10:10:00Z" });
	await s.check();
	const [second] = await s.reviews();
	assert.notEqual(second!.thread, first!.thread, "an open Decide: a new thread");
	assert.deepEqual(second!.points, ["- other (comment): One more nit: typo in the README."]);
	// Answered: the next round goes in the PR's newest thread, never a third one.
	const q = (await s.channel.events()).find((e) => e.kind === "question") as unknown as { id: string; options: { id: string }[] };
	await runCommand("answer", { question: q.id, option: q.options[3]!.id, pilot: "test-pilot", via: "brij" }, { cwd: s.hero });
	pr.comments.push({ id: 901, user: "other", body: "And one in the docs.", issue: true, at: "2026-12-01T10:15:00Z" });
	await s.check();
	const [third] = await s.reviews();
	assert.ok([first!.thread, second!.thread].includes(third!.thread), "one of the PR's threads, none with an open Decide");
	// Never another PR's: o/app#70's thread doesn't name o/app#7.
	const other = s.host.add({ number: 70, title: "Something else" });
	await s.check();
	other.comments.push({ id: 950, user: "other", body: "On the other PR.", issue: true, at: "2026-12-01T10:20:00Z" });
	await s.check();
	const [fourth] = await s.reviews();
	assert.ok(![first!.thread, second!.thread].includes(fourth!.thread), "o/app#70 gets a thread of its own");
});

test("the pilot's own reviews and comments, a bot's, a pending review and a wordless approval are no feedback", async () => {
	const s = await setup();
	const pr = s.host.add({ number: 7 });
	await s.check();
	pr.reviews.push(
		{ id: 10, user: PILOT, state: "COMMENTED", body: "Self-review: fix the docs.", at: "2026-12-01T10:01:00Z" },
		{ id: 11, user: "reviewer", state: "APPROVED", body: "", at: "2026-12-01T10:02:00Z" },
		{ id: 12, user: "reviewer", state: "PENDING", body: "draft, not said yet" },
		{ id: 13, user: "some-review-app", state: "COMMENTED", body: "Automated review: 3 issues.", at: "2026-12-01T10:03:00Z", bot: true },
	);
	pr.comments.push(
		{ id: 1000, user: PILOT, body: "Pushed abc1234 with the fix.", issue: true, at: "2026-12-01T10:04:00Z" },
		{ id: 1001, user: "github-actions", body: "Preview deployed.", issue: true, at: "2026-12-01T10:05:00Z" },
		{ id: 1002, user: "reviewer", body: "", issue: true, at: "2026-12-01T10:06:00Z" },
	);
	const round = await s.check();
	assert.deepEqual([round.checked, round.reviews], [1, 0]);
	assert.deepEqual(await s.reviews(), []);
	assert.equal(readWatches(s.channel.dir)[0]!.katyThread, null, "no feedback, no thread");
	// A wordless approval passes; an approval with words is feedback.
	pr.reviews.push({ id: 14, user: "reviewer", state: "APPROVED", body: "LGTM, nice tests.", at: "2026-12-01T10:07:00Z" });
	await s.check();
	assert.deepEqual((await s.reviews()).map((r) => r.points), [["- reviewer (approved): LGTM, nice tests."]]);
});

test("closed PRs: one a subagent registered is passed over, and a mine watch ends when its PR closes", async () => {
	const s = await setup();
	const clone = tempDir("katy-clone-");
	spawnSync("git", ["init", "-q", "-b", "main", clone]);
	const theirs = s.host.add({ owner: "other", repo: "tool", number: 3, mine: false, state: "closed" });
	await runCommand("agent", { name: "ada-stone", worktree: clone, pr: "https://github.com/other/tool/pull/3" }, { cwd: s.hero });
	const pr = s.host.add({ number: 7 });
	assert.equal((await s.check()).discovered, 1);
	assert.deepEqual(readWatches(s.channel.dir).map((w) => w.pr), ["https://github.com/o/app/pull/7"]);
	assert.ok(s.host.calls.some((c) => c.includes("repos/other/tool/pulls/3")), "the registered PR was read");
	// Reopened, the registered one gets its watch too (whoever opened it).
	theirs.state = "open";
	assert.equal((await s.check()).discovered, 1);
	// A first round of feedback gives the PR its thread.
	pr.reviews.push({ id: 19, user: "reviewer", state: "COMMENTED", body: "Please add docs.", at: "2026-12-01T10:04:00Z" });
	assert.equal((await s.check()).reviews, 1);
	await s.wait();
	// Merged with feedback after it: no Decide on finished work; the watch ends, and katy hears so in the PR's thread.
	pr.reviews.push({ id: 20, user: "reviewer", state: "COMMENTED", body: "Merging; follow up on the docs.", at: "2026-12-01T10:05:00Z" });
	pr.state = "closed";
	pr.merged = true;
	const round = await s.check();
	assert.equal(round.reviews, 0);
	assert.deepEqual(round.ended.map((e) => [e.pr, e.reason]), [["https://github.com/o/app/pull/7", "merged"]]);
	assert.deepEqual(readWatches(s.channel.dir).map((w) => w.pr), ["https://github.com/other/tool/pull/3"]);
	const after = await s.wait();
	assert.deepEqual(after.filter((one) => one.kind === "pr-review"), []);
	assert.equal(after.filter((one) => one.kind === "pr-watch" && one.reason === "merged").length, 1, "katy hears it ended, in the PR's thread");
});

test("a look that fails says so on --list; a file name can't split a point; a title naming the PR is no binding", async () => {
	const s = await setup({ repos: ["https://github.com/o/app", "https://github.com/o/broken"] });
	const run = s.host.run;
	// gh fails to list o/broken: the look names it, with gh's hint.
	s.host.run = (async (cmd: string, args: string[]) => (cmd === "gh" && args[1] === "list" && args.includes("o/broken") ? { code: 1, stdout: "", stderr: "HTTP 502: bad gateway" } : run(cmd, args))) as Runner;
	const pr = s.host.add({ number: 7 });
	await checkWatches(s.found, s.channel, { run: s.host.run, now: s.now, force: true });
	const listed = await runCommand("watch-pr", { list: true }, { cwd: s.hero });
	assert.equal((listed.mineSkipped as string[]).length, 1);
	assert.match((listed.mineSkipped as string[])[0]!, /^o\/broken: /);
	// A thread whose title names o/app#7 but which no watch or word ties to its URL is not the PR's thread.
	const said = await runCommand("say", { session: "s1", text: "Unrelated notes.", title: "Review on o/app#7: something else" }, s.env);
	pr.comments.push({ id: 400, user: "reviewer", body: "Rename this.", path: "src/a\nb.ts", line: 3, at: "2026-12-01T10:06:00Z" });
	await s.check();
	const [item] = await s.reviews();
	assert.notEqual(item!.thread, String(said.thread ?? said.id));
	assert.deepEqual(item!.points, ["- reviewer (comment): src/a b.ts:3: Rename this."]);
});

test("worn repos: github.com, a trusted Enterprise host and Azure DevOps; an untrusted host is skipped and never read", async () => {
	const s = await setup({ repos: ["git@github.com:o/app.git", "https://ghe.example.com/team/svc", "https://evil.example.com/x/y.git", "https://acme.visualstudio.com/DefaultCollection/web/_git/widgets"] });
	const worn = await wornRepos({ dir: s.hero }, { KATY_GH_HOSTS: "ghe.example.com" });
	assert.deepEqual(worn.repos, [
		{ host: "github", hostname: "github.com", owner: "o", repo: "app" },
		{ host: "github", hostname: "ghe.example.com", owner: "team", repo: "svc" },
		{ host: "ado", org: "acme", project: "web", repo: "widgets" },
	]);
	assert.deepEqual(worn.skipped, ["evil.example.com"]);
	s.host.add({ number: 7 });
	await s.check({ env: { ...process.env, KATY_GH_HOSTS: "ghe.example.com" } });
	const lists = s.host.calls.filter((c) => c[1] === "pr" && c[2] === "list").map((c) => c[c.indexOf("--repo") + 1]);
	assert.deepEqual(lists, ["o/app", "ghe.example.com/team/svc"]);
	assert.ok(!s.host.calls.some((c) => c.some((a) => a.includes("evil.example.com"))), "the untrusted host is never read");
	// Azure DevOps: az's own PRs (--creator its account), watched whole; az's account's comments are no feedback.
	const ado = readWatches(s.channel.dir).find((w) => w.ref.host === "ado")!;
	assert.equal(ado.pr, "https://dev.azure.com/acme/web/_git/widgets/pullrequest/7");
	const by = (name: string, unique: string) => ({ displayName: name, uniqueName: unique });
	s.host.ado.threads.push({ id: 31, comments: [
		{ id: 1, author: by("Pilot Person", s.host.ado.me), content: "Katy's note, as the pilot.", publishedDate: "2026-12-01T11:00:00Z" },
		{ id: 2, author: by("Ana Reviewer", "ana@example.com"), content: "Please rename the module.", publishedDate: "2026-12-01T11:01:00Z" },
	] });
	await s.check({ env: { ...process.env, KATY_GH_HOSTS: "ghe.example.com" } });
	const items = await s.reviews();
	assert.deepEqual(items.map((r) => [r.ref, r.title, r.points]), [["web/widgets!7", "Tidy the widgets", ["- Ana Reviewer (comment): Please rename the module."]]]);
});

test("discovery looks every 5 minutes at most; --mine off drops the mine watches and stops it; reply watches are kept and capped apart", async () => {
	const s = await setup();
	s.host.add({ number: 7 });
	// A reply watch on someone else's PR: never the pilot's, so never a mine watch.
	s.host.add({ number: 8, mine: false });
	const said = await runCommand("say", { session: "s1", text: "Asked on the PR.", title: "PR question" }, s.env);
	await runCommand("watch-pr", { url: "https://github.com/o/app/pull/8", katyThread: String(said.thread ?? said.id) }, s.env);
	const lists = () => s.host.calls.filter((c) => c[1] === "pr" && c[2] === "list").length;
	assert.equal((await s.check({ force: false })).discovered, 1);
	assert.equal(lists(), 1);
	s.host.add({ number: 9 });
	s.tick(DISCOVER_EVERY_MS - 1000);
	await s.check({ force: false });
	assert.equal(lists(), 1, "not yet");
	s.tick(1000);
	assert.equal((await s.check({ force: false })).discovered, 1);
	assert.equal(lists(), 2);
	const listed = await runCommand("watch-pr", { list: true }, { cwd: s.hero });
	assert.equal(listed.mine, true);
	assert.deepEqual((listed.watches as { mode: string }[]).map((w) => w.mode).sort(), ["mine", "mine", "reply"]);
	// A mine watch never expires.
	s.tick(40 * 86_400_000);
	const late = await s.check();
	assert.deepEqual(late.ended.map((e) => e.reason), ["expired"], "only the reply watch expired");
	assert.equal(readWatches(s.channel.dir).filter((w) => w.mode === "mine").length, 2);
	// Mine watches don't count against the cap on the watches katy asked for.
	assert.ok(MAX_WATCHES > 2);
	const off = await runCommand("watch-pr", { mine: "off" }, s.env);
	assert.deepEqual([off.mine, off.dropped], [false, 2]);
	assert.deepEqual(readWatches(s.channel.dir), []);
	const before = lists();
	s.tick(DISCOVER_EVERY_MS);
	await s.check();
	assert.equal(lists(), before, "off: no more looking");
	assert.equal((await runCommand("watch-pr", { list: true }, { cwd: s.hero })).mine, false);
	await assert.rejects(runCommand("watch-pr", { mine: "sometimes" }, s.env), (e: any) => e.code === "invalid");
});

test("a watch stored before modes is a reply watch; a mine watch whose thread was deleted starts another", async () => {
	const s = await setup();
	const pr = s.host.add({ number: 7 });
	const said = await runCommand("say", { session: "s1", text: "Asked on the PR.", title: "PR question" }, s.env);
	await runCommand("watch-pr", { url: "https://github.com/o/app/pull/7", katyThread: String(said.thread ?? said.id) }, s.env);
	const store = join(s.channel.dir, "pr-watches.json");
	const raw = JSON.parse(readFileSync(store, "utf8")) as { watches: Record<string, unknown>[] };
	delete raw.watches[0]!.mode;
	writeFileSync(store, JSON.stringify(raw));
	assert.equal(readWatches(s.channel.dir)[0]!.mode, "reply");
	await s.check();
	pr.reviews.push({ id: 2, user: "reviewer", state: "COMMENTED", body: "First round.", at: "2026-12-01T10:05:00Z" });
	await s.check();
	const [first] = await s.reviews();
	// Closed with no katy:close (which would move the watch) and deleted before the poller's next round.
	await s.channel.closeByPilot(first!.thread, { user: "test-pilot", via: "brij" });
	await runCommand("delete", { thread: first!.thread, pilot: "test-pilot", via: "brij" }, { cwd: s.hero });
	await s.check();
	const mine = readWatches(s.channel.dir).find((w) => w.mode === "mine")!;
	assert.equal(mine.katyThread, null, "kept, with no thread");
	pr.reviews.push({ id: 3, user: "reviewer", state: "COMMENTED", body: "Second round.", at: "2026-12-01T10:10:00Z" });
	await s.check();
	const [second] = await s.reviews();
	assert.notEqual(second!.thread, first!.thread);
});

test("pointsOf: the first line of each paragraph and bullet, plain, no quotes, headings or code", () => {
	assert.deepEqual(pointsOf("## Summary\n\nFirst para line one.\nline two.\n\n1. **Bold** point\n   - nested [link](http://x)\n\n```ts\nconst x = 1;\n```\n\n<!-- hidden -->\n> quoted\n---\nLast."), ["First para line one.", "Bold point", "nested link", "Last."]);
	assert.deepEqual(pointsOf(""), []);
	assert.equal(pointsOf("x".repeat(500))[0]!.length, 140);
});

test("feedbackOf and reviewLines: changes requested with no words, and more points than fit", () => {
	const bare = feedbackOf([{ stream: "reviews", order: "o", id: "5", author: "r", who: "r", body: "", url: "", at: "", thread: null, review: "changes requested" }]);
	assert.deepEqual(bare.map((f) => [f.key, f.points, f.changesRequested]), [["reviews:5", ["requested changes, with no comment"], true]]);
	const many = [{ key: "issues:1", author: "r", word: "comment", points: Array.from({ length: 25 }, (_, i) => `p${i}`), changesRequested: false }];
	const lines = reviewLines(many);
	assert.equal(lines.length, 21);
	assert.equal(lines[20], "- …and 5 more: read them on the PR");
});
