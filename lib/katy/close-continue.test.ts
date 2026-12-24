import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CLOSE_COMMAND, closeCommand, closeContinue, closeDueIn, CONTINUE_AGAIN_MS, CONTINUES_ENV, withClose } from "./close-continue.ts";
import { runCommand } from "./commands.ts";
import { createEffort, switchEffort } from "./efforts.ts";
import { findHero, heroChannel } from "./hero.ts";
import type { Runner } from "./pr.ts";
import { checkWatches, readWatches } from "./pr-watch.ts";
import { pendingFile, readPending } from "./push.ts";
import { hookedHero, runHook } from "./test-hero.ts";
import { commit, EMAIL, fakeHost, sh, team } from "./test-team.ts";
import { i4b6fd1a099e95a01bc8ec5f378f62a6f as sessionStart } from "../../src/i4b6fd1a099e95a01bc8ec5f378f62a6f.ts";

// An iteration's close carries itself on (katy-rpc 1.28.15): the close watches its effort PR once it waits for the
// merge, and katy's wait hands back a close-continue item once the PR merged, until the close moves on. Every remote is a
// temp bare repo and gh a fake: no test reaches GitHub.

const EFFORT = "nosedive/effort/alpha";
const ITER1 = `${EFFORT}.1`;
const ITER2 = `${EFFORT}.2`;
const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });

/** A hero on a GitHub origin whose effort alpha is on iteration 1, closed as far as "waiting for the PR to merge". */
async function waitingClose() {
	const t = team(1, "git@github.com:o/hero.git");
	const o = t.machines[0]!;
	const made = await createEffort(o, "alpha");
	await switchEffort(o, "alpha");
	sh(o.main, "push", "-q", "origin", `${made.commit}:refs/heads/${ITER1}`);
	sh(o.main, "fetch", "-q", "origin");
	sh(o.main, "branch", "--set-upstream-to", `origin/${ITER1}`, "alpha");
	const host = fakeHost();
	// The PR watch reads the PR through `gh api` as well: its state from the fake host's PRs, no comments or reviews.
	const run: Runner = async (cmd, args, opts) => {
		const path = args.find((a) => a.startsWith("repos/")) ?? "";
		const pr = cmd === "gh" && args[0] === "api" && !args.includes("PATCH") ? /^repos\/o\/hero\/pulls\/(\d+)$/.exec(path) : null;
		if (pr) {
			const p = host.prs.find((x) => x.id === pr[1]);
			return p ? ok(JSON.stringify({ state: p.state === "open" ? "open" : "closed", merged: p.state === "merged", title: p.title })) : { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
		}
		if (cmd === "gh" && args[0] === "api" && /\/(comments|reviews)\?/.test(path)) return ok("");
		if (cmd === "gh" && args[0] === "api" && args[1] === "user") return ok("test-pilot\n");
		return host.run(cmd, args, opts);
	};
	const env = { cwd: o.main, run };
	commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
	sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
	// The pilot's Close iteration: the word the close's lease push runs on, in the thread the close then watches its PR from.
	const word = String((await runCommand("close-iteration-request", { next: "iteration", effort: "alpha", branch: ITER1, pilot: "test-pilot", via: "brij" }, { cwd: o.main })).thread);
	const described = await runCommand("push", { "close-iteration": true, request: word }, env);
	const hero = findHero(o.main, { ...process.env, NOSEDIVE_HERO: "" });
	const channel = heroChannel(hero);
	/** The pilot merges the PR by rebase, and the watch's next round sees it. */
	const merge = async () => {
		const rebaser = join(t.root, "rebaser");
		sh(t.root, "clone", "-q", t.remote, rebaser);
		sh(rebaser, "switch", "-q", "-c", "merging", `origin/${EFFORT}`);
		sh(rebaser, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "rebase", "-q", "origin/main");
		sh(rebaser, "push", "-q", "origin", "HEAD:refs/heads/main");
		host.prs[0]!.state = "merged";
		return checkWatches(hero, channel, { run, force: true });
	};
	return { t, o, host, env, described, hero, channel, merge };
}

test("the close watches its PR once it waits for the merge, once; the merge hands back close-continue on every wait until the next iteration is cut", async () => {
	const h = await waitingClose();
	try {
		const { o, env, channel } = h;
		assert.equal(h.described.step, "described", JSON.stringify(h.described.watch));
		const watch = h.described.watch as { id: string; pr: string; thread: string; existing: boolean };
		assert.deepEqual([watch.pr, watch.existing], ["https://github.com/o/hero/pull/41", false], JSON.stringify(watch));
		assert.deepEqual(readPending(o.main)?.watch?.id, watch.id, "kept in push.json");
		assert.deepEqual(readWatches(channel.dir).map((w) => [w.id, w.pr, w.katyThread]), [[watch.id, watch.pr, watch.thread]]);
		// The close ran on the pilot's Close iteration request: the watch's home is that request's thread.
		const home = (await channel.threads()).find((one) => one.id === watch.thread);
		assert.equal(home?.title, "Close alpha's iteration: start the next");

		// Re-runs while it waits set nothing more.
		const waiting = await runCommand("push", { "close-iteration": true }, env);
		assert.equal(waiting.step, "waiting");
		assert.deepEqual(waiting.watch, { ...watch, existing: true });
		assert.equal(readWatches(channel.dir).length, 1);
		assert.equal(await closeContinue(o.main, channel), null, "nothing to act on while the watch is on");

		// Merged: the watch ends, and the close comes back to act on.
		const round = await h.merge();
		assert.deepEqual(round.ended.map((e) => e.reason), ["merged"]);
		const item = await closeContinue(o.main, channel);
		assert.deepEqual(item && [item.kind, item.state, item.act, item.command, item.effort, item.iteration, item.branch, item.thread], ["close-continue", "merged", true, closeCommand(watch.id), "alpha", 1, ITER1, watch.thread]);
		assert.equal(closeCommand(watch.id), `${CONTINUES_ENV}=${watch.id} ${CLOSE_COMMAND}`);
		// It rides along on what a wait returns; a wait with nothing else ends when it falls due: at once, then a minute on.
		const now = Date.now();
		const other = { kind: "message", id: "x", at: "", text: "hi" } as const;
		assert.equal(await closeDueIn(o.main, channel, now), 0);
		assert.deepEqual((await withClose(o.main, channel, [], { now, record: true, due: true })).inbound.map((one) => one.kind), ["close-continue"]);
		assert.equal(await closeDueIn(o.main, channel, now + 1_000), CONTINUE_AGAIN_MS - 1_000, "handed over a second ago");
		assert.deepEqual((await withClose(o.main, channel, [], { now: now + 1_000 })).inbound, [], "an empty wait not due stays empty");
		assert.deepEqual((await withClose(o.main, channel, [other], { now: now + 1_000 })).inbound.map((one) => [one.kind, one.redelivered]), [["message", undefined], ["close-continue", true]], "rides along");
		assert.equal(await closeDueIn(o.main, channel, now + CONTINUE_AGAIN_MS), 0);

		// Its command is bound to the watch: named with another, the close refuses and changes nothing.
		const stale = (await runCommand("push", { "close-iteration": true }, { ...env, env: { ...process.env, [CONTINUES_ENV]: "01a28000-0000-7000-8000-0000000000aa" } }).catch((e: { code: string }) => e)) as { code: string };
		assert.equal(stale.code, "stale");
		assert.equal(readPending(o.main)?.phase, "merge");

		// Running its command cuts .2: the close is past waiting, and the item stops; acted on late, it is stale.
		const bound = { ...env, env: { ...process.env, [CONTINUES_ENV]: watch.id } };
		const done = await runCommand("push", { "close-iteration": true }, bound);
		assert.equal(done.step, "done");
		assert.notEqual(sh(o.main, "ls-remote", h.t.remote, `refs/heads/${ITER2}`), "");
		assert.equal(await closeContinue(o.main, channel), null);
		assert.deepEqual((await withClose(o.main, channel, [other], { due: true })).inbound.map((one) => one.kind), ["message"]);
		const late = (await runCommand("push", { "close-iteration": true }, bound).catch((e: { code: string }) => e)) as { code: string };
		assert.equal(late.code, "stale", "a late run never starts closing .2");
	} finally {
		h.t.done();
	}
});

test("the close's PR closed unmerged: the item asks the pilot, runs nothing, and comes back until push.json moves on", async () => {
	const h = await waitingClose();
	try {
		const { o, channel } = h;
		h.host.prs[0]!.state = "closed";
		await checkWatches(h.hero, channel, { run: h.env.run, force: true });
		const item = await closeContinue(o.main, channel);
		assert.deepEqual(item && [item.state, item.command], ["closed", null]);
		assert.match(item!.note, /closed unmerged\. Don't carry the close on: ask the pilot once/);
		assert.match(item!.note, /drop the close \(run KATY_CLOSE_CONTINUES=\S+ nosedive katy:push --close-iteration once: it ends the close/);
		// It wakes a wait once; after that it waits on the pilot, riding along only.
		const now = Date.now();
		assert.equal(await closeDueIn(o.main, channel, now), 0);
		await withClose(o.main, channel, [], { now, record: true, due: true });
		assert.equal(await closeDueIn(o.main, channel, now + 10 * CONTINUE_AGAIN_MS), Infinity);
		assert.ok(await closeContinue(o.main, channel), "still there");
		// The pilot says drop it: the bound command ends the close, and the item stops.
		const over = (await runCommand("push", { "close-iteration": true }, { ...h.env, env: { ...process.env, [CONTINUES_ENV]: readPending(o.main)!.watch!.id } }).catch((e: { code: string }) => e)) as { code: string };
		assert.equal(over.code, "closed");
		assert.equal(await closeContinue(o.main, channel), null);
	} finally {
		h.t.done();
	}
});

test("katy:wait and katy:inbox hand the item back on every wait, and the compaction reminder lists it", async () => {
	const h = await hookedHero();
	const cwd = { cwd: h.hero };
	const thread = await h.tell("Close the iteration when it merges.");
	await h.wait();
	const channel = heroChannel(findHero(h.hero, { ...process.env, NOSEDIVE_HERO: "" }));
	const watch = "01a28000-0000-7000-8000-00000000c105";
	mkdirSync(join(h.hero, ".nosedive", "local", "katy"), { recursive: true });
	writeFileSync(pendingFile(h.hero), JSON.stringify({ effort: "alpha", branch: EFFORT, old: "a".repeat(40), tip: "b".repeat(40), at: "2026-12-18T00:00:00Z", iteration: { n: 3, branch: `${EFFORT}.3` }, phase: "merge", pr: "41", watch: { id: watch, pr: "https://github.com/o/hero/pull/41", thread, at: "2026-12-18T00:00:00Z" } }));
	// The watch's end notice, as the poller posts it (its store no longer holds the watch).
	const ended = await channel.prWatchNote(thread, { watch, pr: "https://github.com/o/hero/pull/41", commentThread: "", event: "ended", reason: "merged" });
	const first = await runCommand("wait", { session: "s1", timeout: 0 }, cwd);
	const kinds = (first.inbound as { kind: string }[]).map((one) => one.kind);
	assert.deepEqual(kinds, ["pr-watch", "close-continue"], "the end notice, then the close to carry on");
	const item = (first.inbound as Record<string, unknown>[])[1]!;
	assert.deepEqual([item.id, item.state, item.command, item.iteration, item.thread], [ended.id, "merged", closeCommand(watch), 3, thread]);
	assert.match(String(first.hint), /^First the close-continue item: run KATY_CLOSE_CONTINUES=\S+ nosedive katy:push --close-iteration now/);
	// The notice is heard; within the minute an idle wait stays empty, then the close comes back, until push.json moves on.
	assert.deepEqual(await h.wait(), []);
	const later = (await runCommand("wait", { session: "s1", timeout: 0 }, { ...cwd, now: () => Date.now() + CONTINUE_AGAIN_MS })).inbound as Record<string, unknown>[];
	assert.deepEqual(later.map((one) => [one.kind, one.redelivered]), [["close-continue", true]]);
	const inbox = await runCommand("inbox", { session: "s1", timeout: 0 }, { ...cwd, now: () => Date.now() + 2 * CONTINUE_AGAIN_MS });
	assert.deepEqual((inbox.items as { kind: string; from: string }[]).map((one) => [one.kind, one.from]), [["close-continue", "katy"]]);

	// After a compaction, the reminder lists it.
	process.env.KATY_STATE_PILOT = "test-pilot";
	try {
		const printed = (await runHook(sessionStart, h.hero, JSON.stringify({ session_id: "s1", source: "compact" }))).join("\n");
		assert.match(printed, /A close-continue item is pending/);
		assert.match(printed, /run KATY_CLOSE_CONTINUES=\S+ nosedive katy:push --close-iteration now, from nosedive\/effort\/alpha\.3/);
	} finally {
		delete process.env.KATY_STATE_PILOT;
	}

	// The close moved on (push.json gone): nothing comes back, and the reminder says nothing of it.
	writeFileSync(pendingFile(h.hero), JSON.stringify({ effort: "alpha", branch: EFFORT, old: "a", tip: "b", at: "2026-12-18T00:00:00Z" }));
	assert.deepEqual(await h.wait(), []);
});
