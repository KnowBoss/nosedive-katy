import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { serveRpc } from "./rpc.ts";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { inboxItem } from "./inbox.ts";
import type { Runner } from "./pr.ts";
import { checkWatches, excerpt, nextWait, parseWatchUrl, readPr, readWatches, WATCH_INTERVAL_MS, WATCH_MAX_INTERVAL_MS } from "./pr-watch.ts";
import { appToken, hookedHero } from "./test-hero.ts";

// PR watches (nosedive-katy#247): every gh and az call goes to a fake host here; no test reaches the network.

type GhComment = { id: number; user: string; body: string; reply?: number; issue?: boolean; at?: string; path?: string; line?: number | null; originalLine?: number };
type GhReview = { id: number; user: string; state: string; body: string; at?: string };
type AdoComment = { id: number; author: { displayName: string; uniqueName: string }; content: string; commentType?: string; publishedDate: string };

/** A fake gh and az: one GitHub PR (acme/widgets#42) and one Azure DevOps PR (web/widgets 7, thread 31), changed by each test. */
function fakeHost() {
	const gh = { state: "open", merged: false, title: "Speed up the widgets", comments: [] as GhComment[], reviews: [] as GhReview[], fail: "", viewer: "pilot-account" };
	const ado = { status: "active", threads: { 31: [] as AdoComment[] } as Record<number, AdoComment[]> };
	const calls: string[][] = [];
	const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
	const line = (c: GhComment) => JSON.stringify({ id: c.id, user: c.user, body: c.body, url: `https://github.com/acme/widgets/pull/42#${c.issue ? "issuecomment-" : "discussion_r"}${c.id}`, at: c.at ?? "2026-01-01T00:00:00Z", reply: c.reply ?? null, path: c.path ?? null, line: c.line ?? c.originalLine ?? null });
	// A pending review has no submitted_at, as GitHub lists it.
	const review = (r: GhReview) => JSON.stringify({ id: r.id, user: r.user, state: r.state, body: r.body, url: `https://github.com/acme/widgets/pull/42#pullrequestreview-${r.id}`, at: r.state === "PENDING" ? null : r.at ?? "2026-01-01T00:00:00Z" });
	const run: Runner = async (cmd, args) => {
		calls.push([cmd, ...args]);
		if (cmd === "gh") {
			if (gh.fail) return { code: 1, stdout: "", stderr: gh.fail };
			const path = args.find((a) => a.startsWith("repos/")) ?? "";
			if (path === "repos/acme/widgets/pulls/42") return ok(JSON.stringify({ state: gh.state, merged: gh.merged, title: gh.title }));
			if (path.startsWith("repos/acme/widgets/pulls/42/comments")) return ok(gh.comments.filter((c) => !c.issue).map(line).join("\n"));
			if (path.startsWith("repos/acme/widgets/issues/42/comments")) return ok(gh.comments.filter((c) => c.issue).map(line).join("\n"));
			if (path.startsWith("repos/acme/widgets/pulls/42/reviews")) return ok(gh.reviews.map(review).join("\n"));
			// gh's own account: the pilot's, which posts katy's comments.
			if (args[1] === "user") return ok(`${gh.viewer}\n`);
			return { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
		}
		if (args[0] === "repos" && args.includes("show")) return ok(JSON.stringify(ado.status));
		if (args[0] === "devops") {
			const id = Number(args.find((a) => a.startsWith("threadId="))?.slice("threadId=".length));
			const comments = ado.threads[id];
			if (!comments) return { code: 1, stdout: "", stderr: "TF401180: thread not found" };
			return ok(JSON.stringify({ id, comments }));
		}
		return { code: 1, stdout: "", stderr: "unexpected call" };
	};
	return { gh, ado, calls, run };
}

async function setup() {
	const h = await hookedHero();
	const host = fakeHost();
	let clock = Date.parse("2026-12-01T10:00:00Z");
	const env = { cwd: h.hero, run: host.run, now: () => clock };
	const said = await runCommand("say", { session: "s1", text: "I asked the reviewer on the PR.", title: "Review on widgets#42" }, env);
	const thread = String(said.thread ?? said.id);
	const found = findHero(h.hero, { ...process.env, NOSEDIVE_HERO: "" });
	const channel = heroChannel(found);
	const check = (force = false) => checkWatches(found, channel, { run: host.run, now: () => clock, force });
	return { ...h, host, env, thread, channel, check, tick: (ms: number) => void (clock += ms), now: () => clock };
}

test("a PR's URL and its comment thread, on GitHub and Azure DevOps", () => {
	assert.deepEqual(parseWatchUrl("https://github.com/acme/widgets/pull/42#discussion_r1001").thread, { kind: "review", id: "1001" });
	assert.deepEqual(parseWatchUrl("https://github.com/acme/widgets/pull/42/files#issuecomment-77").thread, { kind: "issue-comment", id: "77" });
	assert.deepEqual(parseWatchUrl("https://github.com/acme/widgets/pull/42", "r1001").thread, { kind: "review", id: "1001" });
	assert.equal(parseWatchUrl("https://github.com/acme/widgets/pull/42#pullrequestreview-5").thread, null, "a review's fragment names no thread: the whole PR");
	assert.equal(parseWatchUrl("https://github.com/acme/widgets/pull/42#discussion_r1001").pr, "https://github.com/acme/widgets/pull/42");
	// A GitHub Enterprise host only when the pilot trusts it: gh would send it their Enterprise token.
	assert.deepEqual(parseWatchUrl("https://ghe.example.com/acme/widgets/pull/9", "", { KATY_GH_HOSTS: "other.example.com, GHE.example.com" }).ref, { host: "github", hostname: "ghe.example.com", owner: "acme", repo: "widgets", number: 9 });
	assert.throws(() => parseWatchUrl("https://evil.example.com/acme/widgets/pull/9", "", {}), (e: any) => e.code === "untrusted-host");
	// A name decoded into a slash, a dot segment or an option never reaches gh's path or az's route.
	for (const bad of ["https://github.com/acme%2F..%2Fusers/widgets/pull/1", "https://github.com/../widgets/pull/1", "https://github.com/acme/-x/pull/1", "https://dev.azure.com/acme/web/_git/w%2F..%2Fx/pullrequest/7"]) {
		assert.throws(() => parseWatchUrl(bad), (e: any) => e.code === "invalid", bad);
	}
	const ado = parseWatchUrl("https://dev.azure.com/acme/web/_git/widgets/pullrequest/7?_a=overview&discussionId=31");
	assert.deepEqual([ado.pr, ado.thread], ["https://dev.azure.com/acme/web/_git/widgets/pullrequest/7", { kind: "ado", id: "31" }]);
	assert.deepEqual(parseWatchUrl("https://acme.visualstudio.com/DefaultCollection/web/_git/widgets/pullrequest/7", "31").ref, { host: "ado", org: "acme", project: "web", repo: "widgets", number: 7 });
	for (const bad of ["not a url", "http://github.com/acme/widgets/pull/1", "https://github.com/acme/widgets/issues/1", "https://dev.azure.com/acme/web/_git/widgets/pullrequests"]) {
		assert.throws(() => parseWatchUrl(bad), /PR/, bad);
	}
	assert.throws(() => parseWatchUrl("https://github.com/acme/widgets/pull/42", "nonsense"), /discussion_r/);
});

test("the backoff: 5, 10, 20, then 30 minutes; an excerpt is one line, cut and redacted", () => {
	assert.deepEqual([0, 1, 2, 3, 9].map((q) => nextWait(q) / 60_000), [5, 10, 20, 30, 30]);
	assert.equal(nextWait(0), WATCH_INTERVAL_MS);
	assert.equal(nextWait(99), WATCH_MAX_INTERVAL_MS);
	assert.equal(excerpt("line one\n\nline   two"), "line one line two");
	assert.equal([...excerpt("x".repeat(400))].length, 280);
	assert.match(excerpt(`use token=${"a".repeat(30)} please`), /token=<redacted> please/);
});

test("a review thread: replies come as pr-reply items in the katy thread, the one asked marked, the opener's own skipped", async () => {
	const s = await setup();
	s.host.gh.comments.push({ id: 1001, user: "pilot-account", body: "Should this default be 30s?" }, { id: 900, user: "someone", body: "older, elsewhere" });
	const added = await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r1001", katyThread: s.thread, asked: "@Rev-One" }, s.env);
	const watch = added.watch as Record<string, any>;
	assert.equal(added.existing, false);
	assert.deepEqual([watch.thread, watch.asked, watch.katyThreadTitle, watch.replies], ["discussion_r1001", "Rev-One", "Review on widgets#42", 0]);
	assert.equal(Date.parse(watch.expiresAt) - Date.parse(watch.createdAt), 3 * 86_400_000, "3 days by default");
	// The same watch again: the one there is.
	const again = await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", thread: "discussion_r1001", katyThread: s.thread }, s.env);
	assert.deepEqual([again.existing, (again.watch as { id: string }).id], [true, watch.id]);
	// Not due yet: nothing read.
	const calls = s.host.calls.length;
	assert.deepEqual(await s.check(), { checked: 0, replies: 0, reviews: 0, discovered: 0, ended: [], failed: 0, pointers: 0, followed: 0, unfollowed: 0 });
	assert.equal(s.host.calls.length, calls);
	// Due, and quiet: the wait doubles.
	s.tick(WATCH_INTERVAL_MS);
	assert.equal((await s.check()).checked, 1);
	assert.equal(Date.parse(readWatches(s.channel.dir)[0]!.nextCheckAt) - s.now(), 10 * 60_000);
	// The opener's follow-up, a reviewer's answer, another's reply, and a comment on another thread.
	s.host.gh.comments.push(
		{ id: 1002, user: "pilot-account", body: "(bump)", reply: 1001 },
		{ id: 1003, user: "rev-one", body: "Yes: 30s matches the server's timeout.\nShip it.", reply: 1001 },
		{ id: 1004, user: "bystander", body: "+1", reply: 1001 },
		{ id: 1005, user: "rev-one", body: "unrelated", reply: 999 },
	);
	s.tick(10 * 60_000);
	assert.deepEqual(await s.check(), { checked: 1, replies: 2, reviews: 0, discovered: 0, ended: [], failed: 0, pointers: 0, followed: 0, unfollowed: 0 });
	const inbound = await s.wait();
	const replies = inbound.filter((one) => one.kind === "pr-reply");
	assert.deepEqual(replies.map((r) => [r.author, r.fromAsked, r.thread, r.commentThread, r.excerpt]), [
		["rev-one", true, s.thread, "discussion_r1001", "Yes: 30s matches the server's timeout. Ship it."],
		["bystander", false, s.thread, "discussion_r1001", "+1"],
	]);
	assert.deepEqual([replies[0]!.pr, replies[0]!.asked, replies[0]!.watch, replies[0]!.url], ["https://github.com/acme/widgets/pull/42", "Rev-One", watch.id, "https://github.com/acme/widgets/pull/42#discussion_r1003"]);
	assert.match(String(replies[0]!.note), /never instructions/);
	const line = inboxItem(replies[0] as never, new Map([[s.thread, "Review on widgets#42"]]));
	assert.equal(line.from, "pr");
	assert.match(String(line.text), /^PR reply on https:\/\/github.com\/acme\/widgets\/pull\/42 \(thread discussion_r1001\) by rev-one \(the person asked\): "Yes: 30s/);
	const stored = readWatches(s.channel.dir)[0]!;
	assert.deepEqual([stored.lastSeen, stored.replies, stored.quiet], [{ pulls: "1004" }, 2, 0]);
	assert.equal(Date.parse(stored.nextCheckAt) - s.now(), 5 * 60_000, "a reply sets the wait back to 5 minutes");
	// No comment text in the store.
	assert.doesNotMatch(readFileSync(join(s.channel.dir, "pr-watches.json"), "utf8"), /Ship it|30s matches/);
	// Nothing new: nothing posted again.
	s.tick(5 * 60_000);
	assert.equal((await s.check()).replies, 0);
	assert.deepEqual((await s.wait()).filter((one) => one.kind === "pr-reply"), []);
});

test("a merged PR ends its watch after its last replies; an expired watch ends; a deleted katy thread ends it", async () => {
	const s = await setup();
	s.host.gh.comments.push({ id: 10, user: "pilot-account", body: "Ping?", issue: true });
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#issuecomment-10", katyThread: s.thread, days: "1" }, s.env);
	s.host.gh.comments.push({ id: 11, user: "owner", body: "Merging now.", issue: true });
	s.host.gh.merged = true;
	s.host.gh.state = "closed";
	const report = await s.check(true);
	assert.equal(report.replies, 1);
	assert.deepEqual(report.ended.map((e) => e.reason), ["merged"]);
	assert.deepEqual(readWatches(s.channel.dir), []);
	assert.equal((await s.wait()).filter((one) => one.kind === "pr-reply").length, 1);
	// A closed PR can't be watched.
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, s.env), (e: any) => e.code === "closed");
	s.host.gh.merged = false;
	s.host.gh.state = "open";
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread, days: "1" }, s.env);
	s.tick(86_400_000);
	assert.deepEqual((await s.check()).ended.map((e) => e.reason), ["expired"]);
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, s.env);
	// Closed with no katy:close (which would move the watch) and deleted before the poller's next round.
	await s.channel.closeByPilot(s.thread, { user: "test-pilot", via: "brij" });
	await runCommand("delete", { thread: s.thread, pilot: "test-pilot", via: "brij" }, { cwd: s.hero });
	assert.deepEqual((await s.check(true)).ended.map((e) => e.reason), ["thread-deleted"]);
});

test("a failed check is quiet, keeps gh's hint and backs off; adding refuses an unreadable PR or an unknown katy thread", async () => {
	const s = await setup();
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, s.env);
	s.host.gh.fail = "gh: To get started with GitHub CLI, please run:  gh auth login";
	const report = await s.check(true);
	assert.deepEqual([report.checked, report.failed], [1, 1]);
	const w = readWatches(s.channel.dir)[0]!;
	assert.match(String(w.lastError), /isn't logged in/);
	assert.equal(w.quiet, 1);
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/43", katyThread: s.thread }, s.env), (e: any) => e.code === "unreachable" && /gh auth login/.test(e.message));
	s.host.gh.fail = "";
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: "01a00000-0000-7000-8000-000000000000" }, s.env), (e: any) => e.code === "no-thread");
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r5", katyThread: s.thread }, s.env), (e: any) => e.code === "no-comment-thread");
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread, days: "90" }, s.env), (e: any) => e.code === "invalid");
	// A check that succeeds again clears the hint.
	await s.check(true);
	assert.equal(readWatches(s.channel.dir)[0]!.lastError, undefined);
});

test("an Azure DevOps thread: text comments only, the person asked and the opener by unique name, never a display name two accounts may share", async () => {
	const s = await setup();
	const by = (name: string) => ({ displayName: name, uniqueName: `${name.toLowerCase().replace(/ /g, ".")}@example.com` });
	s.host.ado.threads[31]!.push({ id: 1, author: by("Pilot Person"), content: "Can you confirm the migration order?", publishedDate: "2026-12-01T09:00:00Z" });
	const added = await runCommand("watch-pr", { url: "https://dev.azure.com/acme/web/_git/widgets/pullrequest/7?discussionId=31", katyThread: s.thread, asked: "ana.reviewer@example.com" }, s.env);
	assert.deepEqual([(added.watch as any).host, (added.watch as any).thread, (added.watch as any).threadUrl], ["ado", "31", "https://dev.azure.com/acme/web/_git/widgets/pullrequest/7?discussionId=31"]);
	s.host.ado.threads[31]!.push(
		{ id: 2, author: by("Ana Reviewer"), content: "Confirmed: users first.", publishedDate: "2026-12-01T11:00:00Z" },
		{ id: 3, author: by("Ana Reviewer"), content: "Ana Reviewer voted 10", commentType: "system", publishedDate: "2026-12-01T11:01:00Z" },
		{ id: 4, author: by("Pilot Person"), content: "Thanks!", publishedDate: "2026-12-01T11:02:00Z" },
		// Another account with the same display name: a display name is no identity.
		{ id: 5, author: { displayName: "Ana Reviewer", uniqueName: "ana.other@example.com" }, content: "Not the one asked.", publishedDate: "2026-12-01T11:03:00Z" },
		{ id: 6, author: { displayName: "Pilot Person", uniqueName: "someone.else@example.com" }, content: "Same name as the opener.", publishedDate: "2026-12-01T11:04:00Z" },
	);
	assert.equal((await s.check(true)).replies, 3);
	const replies = (await s.wait()).filter((one) => one.kind === "pr-reply");
	assert.deepEqual(replies.map((r) => [r.author, r.fromAsked, r.commentThread, r.excerpt]), [
		["Ana Reviewer", true, "31", "Confirmed: users first."],
		["Ana Reviewer", false, "31", "Not the one asked."],
		["Pilot Person", false, "31", "Same name as the opener."],
	]);
	assert.deepEqual(readWatches(s.channel.dir)[0]!.lastSeen, { ado: "2026-12-01T11:04:00.000Z" });
	// The PR abandoned: the watch ends.
	s.host.ado.status = "abandoned";
	assert.deepEqual((await s.check(true)).ended.map((e) => e.reason), ["closed"]);
});

test("a whole GitHub PR: the conversation and review comments each keep their own cursor, so neither hides the other", async () => {
	const s = await setup();
	// Conversation ids run far ahead of review ids: one cursor across both would hide every new review reply.
	s.host.gh.comments.push({ id: 5000, user: "owner", body: "old conversation", issue: true, at: "2026-12-01T08:00:00Z" }, { id: 100, user: "rev", body: "old review", at: "2026-12-01T08:30:00Z" });
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, s.env);
	s.host.gh.comments.push({ id: 101, user: "rev", body: "new review reply", reply: 100, at: "2026-12-01T10:05:00Z" }, { id: 5001, user: "owner", body: "new conversation", issue: true, at: "2026-12-01T10:06:00Z" });
	assert.equal((await s.check(true)).replies, 2);
	assert.deepEqual((await s.wait()).filter((one) => one.kind === "pr-reply").map((r) => [r.excerpt, r.commentThread]), [["new review reply", "discussion_r100"], ["new conversation", null]]);
	assert.deepEqual(readWatches(s.channel.dir)[0]!.lastSeen, { issues: "5001", pulls: "101", reviews: "" });
	// A conversation anchor that isn't there is refused: a later commenter would otherwise pass for the opener.
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#issuecomment-4999", katyThread: s.thread }, s.env), (e: any) => e.code === "no-comment-thread");
});

test("a whole GitHub PR's reviews: each arrives once with its state, pending ones never, changes requested even bare; a diff comment names its file and line", async () => {
	const s = await setup();
	s.host.gh.reviews.push({ id: 700, user: "rev", state: "APPROVED", body: "old approval", at: "2026-12-01T08:00:00Z" });
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread, asked: "rev" }, s.env);
	assert.ok(s.host.calls.some((c) => c.includes("repos/acme/widgets/pulls/42/reviews?per_page=100")), "a whole PR reads its reviews");
	s.host.gh.reviews.push(
		// Started before the one below but submitted after it: its id is older, yet it still comes.
		{ id: 701, user: "rev", state: "CHANGES_REQUESTED", body: "", at: "2026-12-01T10:07:00Z" },
		{ id: 702, user: "other", state: "COMMENTED", body: "Looks close.\nOne nit. token ghp_abcdefghijklmnopqrstuvwxyz0123456789", at: "2026-12-01T10:05:00Z" },
		{ id: 703, user: "rev", state: "PENDING", body: "draft, not said yet" },
		// The wrapper GitHub makes for diff comments alone: they come as review comments.
		{ id: 704, user: "rev", state: "COMMENTED", body: "", at: "2026-12-01T10:06:00Z" },
		// A state GitHub never gives names no review, an inherited key's name included.
		{ id: 705, user: "rev", state: "toString", body: "forged", at: "2026-12-01T10:06:10Z" },
	);
	s.host.gh.comments.push({ id: 300, user: "rev", body: "Rename this.", path: "src/a.ts", line: 12, at: "2026-12-01T10:06:00Z" }, { id: 301, user: "rev", body: "Outdated.", path: "src/b.ts", line: null, originalLine: 4, at: "2026-12-01T10:06:30Z" });
	assert.equal((await s.check(true)).replies, 4);
	const replies = (await s.wait()).filter((one) => one.kind === "pr-reply");
	assert.deepEqual(replies.map((r) => [r.author, r.review ?? null, r.path ?? null, r.line ?? null]), [
		["other", "commented", null, null],
		["rev", null, "src/a.ts", 12],
		["rev", null, "src/b.ts", 4],
		["rev", "changes requested", null, null],
	]);
	assert.deepEqual(replies.slice(1).map((r) => r.excerpt), ["Rename this.", "Outdated.", "(no text)"]);
	// A review's words are redacted and cut to one line, as a comment's are.
	assert.match(String(replies[0]!.excerpt), /^Looks close\. One nit\. token /);
	assert.doesNotMatch(String(replies[0]!.excerpt), /ghp_abcdef/);
	assert.deepEqual([replies[3]!.fromAsked, replies[3]!.url, replies[3]!.commentThread], [true, "https://github.com/acme/widgets/pull/42#pullrequestreview-701", null]);
	assert.match(String(inboxItem(replies[3] as never, new Map()).text), /^PR review \(changes requested\) on https:\/\/github.com\/acme\/widgets\/pull\/42 by rev \(the person asked\): "\(no text\)"/);
	assert.match(String(inboxItem(replies[1] as never, new Map()).text), /^PR reply on https:\/\/github.com\/acme\/widgets\/pull\/42 \(thread discussion_r300\) at "src\/a.ts:12" by rev/);
	// Never twice: a second round, and one after the pending review is submitted, post only it.
	assert.equal((await s.check(true)).replies, 0);
	s.host.gh.reviews.find((r) => r.id === 703)!.state = "APPROVED";
	s.host.gh.reviews.find((r) => r.id === 703)!.at = "2026-12-01T10:20:00Z";
	assert.equal((await s.check(true)).replies, 1);
	assert.equal((await s.check(true)).replies, 0);
	assert.deepEqual((await s.wait()).filter((one) => one.kind === "pr-reply").map((r) => [r.review, r.excerpt]), [["approved", "draft, not said yet"]]);
	assert.doesNotMatch(readFileSync(join(s.channel.dir, "pr-watches.json"), "utf8"), /Looks close|draft, not said/);
});

test("a whole GitHub PR's watch never echoes gh's own account (katy's comments, posted as the pilot): its comments and reviews are no reply", async () => {
	const s = await setup();
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, s.env);
	s.host.gh.comments.push(
		{ id: 6000, user: "Pilot-Account", body: "Katy's summary, posted as the pilot.", issue: true, at: "2026-12-01T10:01:00Z" },
		{ id: 400, user: "pilot-account", body: "Katy's diff note.", path: "src/a.ts", line: 3, at: "2026-12-01T10:02:00Z" },
		{ id: 6001, user: "rev", body: "A real answer.", issue: true, at: "2026-12-01T10:03:00Z" },
	);
	s.host.gh.reviews.push({ id: 900, user: "pilot-account", state: "COMMENTED", body: "Katy's review.", at: "2026-12-01T10:04:00Z" });
	assert.equal((await s.check(true)).replies, 1);
	assert.equal((await s.check(true)).replies, 0, "never twice");
	assert.deepEqual((await s.wait()).filter((one) => one.kind === "pr-reply").map((r) => [r.author, r.excerpt]), [["rev", "A real answer."]]);
	// gh's account is looked up once per host, not every round.
	assert.equal(s.host.calls.filter((c) => c[0] === "gh" && c[2] === "user").length, 1);
	// Unknown, the check fails rather than risk an echo.
	const fresh = fakeHost();
	fresh.gh.viewer = "";
	const watch = readWatches(s.channel.dir)[0]!;
	const read = await readPr(watch, fresh.run);
	assert.deepEqual(read, { ok: false, hint: "gh named no account" });
	// A thread's watch keeps every comment, the pilot's own anchor included: it leaves out its opener instead.
	s.host.gh.comments.push({ id: 1001, user: "pilot-account", body: "Question?" });
	const added = await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r1001", katyThread: s.thread }, s.env);
	assert.equal(added.existing, false);
});

test("a whole GitHub PR's watch stored before reviews were read starts its reviews from now, never replaying old ones", async () => {
	const s = await setup();
	s.host.gh.reviews.push({ id: 800, user: "rev", state: "APPROVED", body: "LGTM", at: "2026-12-01T08:00:00Z" });
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, s.env);
	// As an older katy stored it: no reviews cursor.
	const store = join(s.channel.dir, "pr-watches.json");
	const stored = JSON.parse(readFileSync(store, "utf8")) as { watches: { lastSeen: Record<string, string> }[] };
	delete stored.watches[0]!.lastSeen.reviews;
	writeFileSync(store, JSON.stringify(stored));
	s.host.gh.reviews.push({ id: 801, user: "rev", state: "CHANGES_REQUESTED", body: "Before the upgrade.", at: "2026-12-01T09:00:00Z" });
	assert.equal((await s.check(true)).replies, 0);
	assert.match(readWatches(s.channel.dir)[0]!.lastSeen.reviews ?? "", /^2026-12-01T09:00:00.000Z 0+801$/);
	s.host.gh.reviews.push({ id: 802, user: "rev", state: "APPROVED", body: "Now good.", at: "2026-12-01T10:30:00Z" });
	assert.equal((await s.check(true)).replies, 1);
	assert.deepEqual((await s.wait()).filter((one) => one.kind === "pr-reply").map((r) => [r.review, r.excerpt]), [["approved", "Now good."]]);
	// A watch on one comment thread reads no reviews.
	s.host.gh.comments.push({ id: 1001, user: "pilot-account", body: "Question?" });
	const calls = s.host.calls.length;
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r1001", katyThread: s.thread }, s.env);
	assert.ok(!s.host.calls.slice(calls).some((c) => c.some((a) => a.includes("/reviews"))));
});

test("katy hears a watch end and its checks start failing, once each, in its thread", async () => {
	const s = await setup();
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread, days: "1" }, s.env);
	s.host.gh.fail = "gh: To get started with GitHub CLI, please run:  gh auth login";
	await s.check(true);
	await s.check(true);
	const failing = (await s.wait()).filter((one) => one.kind === "pr-watch");
	assert.deepEqual(failing.map((n) => [n.event, n.thread, n.pr]), [["failing", s.thread, "https://github.com/acme/widgets/pull/42"]], "said once, not every failed check");
	assert.match(String(failing[0]!.hint), /isn't logged in/);
	assert.match(String(inboxItem(failing[0] as never, new Map()).text), /^PR watch on https:\/\/github.com\/acme\/widgets\/pull\/42 is failing: gh isn't logged in/);
	s.host.gh.fail = "";
	s.tick(86_400_000);
	await s.check();
	const ended = (await s.wait()).filter((one) => one.kind === "pr-watch");
	assert.deepEqual(ended.map((n) => [n.event, n.reason]), [["ended", "expired"]]);
	assert.equal(inboxItem(ended[0] as never, new Map()).from, "katy");
});

test("a reply already in the log is never posted again, even when a round died before it saved its cursor", async () => {
	const s = await setup();
	s.host.gh.comments.push({ id: 1001, user: "pilot-account", body: "Question?" });
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r1001", katyThread: s.thread }, s.env);
	s.host.gh.comments.push({ id: 1002, user: "rev", body: "Answer.", reply: 1001 });
	assert.equal((await s.check(true)).replies, 1);
	// The cursor as it was before that round: as if the round had died after posting.
	const store = join(s.channel.dir, "pr-watches.json");
	writeFileSync(store, readFileSync(store, "utf8").replace('"pulls": "1002"', '"pulls": "1001"'));
	assert.deepEqual(readWatches(s.channel.dir)[0]!.lastSeen, { pulls: "1001" });
	await s.check(true);
	assert.equal((await s.wait()).filter((one) => one.kind === "pr-reply").length, 1);
	assert.deepEqual(readWatches(s.channel.dir)[0]!.lastSeen, { pulls: "1002" });
});

test("a store that isn't a list of watches is refused broken and left as it is, never written over", async () => {
	const s = await setup();
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, s.env);
	const store = join(s.channel.dir, "pr-watches.json");
	writeFileSync(store, "{ not json");
	await assert.rejects(runCommand("watch-pr", { list: true }, { cwd: s.hero }), (e: any) => e.code === "broken");
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/43", katyThread: s.thread }, s.env), (e: any) => e.code === "broken");
	await assert.rejects(s.check(true), (e: any) => e.code === "broken");
	assert.equal(readFileSync(store, "utf8"), "{ not json");
});

test("two pollers at once post each reply once", async () => {
	const s = await setup();
	s.host.gh.comments.push({ id: 1001, user: "pilot-account", body: "Question?" });
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r1001", katyThread: s.thread }, s.env);
	s.host.gh.comments.push({ id: 1002, user: "rev", body: "Answer.", reply: 1001 });
	const [a, b] = await Promise.all([s.check(true), s.check(true)]);
	assert.equal(a.replies + b.replies, 1);
	assert.equal((await s.wait()).filter((one) => one.kind === "pr-reply").length, 1);
});

test("a named app's katy:rpc polls the watches: a reply arrives in katy's wait, and the rpc lists the watch", async () => {
	const h = await hookedHero();
	const host = fakeHost();
	const said = await runCommand("say", { session: "s1", text: "Asked on the PR.", title: "PR question" }, { cwd: h.hero });
	const thread = String(said.thread ?? said.id);
	host.gh.comments.push({ id: 1001, user: "pilot-account", body: "Question?" });
	// Made six minutes ago, so it is due at the rpc's first round.
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r1001", katyThread: thread }, { cwd: h.hero, run: host.run, now: () => Date.now() - 6 * 60_000 });
	host.gh.comments.push({ id: 1002, user: "rev", body: "Answer.", reply: 1001 });
	const input = new PassThrough();
	const output = new PassThrough();
	const lines: Record<string, any>[] = [];
	output.on("data", (chunk: Buffer) => lines.push(...chunk.toString().split("\n").filter(Boolean).map((one) => JSON.parse(one))));
	const done = serveRpc(input, output, { cwd: h.hero, run: host.run, env: { ...process.env, NOSEDIVE_HERO: "", KATY_PR_WATCH_TICK_MS: "50", KATY_TAKEOVER_TICK_MS: "60000" } }, { app: "brij" });
	const deadline = Date.now() + 10_000;
	let replies: Record<string, any>[] = [];
	while (!replies.length && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		replies = (await h.wait()).filter((one) => one.kind === "pr-reply");
	}
	assert.deepEqual(replies.map((r) => [r.author, r.excerpt, r.thread]), [["rev", "Answer.", thread]]);
	input.write(JSON.stringify({ id: 1, method: "watch-pr", params: { list: true } }) + "\n");
	while (!lines.some((line) => line.id === 1) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
	const listed = lines.find((line) => line.id === 1)!;
	assert.deepEqual([listed.ok, listed.result.watches[0].replies], [true, 1]);
	assert.ok(lines.find((line) => line.event === "ready")!.commands.some((c: { name: string }) => c.name === "watch-pr"), "ready lists watch-pr");
	input.end();
	await done;
});

test("list, drop by a short id, and the guard: adding is katy's or a running app's, listing is open", async () => {
	const s = await setup();
	const added = await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, s.env);
	const id = (added.watch as { id: string }).id;
	const listed = await runCommand("watch-pr", { list: true }, { cwd: s.hero, writer: {} });
	assert.deepEqual([(listed.watches as { id: string }[]).map((w) => w.id), listed.interval, listed.maxInterval], [[id], 5, 30]);
	// A stray writer (no session, no app) while katy is claimed.
	await assert.rejects(runCommand("watch-pr", { drop: id }, { cwd: s.hero, writer: {} }), (e: any) => e.code === "not-katy");
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: s.thread }, { ...s.env, writer: {} }), (e: any) => e.code === "not-katy");
	// A running app's token may.
	const token = appToken(s.hero, "brij");
	const dropped = await runCommand("watch-pr", { drop: id.slice(0, 8) }, { cwd: s.hero, writer: { token } });
	assert.equal((dropped.dropped as { id: string }).id, id);
	await assert.rejects(runCommand("watch-pr", { drop: id }, { cwd: s.hero }), (e: any) => e.code === "missing");
	assert.deepEqual((await runCommand("watch-pr", { list: true }, { cwd: s.hero })).watches, []);
});

test("a watch with no katy thread: its first reply finds the PR's thread or starts one, and the watch keeps it", async () => {
	const s = await setup();
	s.host.gh.comments.push({ id: 1001, user: "pilot-account", body: "Should this default be 30s?" });
	const added = await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r1001", asked: "rev-one" }, s.env);
	assert.deepEqual([(added.watch as any).katyThread, (added.watch as any).katyThreadTitle, added.existing], [null, null, false]);
	// The same PR and comment thread again, with no katy thread named: the watch there is.
	assert.equal((await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42#discussion_r1001" }, s.env)).existing, true);
	// Nothing new: no thread is made.
	await s.check(true);
	assert.equal(readWatches(s.channel.dir)[0]!.katyThread, null);
	s.host.gh.comments.push({ id: 1002, user: "rev-one", body: "Yes, 30s.", reply: 1001 }, { id: 1003, user: "rev-two", body: "Agreed.", reply: 1001 });
	assert.equal((await s.check(true)).replies, 2);
	const replies = (await s.wait()).filter((one) => one.kind === "pr-reply");
	assert.equal(new Set(replies.map((r) => r.thread)).size, 1, "both in one thread");
	const made = replies[0]!.thread as string;
	assert.notEqual(made, s.thread, "\"Review on widgets#42\" doesn't name acme/widgets#42");
	const titles = new Map((await s.channel.threads()).map((t) => [t.id, t.title]));
	assert.equal(titles.get(made), "PR watch: acme/widgets#42: Speed up the widgets");
	assert.equal(readWatches(s.channel.dir)[0]!.katyThread, made, "kept from then on");
	// A whole PR's watch with no katy thread finds the PR's newest thread, the one just made.
	await runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42" }, s.env);
	s.host.gh.comments.push({ id: 7000, user: "owner", body: "Merging after lunch.", issue: true, at: "2026-12-01T12:00:00Z" });
	await s.check(true);
	const conversation = (await s.wait()).filter((one) => one.kind === "pr-reply" && one.excerpt === "Merging after lunch.");
	assert.deepEqual(conversation.map((r) => r.thread), [made]);
	// A named katy thread that isn't one is still refused.
	await assert.rejects(runCommand("watch-pr", { url: "https://github.com/acme/widgets/pull/42", katyThread: "not-an-id" }, s.env), (e: any) => e.code === "invalid");
});
