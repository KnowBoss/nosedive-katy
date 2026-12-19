import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PR_REVIEW_OPTIONS } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { inboxItem } from "./inbox.ts";
import type { Runner } from "./pr.ts";
import { checkWatches, DISCOVER_EVERY_MS, effortPrUrls, MAX_FOLLOWERS, readWatches, STANDING_TITLE } from "./pr-watch.ts";
import { PLAYBOOK } from "./playbook.ts";
import { hookedHero } from "./test-hero.ts";

// PR watches with a home thread and followers (nosedive-katy#276): one watch per PR, items in its home, a pointer in each
// follower, digests, home promotion, and effort threads that follow their PRs. Every gh and az call goes to a fake host.

const PILOT = "pilot-gh";
type GhComment = { id: number; user: string; body: string; at?: string };
type GhReview = { id: number; user: string; state: string; body: string; at?: string };
type GhPr = { owner: string; repo: string; number: number; title: string; state: "open" | "closed"; merged?: boolean; mine: boolean; comments: GhComment[]; reviews: GhReview[] };

/** A fake gh and az: GitHub PRs by `owner/repo#n`, every conversation comment an issue comment; az answers any PR open. */
function fakeHost() {
	const prs = new Map<string, GhPr>();
	const calls: string[][] = [];
	const ok = (value: unknown) => ({ code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" });
	const add = (p: Partial<GhPr> & Pick<GhPr, "number">) => {
		const pr: GhPr = { owner: "o", repo: "app", title: `PR ${p.number}`, state: "open", mine: true, comments: [], reviews: [], ...p };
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
			if (!m[5]) return ok({ state: pr.state, merged: pr.merged ?? false, title: pr.title, head: "abcdef1234567890abcdef1234567890abcdef12" });
			if (m[5] === "/reviews") return ok(pr.reviews.map((r) => JSON.stringify({ id: r.id, user: r.user, bot: false, state: r.state, body: r.body, url: `${url(pr)}#pullrequestreview-${r.id}`, at: r.at ?? "2026-12-01T10:00:00Z" })).join("\n"));
			if (m[3] === "pulls") return ok("");
			return ok(pr.comments.map((c) => JSON.stringify({ id: c.id, user: c.user, bot: false, body: c.body, url: `${url(pr)}#issuecomment-${c.id}`, at: c.at ?? "2026-12-01T10:00:00Z", reply: null, path: null, line: null })).join("\n"));
		}
		if (args[0] === "account") return ok("pilot.person@example.com\n");
		if (args[0] === "repos" && args[2] === "list") return ok([]);
		if (args[0] === "repos" && args[2] === "show") return ok({ status: "active", title: "Tidy the widgets", head: "0123456789abcdef0123456789abcdef01234567" });
		if (args[0] === "devops") return ok({ value: [] });
		return { code: 1, stdout: "", stderr: "unexpected call" };
	};
	return { prs, add, calls, run };
}

/** A hero wearing o/app, katy connected in hook mode, `--mine on` unless `mine` is false, and a clock the test moves. */
async function setup(o: { mine?: boolean } = {}) {
	const h = await hookedHero();
	const host = fakeHost();
	mkdirSync(join(h.hero, ".nosedive", "repos"), { recursive: true });
	writeFileSync(join(h.hero, ".nosedive", "repos", "01a28700-0000-7000-8000-000000000000.md"), "---\nkind: repo\nid: 01a28700-0000-7000-8000-000000000000\nname: app\nmeta:\n  trunk: main\n  remotes:\n    origin: https://github.com/o/app\n---\n\n# app\n");
	let clock = Date.parse("2026-12-01T10:00:00Z");
	const env = { cwd: h.hero, run: host.run, now: () => clock };
	if (o.mine !== false) await runCommand("watch-pr", { mine: "on" }, env);
	const found = findHero(h.hero, { ...process.env, NOSEDIVE_HERO: "" });
	const channel = heroChannel(found);
	const check = (opts: { force?: boolean } = {}) => checkWatches(found, channel, { run: host.run, now: () => clock, force: opts.force ?? true });
	const thread = async (title: string) => {
		const said = await runCommand("say", { session: "s1", text: `${title}.`, title }, env);
		return String(said.thread ?? said.id);
	};
	const watch = (url: string, katyThread?: string) => runCommand("watch-pr", { url, ...(katyThread ? { katyThread } : {}) }, env);
	// Katy's wait hands each item over once: one wait, then each kind of it.
	const inbound = async () => {
		const items = await h.wait();
		return (kind: string) => items.filter((one) => one.kind === kind);
	};
	// Deleted: closed with no katy:close (which would move its watches first), then deleted before the poller's next round.
	const remove = async (id: string) => {
		await channel.closeByPilot(id, { user: "test-pilot", via: "brij" });
		await runCommand("delete", { thread: id, pilot: "test-pilot", via: "brij" }, { cwd: h.hero });
	};
	return { ...h, host, env, found, channel, check, thread, watch, inbound, remove, tick: (ms: number) => void (clock += ms) };
}

const PR7 = "https://github.com/o/app/pull/7";
const PR9 = "https://github.com/o/app/pull/9";

test("two threads on one PR: one watch, one read a round, the items in the home and one pointer in the other", async () => {
	const s = await setup({ mine: false });
	const pr = s.host.add({ number: 7, mine: false });
	const home = await s.thread("PR conversation");
	const rollup = await s.thread("Iteration 2 PRs");
	const first = await s.watch(PR7, home);
	assert.equal(first.existing, false);
	const second = await s.watch(PR7, rollup);
	assert.deepEqual([second.existing, second.joined, (second.watch as { id: string }).id], [true, "follower", (first.watch as { id: string }).id]);
	assert.deepEqual((second.watch as { followers: unknown }).followers, [{ id: rollup, title: "Iteration 2 PRs" }]);
	// Again from either thread: the same watch, nothing joined.
	assert.equal((await s.watch(PR7, rollup)).joined, undefined);
	const [w] = readWatches(s.channel.dir);
	assert.deepEqual([readWatches(s.channel.dir).length, w!.katyThread, w!.followers], [1, home, [rollup]]);
	pr.comments.push({ id: 100, user: "reviewer", body: "Please add a test.", at: "2026-12-01T10:05:00Z" });
	const reads = () => s.host.calls.filter((c) => c.includes("repos/o/app/pulls/7")).length;
	const before = reads();
	const round = await s.check();
	assert.deepEqual([round.replies, round.pointers], [1, 1]);
	assert.equal(reads() - before, 1, "the host is read once a round");
	const got = await s.inbound();
	assert.deepEqual(got("pr-reply").map((r) => r.thread), [home], "the item only in the home");
	const [pointer] = got("pr-pointer");
	assert.equal(pointer!.thread, rollup);
	assert.deepEqual(pointer!.pointers, [{ watch: w!.id, pr: PR7, ref: "o/app#7", summary: "New reply on o/app#7 from reviewer", home }]);
	assert.deepEqual([pointer!.count, pointer!.digest], [1, false]);
	assert.match(String(pointer!.note), /FYI only/);
	const titles = new Map((await s.channel.threads()).map((t) => [t.id, t.title]));
	const line = inboxItem(pointer as never, titles);
	assert.equal(line.from, "katy");
	assert.match(String(line.text), /^PR pointer: "New reply on o\/app#7 from reviewer": see "PR conversation" \(thread [0-9a-f-]{36}\)\./);
	// Nothing new: no pointer either.
	assert.deepEqual([(await s.check()).pointers, (await s.inbound())("pr-pointer").length], [0, 0]);
	assert.doesNotMatch(readFileSync(join(s.channel.dir, "pr-watches.json"), "utf8"), /Please add a test/, "no comment text in the store");
});

test("with --mine, a review is one Decide, in the home thread; the follower gets a pointer; a busy home moves on, never to a follower", async () => {
	const s = await setup();
	const pr = s.host.add({ number: 7 });
	assert.equal((await s.check()).discovered, 1);
	const home = await s.thread("Ship the widget");
	const rollup = await s.thread("Iteration 2 PRs");
	// The mine watch has no thread yet: the first thread to watch it is its home, the next a follower.
	assert.equal((await s.watch(PR7, home)).joined, "home");
	assert.equal((await s.watch(PR7, rollup)).joined, "follower");
	const [w] = readWatches(s.channel.dir);
	assert.deepEqual([readWatches(s.channel.dir).length, w!.mode, w!.katyThread, w!.followers], [1, "mine", home, [rollup]]);
	pr.reviews.push({ id: 2, user: "reviewer", state: "CHANGES_REQUESTED", body: "Rename foo.", at: "2026-12-01T10:05:00Z" });
	const round = await s.check();
	assert.deepEqual([round.reviews, round.replies, round.pointers], [1, 0, 1]);
	const got = await s.inbound();
	assert.deepEqual(got("pr-review").map((r) => r.thread), [home], "one Decide, in the home");
	const [pointer] = got("pr-pointer");
	assert.deepEqual([pointer!.thread, pointer!.pointers[0].summary, pointer!.pointers[0].home], [rollup, "New review on o/app#7 from reviewer (changes requested)", home]);
	// Katy asks its Decide in the home; unanswered, the next round's goes to a new thread, which becomes the home: never the follower.
	await runCommand("ask", { session: "s1", question: "Reviews on o/app#7: what should I do?", options: PR_REVIEW_OPTIONS.map((o) => o.label), thread: home, kind: "decide" }, s.env);
	pr.reviews.push({ id: 3, user: "other", state: "COMMENTED", body: "One more nit.", at: "2026-12-01T10:10:00Z" });
	await s.check();
	const later = await s.inbound();
	const [next] = later("pr-review");
	assert.ok(next!.thread !== home && next!.thread !== rollup, "a new thread");
	assert.deepEqual(readWatches(s.channel.dir)[0]!.katyThread, next!.thread);
	assert.equal(later("pr-pointer")[0]!.pointers[0].home, next!.thread);
	// --mine off: a mine watch a thread asked for stays, as the reply watch it would be.
	const off = await runCommand("watch-pr", { mine: "off" }, s.env);
	assert.deepEqual([off.dropped, off.kept], [0, 1]);
	assert.deepEqual(readWatches(s.channel.dir).map((one) => [one.mode, one.followers]), [["reply", [rollup]]]);
});

test("a whole PR's watch katy asked for becomes its mine watch when --mine finds the PR: still one watch, its threads kept", async () => {
	const s = await setup();
	s.host.add({ number: 7, mine: false });
	const home = await s.thread("PR conversation");
	await s.watch(PR7, home);
	const pr = s.host.prs.get("o/app#7")!;
	pr.mine = true;
	assert.equal((await s.check()).discovered, 1, "taken over, not added");
	assert.deepEqual(readWatches(s.channel.dir).map((w) => [w.mode, w.katyThread]), [["mine", home]]);
	pr.reviews.push({ id: 5, user: "reviewer", state: "COMMENTED", body: "Looks close.", at: "2026-12-01T10:05:00Z" });
	await s.check();
	const got = await s.inbound();
	assert.deepEqual([got("pr-review").map((r) => r.thread), got("pr-reply").length], [[home], 0]);
});

test("several updates in one round: one digest pointer per follower, each PR linked to its home", async () => {
	const s = await setup({ mine: false });
	const seven = s.host.add({ number: 7, mine: false });
	const nine = s.host.add({ number: 9, mine: false });
	const home7 = await s.thread("Seven");
	const home9 = await s.thread("Nine");
	const rollup = await s.thread("Iteration 2 PRs");
	await s.watch(PR7, home7);
	await s.watch(PR7, rollup);
	await s.watch(PR9, home9);
	await s.watch(PR9, rollup);
	seven.comments.push({ id: 1, user: "ana", body: "CI is green.", at: "2026-12-01T10:05:00Z" }, { id: 2, user: "bo", body: "Merging soon.", at: "2026-12-01T10:06:00Z" });
	nine.reviews.push({ id: 3, user: "cy", state: "APPROVED", body: "", at: "2026-12-01T10:07:00Z" });
	const round = await s.check();
	assert.deepEqual([round.replies, round.pointers], [3, 1]);
	const pointers = (await s.inbound())("pr-pointer");
	assert.equal(pointers.length, 1, "one item for the follower");
	const [digest] = pointers;
	assert.deepEqual([digest!.thread, digest!.count, digest!.digest], [rollup, 2, true]);
	assert.deepEqual(digest!.pointers.map((p: { ref: string; summary: string; home: string }) => [p.ref, p.summary, p.home]), [
		["o/app#7", "2 new replies on o/app#7 from ana, bo", home7],
		["o/app#9", "New review on o/app#9 from cy", home9],
	]);
	const titles = new Map((await s.channel.threads()).map((t) => [t.id, t.title]));
	assert.match(String(inboxItem(digest as never, titles).text), /^2 PRs moved: "2 new replies on o\/app#7 from ana, bo": see "Seven" .*; "New review on o\/app#9 from cy": see "Nine" /);
});

test("home promotion: dropping or deleting the home passes it to the oldest follower; a follower just leaves; no thread left ends a reply watch", async () => {
	const s = await setup({ mine: false });
	const pr = s.host.add({ number: 7, mine: false });
	const [a, b, c, d] = [await s.thread("A"), await s.thread("B"), await s.thread("C"), await s.thread("D")];
	const added = await s.watch(PR7, a);
	const id = (added.watch as { id: string }).id;
	await s.watch(PR7, b);
	await s.watch(PR7, c);
	const dropped = await runCommand("watch-pr", { drop: id.slice(0, 8), katyThread: a }, s.env);
	assert.deepEqual([(dropped.watch as { katyThread: string }).katyThread, dropped.katyThread], [b, a]);
	assert.deepEqual([readWatches(s.channel.dir)[0]!.katyThread, readWatches(s.channel.dir)[0]!.followers], [b, [c]]);
	pr.comments.push({ id: 1, user: "reviewer", body: "Done?", at: "2026-12-01T10:05:00Z" });
	await s.check();
	const got = await s.inbound();
	assert.deepEqual(got("pr-reply").map((r) => r.thread), [b]);
	assert.deepEqual(got("pr-pointer").map((p) => p.thread), [c], "A hears nothing now");
	// A follower just leaves; a thread the watch doesn't reach is missing.
	await runCommand("watch-pr", { drop: id, katyThread: c }, s.env);
	assert.deepEqual([readWatches(s.channel.dir)[0]!.katyThread, readWatches(s.channel.dir)[0]!.followers], [b, []]);
	await assert.rejects(runCommand("watch-pr", { drop: id, katyThread: c }, s.env), (e: any) => e.code === "missing");
	// The home deleted: the oldest follower takes it.
	await s.watch(PR7, d);
	await s.remove(b);
	await s.check();
	assert.deepEqual([readWatches(s.channel.dir)[0]!.katyThread, readWatches(s.channel.dir)[0]!.followers], [d, []]);
	// Its last thread deleted: a reply watch ends.
	await s.remove(d);
	const round = await s.check();
	assert.deepEqual(round.ended.map((e) => e.reason), ["thread-deleted"]);
	assert.deepEqual(readWatches(s.channel.dir), []);
	// Dropping a reply watch's only thread drops the watch.
	const again = await s.watch(PR7, a);
	const gone = await runCommand("watch-pr", { drop: (again.watch as { id: string }).id, katyThread: a }, s.env);
	assert.deepEqual([gone.watch, readWatches(s.channel.dir).length], [null, 0]);
	// At most MAX_FOLLOWERS follow one watch.
	assert.ok(MAX_FOLLOWERS >= 2);
});

const EFFORT_ID = "01a28800-0000-7000-8000-0000000000ef";
/**
 * An effort root on the hero's trunk: its current iteration, 2, with its hero PR and `prs` as its `work-prs`; iteration 1,
 * merged, with `old` as its own (katy#340). Its scope keeps a work branch only.
 */
function effortRoot(hero: string, prs: string[], old: string[] = []) {
	const path = join(hero, "efforts", "alpha", `${EFFORT_ID}.md`);
	mkdirSync(join(hero, "efforts", "alpha"), { recursive: true });
	const list = (urls: string[]) => (urls.length ? `      work-prs:\n${urls.map((p) => `        - ${p}\n`).join("")}` : "");
	writeFileSync(path, `---\nkind: katy:effort\nid: ${EFFORT_ID}\nname: alpha\ngist: "Alpha"\nmeta:\n  lead: test-pilot\n  hero-branch: nosedive/effort/alpha\n  current-iteration: 2\n  iterations:\n    - n: 2\n      hero-pr: https://github.com/o/hero/pull/1\n${list(prs)}    - n: 1\n      hero-pr: null\n      state: merged\n      closed: 2026-12-01\n${list(old)}scopes:\n  - 01a28700-0000-7000-8000-000000000000:\n      work-branch: work/alpha\n---\n\n# alpha\n`);
	const git = (...args: string[]) => spawnSync("git", ["-C", hero, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	if (!readFileSync(join(hero, ".nosedive", "config.yaml"), "utf8").includes(EFFORT_ID)) appendFileSync(join(hero, ".nosedive", "config.yaml"), `  - efforts/alpha/${EFFORT_ID}.md\n`);
	git("add", "-A");
	git("commit", "-qm", "effort");
}

test("effortPrUrls: the current iteration's hero PR and work-prs, GitHub and Azure DevOps, canonical, an untrusted host left out; an earlier iteration's and scopes' prs: not followed", async () => {
	const s = await setup({ mine: false });
	effortRoot(s.hero, [PR7, `${PR7}/files`, "https://dev.azure.com/acme/web/_git/widgets/pullrequest/7", "https://evil.example.com/x/y/pull/3"], [PR9]);
	const prs = effortPrUrls(s.found, { ...process.env, KATY_GH_HOSTS: "" });
	assert.deepEqual(await prs("alpha"), ["https://github.com/o/hero/pull/1", PR7, "https://dev.azure.com/acme/web/_git/widgets/pullrequest/7"]);
	assert.equal(await prs("no-such-effort"), null);
	// A root that keeps its PRs in a scope's prs: alone (katy's old form): only its hero PR is followed.
	const path = join(s.hero, "efforts", "alpha", `${EFFORT_ID}.md`);
	writeFileSync(path, readFileSync(path, "utf8").replace(/      work-prs:\n(?: {8}- .*\n)+/g, "").replace("      work-branch: work/alpha\n", `      prs:\n        - ${PR7}\n`));
	spawnSync("git", ["-C", s.hero, "-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "-qam", "old form"], { encoding: "utf8" });
	assert.deepEqual(await prs("alpha"), ["https://github.com/o/hero/pull/1"]);
	// The root only on the effort's own branch, not on HEAD (and no origin to read it from): the hero PR and the work PRs
	// both come from the one read katy:efforts made of it, never from a second read that could miss it or see another.
	const git = (...args: string[]) => spawnSync("git", ["-C", s.hero, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	git("switch", "-q", "-c", "nosedive/effort/alpha");
	effortRoot(s.hero, [PR9]);
	git("switch", "-q", "-");
	git("rm", "-q", path);
	git("commit", "-qm", "the root off HEAD");
	assert.deepEqual(await prs("alpha"), ["https://github.com/o/hero/pull/1", PR9]);
});

test("an effort thread follows its PRs: new ones join without being asked, dropped ones leave, closed ones end, every 5 minutes at most", async () => {
	const s = await setup({ mine: false });
	s.host.add({ owner: "o", repo: "hero", number: 1, mine: false });
	s.host.add({ number: 7, mine: false });
	const nine = s.host.add({ number: 9, mine: false, title: "Nine" });
	effortRoot(s.hero, [PR7, "https://dev.azure.com/acme/web/_git/widgets/pullrequest/7"]);
	const rollup = await s.thread("Iteration 2 PRs");
	await assert.rejects(runCommand("watch-pr", { followEffort: "nope", katyThread: rollup }, s.env), (e: any) => e.code === "missing");
	const followed = await runCommand("watch-pr", { followEffort: "alpha", katyThread: rollup }, s.env);
	assert.deepEqual([followed.effort, followed.existing], ["alpha", false]);
	assert.equal((await runCommand("watch-pr", { followEffort: "alpha", katyThread: rollup }, s.env)).existing, true);
	const first = await s.check({ force: false });
	assert.equal(first.followed, 3);
	const watches = readWatches(s.channel.dir);
	assert.deepEqual(watches.map((w) => [w.pr, w.mode, w.katyThread, w.followers, w.expiresAt]).sort(), [
		["https://dev.azure.com/acme/web/_git/widgets/pullrequest/7", "reply", null, [rollup], null],
		["https://github.com/o/app/pull/7", "reply", null, [rollup], null],
		["https://github.com/o/hero/pull/1", "reply", null, [rollup], null],
	]);
	const listed = await runCommand("watch-pr", { list: true }, { cwd: s.hero });
	assert.deepEqual((listed.efforts as { effort: string; katyThread: string; prs: string[] }[]).map((e) => [e.effort, e.katyThread, e.prs.length]), [["alpha", rollup, 3]]);
	// A PR linked later joins at the next look, 5 minutes on: never sooner.
	effortRoot(s.hero, [PR7, "https://dev.azure.com/acme/web/_git/widgets/pullrequest/7", PR9]);
	assert.equal((await s.check({ force: false })).followed, 0, "not yet");
	s.tick(DISCOVER_EVERY_MS);
	assert.equal((await s.check({ force: false })).followed, 1);
	// Its first reply finds or starts the PR's own thread as home; the effort thread gets the pointer.
	nine.comments.push({ id: 50, user: "reviewer", body: "Nice.", at: "2026-12-01T10:20:00Z" });
	await s.check();
	const got = await s.inbound();
	const [reply] = got("pr-reply");
	assert.notEqual(reply!.thread, rollup);
	const titles = new Map((await s.channel.threads()).map((t) => [t.id, t.title]));
	assert.equal(titles.get(reply!.thread), "PR watch: o/app#9: Nine");
	const [pointer] = got("pr-pointer");
	assert.deepEqual([pointer!.thread, pointer!.pointers[0].home], [rollup, reply!.thread]);
	// Dropped from the root: it leaves, and a watch only the effort kept goes.
	effortRoot(s.hero, ["https://dev.azure.com/acme/web/_git/widgets/pullrequest/7", PR9]);
	s.tick(DISCOVER_EVERY_MS);
	assert.equal((await s.check({ force: false })).unfollowed, 1);
	assert.ok(!readWatches(s.channel.dir).some((w) => w.pr === PR7));
	// Merged: its watch ends, and the effort thread hears it.
	nine.state = "closed";
	nine.merged = true;
	const merged = await s.check();
	assert.deepEqual(merged.ended.map((e) => [e.pr, e.reason]), [[PR9, "merged"]]);
	assert.deepEqual((await s.inbound())("pr-pointer").flatMap((p) => p.pointers.map((one: { summary: string }) => one.summary)), ["o/app#9 merged"]);
	// Still listed, it doesn't join again; unfollowing leaves the rest.
	s.tick(DISCOVER_EVERY_MS);
	assert.equal((await s.check({ force: false })).followed, 0);
	const un = await runCommand("watch-pr", { unfollowEffort: "alpha", katyThread: rollup }, s.env);
	assert.equal(un.left, 2);
	assert.deepEqual(readWatches(s.channel.dir), []);
});

test("an effort thread deleted stops following; a mine watch an effort follows keeps its Decide in its own home", async () => {
	const s = await setup();
	const pr = s.host.add({ number: 7 });
	effortRoot(s.hero, [PR7]);
	s.host.add({ owner: "o", repo: "hero", number: 1, mine: false });
	const rollup = await s.thread("Iteration 2 PRs");
	await runCommand("watch-pr", { followEffort: "alpha", katyThread: rollup }, s.env);
	await s.check();
	const mine = readWatches(s.channel.dir).find((w) => w.pr === PR7)!;
	assert.deepEqual([mine.mode, mine.katyThread, mine.followers], ["mine", null, [rollup]], "the effort thread follows the mine watch, never its home");
	pr.reviews.push({ id: 9, user: "reviewer", state: "COMMENTED", body: "Split it.", at: "2026-12-01T10:05:00Z" });
	await s.check();
	const got = await s.inbound();
	const [review] = got("pr-review");
	assert.notEqual(review!.thread, rollup, "the Decide never lands in the roll-up");
	assert.equal(got("pr-pointer")[0]!.thread, rollup);
	await s.remove(rollup);
	s.tick(DISCOVER_EVERY_MS);
	await s.check({ force: false });
	assert.deepEqual((await runCommand("watch-pr", { list: true }, { cwd: s.hero })).efforts, []);
	assert.ok(readWatches(s.channel.dir).every((w) => !w.followers.length));
});

test("a PR's last reply and its merge in one round are one pointer line, never two PRs in a digest", async () => {
	const s = await setup({ mine: false });
	const pr = s.host.add({ number: 7, mine: false });
	const home = await s.thread("Home");
	const rollup = await s.thread("Roll-up");
	await s.watch(PR7, home);
	await s.watch(PR7, rollup);
	pr.comments.push({ id: 1, user: "reviewer", body: "Merging.", at: "2026-12-01T10:05:00Z" });
	pr.state = "closed";
	pr.merged = true;
	await s.check();
	const [pointer] = (await s.inbound())("pr-pointer");
	assert.deepEqual([pointer!.count, pointer!.digest, pointer!.pointers.map((p: { summary: string }) => p.summary)], [1, false, ["New reply on o/app#7 from reviewer; o/app#7 merged"]]);
});

test("effort follows: a PR still listed whose watch ended joins again; unfollowing never takes a thread off a watch it asked for itself", async () => {
	const s = await setup({ mine: false });
	s.host.add({ owner: "o", repo: "hero", number: 1, mine: false, state: "closed" });
	s.host.add({ number: 7, mine: false });
	s.host.add({ number: 9, mine: false });
	effortRoot(s.hero, [PR7, PR9]);
	const asker = await s.thread("Asked on 7");
	const rollup = await s.thread("Iteration 2 PRs");
	// The roll-up asked for PR 9 itself, for 30 days; the asker asked for PR 7 for 3.
	await runCommand("watch-pr", { url: PR9, katyThread: rollup, days: 30 }, s.env);
	await s.watch(PR7, asker);
	await runCommand("watch-pr", { followEffort: "alpha", katyThread: rollup }, s.env);
	assert.equal((await s.check()).followed, 1, "PR 7 joined; PR 9 reached already; the closed hero PR passed over");
	const listed = (await runCommand("watch-pr", { list: true }, { cwd: s.hero })).efforts as { prs: string[]; closed: string[] }[];
	assert.deepEqual([listed[0]!.prs, listed[0]!.closed], [[PR7], ["https://github.com/o/hero/pull/1"]]);
	// The asker's 3 days end: the watch goes, and the next look joins the roll-up to a new one, as the effort still lists PR 7.
	s.tick(4 * 86_400_000);
	const later = await s.check();
	assert.ok(later.ended.some((e) => e.pr === PR7 && e.reason === "expired"));
	s.tick(DISCOVER_EVERY_MS);
	assert.equal((await s.check({ force: false })).followed, 1);
	assert.deepEqual(readWatches(s.channel.dir).filter((w) => w.pr === PR7).map((w) => [w.katyThread, w.followers, w.expiresAt]), [[null, [rollup], null]]);
	// Unfollowing leaves PR 7, whose watch only the effort kept, and keeps the roll-up's own watch on PR 9.
	await runCommand("watch-pr", { unfollowEffort: "alpha", katyThread: rollup }, s.env);
	assert.deepEqual(readWatches(s.channel.dir).map((w) => [w.pr, w.katyThread]), [[PR9, rollup]]);
});

test("a thread asking for an effort's watch gives it an end; the effort letting go keeps it for that thread, never for the home it found itself", async () => {
	const s = await setup({ mine: false });
	s.host.add({ owner: "o", repo: "hero", number: 1, mine: false, state: "closed" });
	const seven = s.host.add({ number: 7, mine: false });
	const nine = s.host.add({ number: 9, mine: false });
	effortRoot(s.hero, [PR7, PR9]);
	const rollup = await s.thread("Iteration 2 PRs");
	await runCommand("watch-pr", { followEffort: "alpha", katyThread: rollup }, s.env);
	await s.check();
	// PR 7's first reply finds it a home of its own; a thread asks for PR 9 and becomes its home, with an end.
	seven.comments.push({ id: 1, user: "reviewer", body: "Hi.", at: "2026-12-01T10:05:00Z" });
	await s.check();
	const asker = await s.thread("Asked on 9");
	assert.equal((await s.watch(PR9, asker)).joined, "home");
	assert.notEqual(readWatches(s.channel.dir).find((w) => w.pr === PR9)!.expiresAt, null);
	void nine;
	effortRoot(s.hero, []);
	s.tick(DISCOVER_EVERY_MS);
	assert.equal((await s.check({ force: false })).unfollowed, 2);
	assert.deepEqual(readWatches(s.channel.dir).map((w) => [w.pr, w.katyThread, w.followers]), [[PR9, asker, []]]);
});

test("a store from before followers, with two watches on one PR, is read as one: one home, the other thread a follower, the furthest cursor", async () => {
	const s = await setup({ mine: false });
	s.host.add({ number: 7, mine: false });
	const a = await s.thread("A");
	const b = await s.thread("B");
	await s.watch(PR7, a);
	const store = join(s.channel.dir, "pr-watches.json");
	const raw = JSON.parse(readFileSync(store, "utf8")) as { watches: Record<string, unknown>[] };
	const [first] = raw.watches;
	delete first!.followers;
	raw.watches.push({ ...first!, id: "01a28800-0000-7000-8000-00000000beef", katyThread: b, lastSeen: { issues: "500", pulls: "0", reviews: "" } });
	writeFileSync(store, JSON.stringify(raw));
	const watches = readWatches(s.channel.dir);
	assert.deepEqual(watches.map((w) => [w.id, w.katyThread, w.followers, w.lastSeen.issues]), [[first!.id, a, [b], "500"]]);
});

// A closed home never keeps a watch (nosedive-katy#300).

/** katy's own notes in a thread, oldest first. */
async function notesIn(channel: { events: () => Promise<readonly unknown[]> }, thread: string): Promise<string[]> {
	return (await channel.events()).flatMap((e) => {
		const m = e as { kind?: string; from?: string; thread?: string; id?: string; text?: string };
		return m.kind === "message" && m.from === "katy" && (m.thread ?? m.id) === thread ? [String(m.text)] : [];
	});
}

test("closing a watch's home makes its oldest open follower the home, with a note there; the closed thread follows on; closing a follower moves nothing", async () => {
	const s = await setup({ mine: false });
	const pr = s.host.add({ number: 7, mine: false });
	const [home, old, rollup] = [await s.thread("Ship the widget"), await s.thread("Old roll-up"), await s.thread("Iteration 2 PRs")];
	const id = ((await s.watch(PR7, home)).watch as { id: string }).id;
	await s.watch(PR7, old);
	await s.watch(PR7, rollup);
	// A follower closing moves nothing: it just hears no pointers while closed.
	const quiet = await runCommand("close", { thread: old, pilot: "test-pilot", via: "brij" }, s.env);
	assert.deepEqual(quiet.moved, []);
	assert.deepEqual([readWatches(s.channel.dir)[0]!.katyThread, readWatches(s.channel.dir)[0]!.followers], [home, [old, rollup]]);
	// Where it would go, for a Sweep's proposal: the oldest open follower, never a closed one.
	const listed = await runCommand("watch-pr", { list: true }, s.env) as { watches: { onClose: unknown }[]; standing: unknown };
	assert.deepEqual([listed.watches[0]!.onClose, listed.standing], [{ to: rollup, title: "Iteration 2 PRs", via: "follower" }, null]);
	const closed = await runCommand("close", { thread: home, pilot: "test-pilot", via: "brij" }, s.env);
	assert.deepEqual(closed.moved, [{ watch: id, pr: PR7, ref: "o/app#7", from: home, to: rollup, via: "follower" }]);
	assert.deepEqual([readWatches(s.channel.dir)[0]!.katyThread, readWatches(s.channel.dir)[0]!.followers], [rollup, [old, home]]);
	const note = (await notesIn(s.channel, rollup)).at(-1);
	// The old home by its id, never its title (a title may be a PR's words); no drop hint in a follower.
	assert.equal(String(note), `The home thread of this PR watch closed, so its replies and reviews come here now:\n- o/app#7 (https://github.com/o/app/pull/7), watch ${id.slice(0, 8)}, from thread ${home}`);
	// The next reply goes to the new home; the closed threads hear nothing.
	pr.comments.push({ id: 1, user: "reviewer", body: "Done?", at: "2026-12-01T10:05:00Z" });
	await s.check();
	const got = await s.inbound();
	assert.deepEqual([got("pr-reply").map((r) => r.thread), got("pr-pointer").length], [[rollup], 0]);
	// Reopened, the old home is a follower again and hears the next reply as a pointer.
	await runCommand("reopen", { thread: home, pilot: "test-pilot", via: "brij" }, s.env);
	pr.comments.push({ id: 2, user: "reviewer", body: "Ping.", at: "2026-12-01T10:06:00Z" });
	await s.check();
	assert.deepEqual((await s.inbound())("pr-pointer").map((p) => p.thread), [home]);
});

test("with no open follower, a closed home's watch moves to the standing PR watches thread: made once, reused, reopened when closed, made anew only once deleted", async () => {
	const s = await setup({ mine: false });
	const seven = s.host.add({ number: 7, mine: false });
	s.host.add({ number: 9, mine: false });
	const [a, b] = [await s.thread("Seven"), await s.thread("Nine")];
	const w7 = ((await s.watch(PR7, a)).watch as { id: string }).id;
	const w9 = ((await s.watch(PR9, b)).watch as { id: string }).id;
	const before = await runCommand("watch-pr", { list: true }, s.env) as { watches: { onClose: unknown }[] };
	assert.deepEqual(before.watches[0]!.onClose, { to: null, title: STANDING_TITLE, via: "standing" }, "none yet: made when first needed");
	// katy's own close (a Sweep's apply closes this way too).
	const closed = await runCommand("close", { session: "s1", thread: a, finding: "Shipped." }, s.env);
	const moved = closed.moved as { to: string }[];
	const standing = moved[0]!.to;
	assert.deepEqual(closed.moved, [{ watch: w7, pr: PR7, ref: "o/app#7", from: a, to: standing, via: "standing" }]);
	const made = (await s.channel.threads()).find((t) => t.id === standing)!;
	assert.deepEqual([made.title, made.state], ["PR watches", "open"]);
	const notes = await notesIn(s.channel, standing);
	assert.equal(notes.length, 2);
	assert.match(notes[0]!, /^I keep this thread open for PR watches.*To stop one, drop it: katy:watch-pr --drop <watch>, or Drop on \/katy\.$/);
	assert.equal(notes[1]!, `The home thread of this PR watch closed, so its replies and reviews come here now:\n- o/app#7 (${PR7}), watch ${w7.slice(0, 8)}, from thread ${a}\nTo stop one, drop it: katy:watch-pr --drop <watch>, or Drop on /katy.`);
	assert.doesNotMatch(notes[1]!, /Seven/, "the old home by id, not by its title");
	assert.deepEqual(readWatches(s.channel.dir).map((w) => [w.katyThread, w.followers]), [[standing, [a]], [b, []]]);
	const listed = await runCommand("watch-pr", { list: true }, s.env) as { watches: { onClose: unknown }[]; standing: unknown };
	assert.deepEqual([listed.standing, listed.watches[1]!.onClose], [standing, { to: standing, title: STANDING_TITLE, via: "standing" }]);
	// The next reply comes to the standing thread.
	seven.comments.push({ id: 1, user: "reviewer", body: "Merging after lunch.", at: "2026-12-01T10:05:00Z" });
	await s.check();
	assert.deepEqual((await s.inbound())("pr-reply").map((r) => r.thread), [standing]);
	// A second close reuses it.
	const second = await runCommand("close", { thread: b, pilot: "test-pilot", via: "brij" }, s.env);
	assert.deepEqual(second.moved, [{ watch: w9, pr: PR9, ref: "o/app#9", from: b, to: standing, via: "standing" }]);
	assert.equal((await notesIn(s.channel, standing)).length, 3);
	// The pilot closes the standing thread: katy reopens it (one thread keeps the history), and says how to stop a watch.
	const again = await runCommand("close", { thread: standing, pilot: "test-pilot", via: "brij" }, s.env);
	assert.deepEqual((again.moved as { watch: string; to: string; via: string }[]).map((m) => [m.watch, m.to, m.via]), [[w7, standing, "standing"], [w9, standing, "standing"]]);
	assert.equal((await s.channel.threads()).find((t) => t.id === standing)!.state, "open");
	const reopened = (await notesIn(s.channel, standing)).at(-1)!;
	assert.match(reopened, /^This thread was closed, so I reopened it: it is where these 2 PR watches report while no other open thread follows them\.\n- o\/app#7 .*\n- o\/app#9 .*\nTo stop one, drop it/);
	assert.deepEqual(readWatches(s.channel.dir).map((w) => [w.katyThread, w.followers]), [[standing, [a]], [standing, [b]]], "a watch stays on it, never its own follower");
	// Closed by another path (no katy:close), it is reopened at the next round, and only a deleted one is made anew.
	await s.channel.closeByPilot(standing, { user: "test-pilot", via: "brij" });
	await s.check();
	assert.equal((await s.channel.threads()).find((t) => t.id === standing)!.state, "open");
	await s.channel.closeByPilot(standing, { user: "test-pilot", via: "brij" });
	await runCommand("delete", { thread: standing, pilot: "test-pilot", via: "brij" }, { cwd: s.hero });
	const third = await runCommand("close", { thread: (await s.thread("Ten")), pilot: "test-pilot", via: "brij" }, s.env);
	assert.deepEqual(third.moved, [], "nothing homed there");
	const listedAfter = await runCommand("watch-pr", { list: true }, s.env) as { standing: unknown };
	assert.equal(listedAfter.standing, null, "a deleted standing thread is none: the next move makes a new one");
});

test("a home closed with no katy:close (an older app, a wind-down) moves at the poller's next round, before any item goes there", async () => {
	const s = await setup({ mine: false });
	const pr = s.host.add({ number: 7, mine: false });
	const home = await s.thread("Ship the widget");
	await s.watch(PR7, home);
	await s.channel.closeByPilot(home, { user: "test-pilot", via: "brij" });
	assert.equal(readWatches(s.channel.dir)[0]!.katyThread, home, "nothing moved it yet");
	pr.comments.push({ id: 1, user: "reviewer", body: "Done?", at: "2026-12-01T10:05:00Z" });
	await s.check();
	const [w] = readWatches(s.channel.dir);
	const standing = (await s.channel.threads()).find((t) => t.id === w!.katyThread)!;
	assert.deepEqual([standing.title, standing.state, w!.followers], ["PR watches", "open", [home]]);
	assert.deepEqual((await s.inbound())("pr-reply").map((r) => r.thread), [standing.id], "the reply in the standing thread, never the closed home");
	assert.equal((await s.channel.threads()).find((t) => t.id === home)!.state, "resolved", "the closed home stays closed");
});

test("a move that can't be made is said: katy:close answers moveError and the close stands; the poller posts nothing that round", async () => {
	const s = await setup({ mine: false });
	const pr = s.host.add({ number: 7, mine: false });
	const home = await s.thread("Ship the widget");
	await s.watch(PR7, home);
	// The store's lock held by another process: the move can't be made now.
	mkdirSync(join(s.channel.dir, "pr-watches.lock"));
	const closed = await runCommand("close", { thread: home, pilot: "test-pilot", via: "brij" }, s.env);
	assert.deepEqual([closed.action, closed.moved], ["closed", []]);
	assert.match(String(closed.moveError), /being changed by another process/);
	pr.comments.push({ id: 1, user: "reviewer", body: "Done?", at: "2026-12-01T10:05:00Z" });
	assert.equal((await s.check()).replies, 0, "nothing posted while the watch can't move off its closed home");
	assert.deepEqual((await s.inbound())("pr-reply"), []);
	// The lock freed, the next round moves it, then posts the reply in its new home.
	rmdirSync(join(s.channel.dir, "pr-watches.lock"));
	await s.check();
	const to = readWatches(s.channel.dir)[0]!.katyThread;
	assert.notEqual(to, home);
	assert.deepEqual((await s.inbound())("pr-reply").map((r) => r.thread), [to]);
});

test("katy's playbook: a close says where its watches went, and a Sweep's Close row names the watch it moves", () => {
	assert.match(PLAYBOOK, /A watch never stays homed on a closed thread/);
	assert.match(PLAYBOOK, /`katy:close` answers `moved`/);
	assert.match(PLAYBOOK, /a Close row whose thread is a PR watch's home\n {2}\(`katyThread`\) ends with where the close moves it \(`onClose`\), as `\(moves the watch on <ref> to <title>\)`/);
});
