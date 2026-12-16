import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import type { Runner } from "./pr.ts";
import { decideText, newFeedback, POLL_EVERY_MS, pointsOf, REVIEW_OPTIONS, reviewsFile } from "./reviews.ts";
import { makeHero, startApp, tempDir } from "./test-hero.ts";

const PILOT = "pilot-gh";
const URL = "https://github.com/o/app/pull/7";

type Review = { id: string; author: { login: string }; state: string; body: string };
type Comment = { id: string; author: { login: string }; body: string; viewerDidAuthor?: boolean };
type Listed = { number: number; url: string; title: string; state: string; headRefOid: string; reviews: Review[]; comments: Comment[] };

const pr = (over: Partial<Listed> = {}): Listed => ({ number: 7, url: URL, title: "Add the widget", state: "OPEN", headRefOid: "abcdef1234567890", reviews: [], comments: [], ...over });

/** A gh that answers the pilot's login, `pr list` for o/app, `pr view` for registered PRs and the inline-comment query. */
function fakeGh(host: { list: Listed[]; views?: Record<string, Listed>; inline?: Record<string, { path: string; line: number; body: string }[]> }) {
	const calls: string[][] = [];
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		const ok = (value: unknown) => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
		if (args[0] === "api" && args[1] === "user") return ok(`${PILOT}\n`);
		if (args[0] === "pr" && args[1] === "list") return args[3] === "o/app" ? ok(host.list) : ok([]);
		if (args[0] === "pr" && args[1] === "view") return host.views?.[args[2]!] ? ok(host.views[args[2]!]) : { code: 1, stdout: "", stderr: "no pull requests found" };
		if (args[0] === "api" && args[1] === "graphql") {
			const nodes = Object.entries(host.inline ?? {}).map(([id, comments]) => ({ id, comments: { nodes: comments } }));
			return ok({ data: { repository: { pullRequest: { reviews: { nodes } } } } });
		}
		return { code: 1, stdout: "", stderr: `unexpected gh ${args.join(" ")}` };
	};
	return { run, calls };
}

/** A hero wearing o/app on GitHub, with katy connected as s1, and a clock the test moves. */
async function reviewHero() {
	const hero = makeHero();
	mkdirSync(join(hero, ".nosedive", "repos"), { recursive: true });
	writeFileSync(join(hero, ".nosedive", "repos", "01a25325-0000-7000-8000-0000000000a1.md"), "---\nkind: repo\nid: 01a25325-0000-7000-8000-0000000000a1\nname: app\nmeta:\n  url: https://github.com/o/app\n  trunk: main\n---\n\n# app\n");
	startApp(hero);
	await runCommand("connect", { session: "s1", harness: "codex", mode: "hook" }, { cwd: hero });
	const clock = { at: Date.parse("2026-12-16T12:00:00Z") };
	const channel = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }));
	const questions = async () => (await channel.events()).filter((e) => e.kind === "question") as unknown as { text: string; title?: string; thread?: string; options: { label: string }[]; attention?: string }[];
	const poll = async (run: Runner, extra: Record<string, unknown> = {}) => {
		clock.at += POLL_EVERY_MS + 1000;
		return runCommand("pr", { session: "s1", reviews: true, ...extra }, { cwd: hero, run, now: () => clock.at });
	};
	return { hero, clock, channel, questions, poll };
}

const review = (id: string, login: string, body: string, state = "CHANGES_REQUESTED"): Review => ({ id, author: { login }, state, body });

test("a new review from another account is one Decide in a thread titled for its PR, its points one line each", async () => {
	const h = await reviewHero();
	const gh = fakeGh({
		list: [pr({ reviews: [review("PRR_1", "reviewer", "Thanks! A few things.\n\n- Rename `foo` to `bar`\n- Add a test for the empty list\n\n> quoted from the spec\n\nOtherwise looks good.")] })],
		inline: { PRR_1: [{ path: "src/a.ts", line: 12, body: "This throws on null.\nSee the caller." }] },
	});
	const r = await h.poll(gh.run);
	const asked = r.asked as Record<string, unknown>[];
	assert.equal(asked.length, 1);
	assert.deepEqual([asked[0]!.number, asked[0]!.reviewers, asked[0]!.ids, asked[0]!.newThread, asked[0]!.recommended], [7, ["reviewer"], ["PRR_1"], true, "Fix the blocking ones"]);
	const qs = await h.questions();
	assert.equal(qs.length, 1);
	assert.equal(qs[0]!.title, "Review on o/app#7: Add the widget");
	assert.equal(qs[0]!.attention, "decide");
	assert.deepEqual(qs[0]!.options.map((o) => o.label), [...REVIEW_OPTIONS]);
	assert.equal(qs[0]!.text, [
		`reviewer left feedback on o/app#7 "Add the widget" (${URL}), head abcdef1:`,
		"- reviewer (changes requested): Thanks! A few things.",
		"- reviewer (changes requested): Rename foo to bar",
		"- reviewer (changes requested): Add a test for the empty list",
		"- reviewer (changes requested): Otherwise looks good.",
		"- reviewer (changes requested): src/a.ts:12: This throws on null.",
		"What should I do? Nothing is posted to the PR without your pick.",
	].join("\n"));
	const state = JSON.parse(readFileSync(reviewsFile(findHero(h.hero, { ...process.env, NOSEDIVE_HERO: "" })), "utf8")) as { handled: Record<string, { pr: string }> };
	assert.deepEqual(Object.keys(state.handled), ["PRR_1"]);
	assert.equal(state.handled.PRR_1!.pr, URL);
	// Only reads went to GitHub: nothing was posted to the PR.
	assert.ok(gh.calls.every((c) => (c[1] === "api" && (c[2] === "user" || c[2] === "graphql")) || (c[1] === "pr" && (c[2] === "list" || c[2] === "view"))), JSON.stringify(gh.calls));
});

test("the same review on a later poll asks nothing; a new one asks again, in the PR's thread once its Decide is answered", async () => {
	const h = await reviewHero();
	const first = pr({ reviews: [review("PRR_1", "reviewer", "Please split this function.")] });
	await h.poll(fakeGh({ list: [first] }).run);
	assert.deepEqual(((await h.poll(fakeGh({ list: [first] }).run)).asked as unknown[]), []);
	assert.equal((await h.questions()).length, 1, "asked once");
	// The pilot answers; a second review then lands in the same thread.
	const q = (await h.channel.events()).find((e) => e.kind === "question") as unknown as { id: string; options: { id: string }[] };
	await runCommand("answer", { question: q.id, option: q.options[3]!.id, pilot: "test-pilot", via: "brij" }, { cwd: h.hero });
	const second = pr({ reviews: [first.reviews[0]!, review("PRR_2", "other", "One more nit: typo in the README.", "COMMENTED")] });
	const r = await h.poll(fakeGh({ list: [second] }).run);
	const asked = r.asked as Record<string, unknown>[];
	assert.deepEqual([asked.length, asked[0]!.ids, asked[0]!.newThread], [1, ["PRR_2"], false]);
	assert.equal(asked[0]!.thread, q.id, "in the PR's thread");
	// A call sooner than the polling interval reads nothing.
	const soon = await runCommand("pr", { session: "s1", reviews: true }, { cwd: h.hero, run: fakeGh({ list: [second] }).run, now: () => h.clock.at + 1000 });
	assert.equal(soon.throttled, true);
});

test("the pilot's own reviews and comments ask nothing, nor a bot's comment or an approval with no words", async () => {
	const h = await reviewHero();
	const gh = fakeGh({
		list: [pr({
			reviews: [review("PRR_9", PILOT, "Self-review: fix the docs.", "COMMENTED"), review("PRR_10", "reviewer", "", "APPROVED")],
			comments: [{ id: "IC_1", author: { login: PILOT }, body: "Pushed abc1234 with the fix.", viewerDidAuthor: true }, { id: "IC_2", author: { login: "github-actions" }, body: "Preview deployed." }],
		})],
	});
	const r = await h.poll(gh.run);
	assert.deepEqual(r.asked, []);
	assert.equal((await h.questions()).length, 0);
	const state = JSON.parse(readFileSync(reviewsFile(findHero(h.hero, { ...process.env, NOSEDIVE_HERO: "" })), "utf8")) as { handled: Record<string, unknown> };
	assert.deepEqual(Object.keys(state.handled).sort(), ["IC_2", "PRR_10"], "the bot's comment and the bare approval are remembered; the pilot's are never asked about");
});

test("a closed PR asks nothing: one gh lists, and one a subagent registered", async () => {
	const h = await reviewHero();
	// A subagent's PR in a repo the hero doesn't wear, registered with katy:agent --pr, now closed.
	const clone = tempDir("katy-clone-");
	spawnSync("git", ["init", "-q", "-b", "main", clone]);
	const theirs = "https://github.com/other/tool/pull/3";
	await runCommand("setup", { session: "s1", confirm: true }, { cwd: h.hero });
	await runCommand("agent", { name: "ada-stone", worktree: clone, pr: theirs }, { cwd: h.hero });
	const gh = fakeGh({
		list: [pr({ state: "CLOSED", reviews: [review("PRR_1", "reviewer", "Please fix.")] })],
		views: { [theirs]: pr({ number: 3, url: theirs, state: "CLOSED", reviews: [review("PRR_3", "reviewer", "Needs work.")] }) },
	});
	const r = await h.poll(gh.run);
	assert.deepEqual([r.asked, r.watched], [[], 0]);
	assert.ok(gh.calls.some((c) => c[1] === "pr" && c[2] === "view" && c[3] === theirs), "the registered PR was read");
	assert.equal((await h.questions()).length, 0);
});

test("a dry run answers what it would ask and remembers nothing", async () => {
	const h = await reviewHero();
	const gh = fakeGh({ list: [pr({ comments: [{ id: "IC_5", author: { login: "reviewer" }, body: "Could this use the cache?" }] })] });
	const r = await h.poll(gh.run, { "dry-run": true });
	const asked = r.asked as Record<string, unknown>[];
	assert.deepEqual([r.dryRun, asked.length, asked[0]!.ids], [true, 1, ["IC_5"]]);
	assert.match(String(asked[0]!.question), /- reviewer \(comment\): Could this use the cache\?/);
	assert.equal((await h.questions()).length, 0);
	assert.equal(((await h.poll(gh.run)).asked as unknown[]).length, 1, "a real poll still asks");
});

test("pointsOf: the first line of each paragraph and bullet, plain, no quotes, headings or code", () => {
	assert.deepEqual(pointsOf("## Summary\n\nFirst para line one.\nline two.\n\n1. **Bold** point\n   - nested [link](http://x)\n\n```ts\nconst x = 1;\n```\n\n<!-- hidden -->\n> quoted\n---\nLast."), ["First para line one.", "Bold point", "nested link", "Last."]);
	assert.deepEqual(pointsOf(""), []);
	assert.equal(pointsOf("x".repeat(500))[0]!.length, 140);
});

test("newFeedback and decideText: a review with only diff comments, and more points than fit", () => {
	const { feedback, quiet } = newFeedback({ reviews: [review("PRR_1", "r", "", "COMMENTED")], comments: [] }, PILOT, new Set(), null);
	assert.deepEqual([feedback[0]!.points, quiet], [["left comments on the diff (open the PR to read them)"], []]);
	const many = [{ id: "a", kind: "comment" as const, author: "r", state: null, points: Array.from({ length: 25 }, (_, i) => `p${i}`) }];
	const text = decideText({ ref: "o/app#7", url: URL, title: "T", head: "" }, many);
	assert.match(text, /head unknown:/);
	assert.match(text, /- …and 5 more: read them on the PR/);
});
