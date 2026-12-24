import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { cutNext } from "./close-iteration.ts";
import { runCommand } from "./commands.ts";
import { createEffort, modeOf, switchEffort } from "./efforts.ts";
import { effortTitle, iterationTitle, rootIteration } from "./ensure.ts";
import { pendingFile, readPending } from "./push.ts";
import { coreSubjects } from "./subjects.ts";
import { TEST_CORE } from "./test-core.ts";
import { commit, EMAIL, fakeHost, HERO_ID, PILOT, sh, team } from "./test-team.ts";

// katy:push --close-iteration (katy#238). Every remote is a temp bare repo and gh is a fake: the close runs its lease
// push itself, on the pilot's word (their Close iteration request), against that temp remote only. Buckets by default:
// with the hero's check off, the close compacts by bucket on a core with the commit-subjects functions and by feat on one
// without them; `BUCKETS` says which these tests run with.

/** Whether the core the tests run with has the commit-subjects functions, so the close compacts by bucket. */
const BUCKETS = coreSubjects() !== null;

const EFFORT = "nosedive/effort/alpha";
const ITER1 = `${EFFORT}.1`;
const ITER2 = `${EFFORT}.2`;
const KATY_REPO = "01a2a500-0000-7000-8000-0000000000ca";

/** Whether an answer says a push command for someone to run: katy:push never does. */
const printsPush = (answer: unknown) => /\bgit\s+(?:-C\s+\S+\s+)?push\b|--force-with-lease/.test(JSON.stringify(answer));

/**
 * A hero on a GitHub origin, wearing a cape whose build declares KATY.md as the `katy` bucket (as the katy cape does),
 * whose effort alpha is worked on iteration 1: the local `alpha` records to `<effort branch>.1`.
 */
async function onIteration() {
	const t = team(1, "git@github.com:o/hero.git");
	const o = t.machines[0]!;
	const root = readFileSync(join(o.main, "kb", `${HERO_ID}.md`), "utf8").replace(/\n---\n/, `\nlinks:\n  - .nosedive/repos/${KATY_REPO}.md:\n      rel: katy.cape\n---\n`);
	commit(o.main, "root(hero): wear katy", { [`kb/${HERO_ID}.md`]: root, ".gitignore": ".nosedive/local/\n.nosedive/capes/\n" });
	sh(o.main, "push", "-q", "origin", "HEAD:refs/heads/main");
	mkdirSync(join(o.main, ".nosedive", "capes"), { recursive: true });
	writeFileSync(join(o.main, ".nosedive", "capes", "manifest.json"), JSON.stringify([{ id: "katy-build", shortName: "katy", repo: KATY_REPO, ref: "", commit: "0".repeat(40), core: String(TEST_CORE?.id), builtAt: new Date().toISOString(), buckets: { "KATY.md": "katy" } }]));
	const made = await createEffort(o, "alpha");
	await switchEffort(o, "alpha");
	sh(o.main, "push", "-q", "origin", `${made.commit}:refs/heads/${ITER1}`);
	sh(o.main, "fetch", "-q", "origin");
	sh(o.main, "branch", "--set-upstream-to", `origin/${ITER1}`, "alpha");
	const host = fakeHost();
	const env = { cwd: o.main, run: host.run };
	/** The trunk moves on: a commit by someone else, pushed. */
	const trunkWork = (file: string, subject: string) => {
		const m = join(t.root, `m-${file}`);
		sh(t.root, "clone", "-q", t.remote, m);
		writeFileSync(join(m, file), `${file}\n`);
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "add", ".");
		sh(m, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "commit", "-qm", subject);
		sh(m, "push", "-q", "origin", "main");
	};
	const remoteTip = (branch: string) => sh(o.main, "ls-remote", t.remote, `refs/heads/${branch}`).split(/\s/)[0] ?? "";
	/** The pilot's Close iteration request, as brij sends it: its thread is the word katy:push --close-iteration --request names. */
	const word = async (next: "iteration" | "done" = "iteration") => String((await runCommand("close-iteration-request", { next, effort: "alpha", branch: ITER1, pilot: PILOT, via: "brij" }, { cwd: o.main })).thread);
	return { t, o, made, host, env, trunkWork, remoteTip, word };
}

/** Runs a printed command (`git -C <dir> ...`: a retire's push) against the temp remote, on the pilot's word. */
const runPrinted = (command: string) => {
	const argv = command.split(" ").slice(1);
	sh(argv[1]!, ...argv.slice(2));
};

test("effortTitle, rootIteration and iterationTitle: the root's first heading (never one in a fence), its meta.current-iteration", () => {
	const doc = "---\nkind: katy:effort\nid: x\nname: improve-things\nmeta:\n  pilot: p\n  hero-branch: b\n  current-iteration: 3\n---\n\n```md\n# not this\n```\n\n# Improve things\n\n## What we want\n";
	assert.equal(effortTitle(doc, "improve-things"), "Improve things");
	assert.equal(rootIteration(doc), 3);
	assert.equal(iterationTitle("Improve things", 3), "Improve things: iteration 3");
	assert.equal(effortTitle("---\nname: x\n---\n\nno heading\n", "x"), "x", "no heading: the effort's name");
	assert.equal(rootIteration("---\nmeta:\n  current-iteration: 0\n---\n"), null);
	assert.equal(rootIteration("---\nmeta:\n  pilot: p\n---\n\n  current-iteration: 2\n"), null, "only the front matter's meta");
});

test("katy:push --close-iteration: merge main in, fast-forward the effort's branch, compact it, describe the PR as '<title>: iteration 1', then cut .2", async () => {
	const h = await onIteration();
	try {
		const { o, env } = h;
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		commit(o.main, "katy: say how an iteration closes", { "KATY.md": "# Katy\n\nClose with katy:push --close-iteration.\n" });
		// Iteration 1 lists a PR it brings in another repo (katy#340).
		const WORK = "https://github.com/o/tool/pull/3";
		const withWork = readFileSync(join(o.main, h.made.path), "utf8").replace(/\nmeta:\n/, `\nmeta:\n  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n      work-prs:\n        - ${WORK}\n`);
		commit(o.main, "root(alpha): state of iteration 1", { [h.made.path]: `${withWork}\n## State of iteration 1\n` });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
		h.trunkWork("trunk.txt", "trunk work");
		const before = { iter: h.remoteTip(ITER1), effort: h.remoteTip(EFFORT), local: sh(o.main, "rev-parse", "HEAD") };

		// A dry run merges in memory and plans: nothing pushed, no ref moved.
		const dry = await runCommand("push", { "close-iteration": true, "dry-run": true }, env);
		const dsteps = dry.steps as Record<string, any>[];
		assert.deepEqual(dsteps.map((s) => s.step), ["merge", "fast-forward", "check", "condense", "subjects", "compact"]);
		assert.ok(!printsPush(dry), JSON.stringify(dry));
		assert.deepEqual(dsteps[0]!.merges.map((m: { from: string }) => m.from), ["main"], "main merged in; the effort's branch is already in the iteration");
		assert.deepEqual([dry.iteration, dry.next], [{ n: 1, branch: ITER1 }, { n: 2, branch: ITER2 }]);
		assert.deepEqual([h.remoteTip(ITER1), h.remoteTip(EFFORT), sh(o.main, "rev-parse", "HEAD")], [before.iter, before.effort, before.local], "a dry run pushes and moves nothing");
		assert.ok(!existsSync(pendingFile(o.main)));

		// With no word, nothing is pushed: not the iteration, not the effort's branch.
		const bare = await runCommand("push", { "close-iteration": true }, env).catch((e: { code: string }) => e);
		assert.equal((bare as { code: string }).code, "no-word");
		assert.deepEqual([h.remoteTip(ITER1), h.remoteTip(EFFORT)], [before.iter, before.effort]);
		assert.ok(!printsPush(bare), JSON.stringify(bare));

		// 1-3, on the pilot's word: the iteration takes main and is pushed plainly; the effort's branch fast-forwards to it;
		// katy compacts it and runs the lease push itself. 4: the PR is described in the same run, titled mechanically.
		const run = await runCommand("push", { "close-iteration": true, request: await h.word() }, env);
		assert.equal(run.step, "described");
		const steps = run.steps as Record<string, any>[];
		assert.deepEqual(steps.map((s) => s.step), ["merge", "fast-forward", "check", "condense", "subjects", "compact", "push", "pushed", "realign", "describe"]);
		const tip = steps[0]!.to as string;
		assert.equal(sh(o.main, "log", "-1", "--format=%s", tip), `Merge main into ${ITER1}`);
		assert.deepEqual([steps[0]!.pushed, steps[1]!.pushed], [true, true]);
		const compact = steps.find((s) => s.step === "compact")!;
		assert.deepEqual(
			compact.buckets.map((b: { subject: string }) => b.subject),
			BUCKETS ? ["root(hero): list the alpha effort's root", "root(alpha): update 1 doc", "katy: say how an iteration closes", "misc: threads"] : ["root(hero): list the alpha effort's root", "root(alpha): state of iteration 1 (and 1 more)", "feat(chat.x): threads", "katy: say how an iteration closes"],
			"the hero's check off: one commit per bucket, or per feat or root on a core without the functions",
		);
		assert.equal(compact.how, BUCKETS ? "by-buckets" : "by-commits");
		const pushStep = steps.find((s) => s.step === "push")!;
		assert.deepEqual([pushStep.ok, pushStep.from], [true, tip], "the lease: the merged tip the fast-forward put on origin");
		assert.ok(!printsPush(run), JSON.stringify(run));

		const compacted = h.remoteTip(EFFORT);
		assert.equal(pushStep.to, compacted, "katy pushed the compacted tip itself");
		assert.deepEqual(
			sh(o.main, "log", "--format=%s", `origin/main..${compacted}`).split("\n"),
			BUCKETS ? ["misc: threads", "katy: say how an iteration closes", "root(alpha): update 1 doc", "root(hero): list the alpha effort's root"] : ["katy: say how an iteration closes", "feat(chat.x): threads", "root(alpha): state of iteration 1 (and 1 more)", "root(hero): list the alpha effort's root"],
			"one commit per bucket (or per feat or root), KATY.md alone in a katy: commit, no merge or bookkeeping",
		);
		assert.equal(sh(o.main, "show", "--format=", "--name-only", BUCKETS ? `${compacted}~1` : compacted), "KATY.md", "the katy: commit touches KATY.md alone");
		assert.equal(sh(o.main, "rev-parse", `${compacted}~4`), sh(o.main, "rev-parse", "origin/main"), "on main's tip");
		assert.equal(h.remoteTip(ITER1), tip, "the iteration itself is never force-pushed");
		const described = run;
		assert.equal(h.host.prs[0]!.title, "Alpha: iteration 1");
		assert.equal(h.host.prs[0]!.branch, EFFORT);
		assert.equal(readPending(o.main)?.phase, "merge");

		// Not merged yet: it waits, cutting nothing; a dry run says what the next run does, never plans step 1 again.
		const waiting = await runCommand("push", { "close-iteration": true }, env);
		assert.equal(waiting.step, "waiting");
		assert.equal(h.remoteTip(ITER2), "");
		const pendingDry = await runCommand("push", { "close-iteration": true, "dry-run": true }, env);
		assert.deepEqual([pendingDry.step, pendingDry.phase, pendingDry.pr], ["pending", "merge", "41"]);

		// 5: merged by rebase onto a trunk that moved on (main gets the commits under new hashes), then .2 is cut from main
		// and recorded in the root.
		h.trunkWork("late.txt", "late trunk work");
		const rebaser = join(h.t.root, "rebaser");
		sh(h.t.root, "clone", "-q", h.t.remote, rebaser);
		sh(rebaser, "switch", "-q", "-c", "merging", `origin/${EFFORT}`);
		sh(rebaser, "-c", `user.email=${EMAIL}`, "-c", "user.name=T", "rebase", "-q", "origin/main");
		sh(rebaser, "push", "-q", "origin", "HEAD:refs/heads/main");
		h.host.prs[0]!.state = "merged";
		const done = await runCommand("push", { "close-iteration": true }, env);
		assert.equal(done.step, "done");
		sh(o.main, "fetch", "-q", "origin");
		assert.equal(h.remoteTip(ITER2), sh(o.main, "rev-parse", "HEAD"));
		assert.equal(sh(o.main, "rev-parse", "HEAD^^"), sh(o.main, "rev-parse", "origin/main"), "cut from main");
		assert.equal(sh(o.main, "log", "-1", "--format=%s", "HEAD^"), `Merge ${EFFORT} into ${ITER2}`, "merged by rebase: the effort's branch is taken by merge, so the next close fast-forwards it");
		assert.equal(sh(o.main, "rev-parse", "HEAD^^2"), compacted);
		assert.equal(sh(o.main, "diff", "--name-only", "origin/main", "HEAD^"), "", "and adds nothing main lacks");
		assert.equal(sh(o.main, "log", "-1", "--format=%s"), "root(alpha): start iteration 2");
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), `origin/${ITER2}`, "pushed with -u: the local branch records to .2");
		assert.equal(rootIteration(readFileSync(join(o.main, h.made.path), "utf8")), 2);
		// Iteration 1's entry is merged and closed today, and 2's has no PR yet (katy#301, katy#324).
		const root = readFileSync(join(o.main, h.made.path), "utf8");
		assert.doesNotMatch(root, /^ {2}(hero-pr|past-prs|iteration):/m);
		assert.match(root, new RegExp(`^ {2}current-iteration: 2\\n {2}iterations:\\n {4}- n: 2\\n {6}hero-pr: null\\n {4}- n: 1\\n {6}hero-pr: https://github\\.com/o/hero/pull/41\\n {6}state: merged\\n {6}closed: ${new Date().toISOString().slice(0, 10)}\\n {6}work-prs:\\n {8}- https://github\\.com/o/tool/pull/3\\n`, "m"), "1 keeps its work-prs, 2 starts with none");
		// The close answers what iteration 1 brings: its work PRs, each with its state where the host told (katy-rpc 1.28.20).
		const next = (done.steps as Record<string, any>[]).find((s) => s.step === "next")!;
		assert.deepEqual(next.brings.map((b: { url: string }) => b.url), [WORK]);
		assert.ok(next.brings.every((b: { state?: string }) => b.state === undefined || ["merged", "open", "draft", "closed"].includes(b.state)));
		const lastPr = { number: 41, url: "https://github.com/o/hero/pull/41", state: "merged", iteration: 1 };
		const row = ((await runCommand("efforts", {}, env)).efforts as Record<string, unknown>[]).find((e) => e.name === "alpha")!;
		assert.deepEqual([row.heroPr, row.heroPrUrl, row.lastPr, "pastPrs" in row], [null, null, lastPr, false]);
		const shown = await runCommand("pr", {}, env);
		assert.deepEqual([shown.heroPr, shown.heroPrUrl, shown.lastPr, shown.iteration], [null, null, lastPr, 2]);
		const mode = await modeOf(o);
		assert.deepEqual(mode.mode === "effort" ? mode.iteration : mode, { n: 2, branch: ITER2 });
		assert.ok(!existsSync(pendingFile(o.main)));

		// katy:pr --ensure from .2 titles the next PR for it.
		const ensured = await runCommand("pr", { ensure: true, "dry-run": true }, env);
		assert.equal((ensured.pr as { title: string }).title, "Alpha: iteration 2");

		// Iteration 2 closes the same way: the effort's branch fast-forwards, and iteration 1's compacted commits, which main
		// holds under other hashes, are left out.
		commit(o.main, "feat(state.x): the ref", { "state.txt": "ref\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER2}`);
		const two = await runCommand("push", { "close-iteration": true, "dry-run": true }, env);
		const tsteps = two.steps as Record<string, any>[];
		assert.deepEqual(tsteps[0]!.merges, [], "main and the effort's branch are both in .2 already");
		assert.match(tsteps.find((s) => s.step === "compact")!.notes.join("\n"), /4 commits origin\/main already holds under other hashes left out/);
		assert.deepEqual(tsteps.find((s) => s.step === "compact")!.buckets.map((b: { subject: string }) => b.subject), ["root(alpha): start iteration 2", BUCKETS ? "misc: the ref" : "feat(state.x): the ref"]);
	} finally {
		h.t.done();
	}
});

test("the effort is done: --close-iteration --done is kept in push.json, and once its PR merged the close cuts no next iteration", async () => {
	const h = await onIteration();
	try {
		const { o, env } = h;
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		// The last iteration lists a PR it brings in another repo (katy#340).
		const WORK = "https://github.com/o/tool/pull/3";
		const withWork = readFileSync(join(o.main, h.made.path), "utf8").replace(/\nmeta:\n/, `\nmeta:\n  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: null\n      work-prs:\n        - ${WORK}\n`);
		commit(o.main, "root(alpha): what iteration 1 brings", { [h.made.path]: withWork });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
		const first = await runCommand("push", { "close-iteration": true, done: true, request: await h.word("done") }, env);
		assert.deepEqual([first.step, first.done], ["described", true]);
		assert.equal(readPending(o.main)?.done, true, "kept with the close");
		assert.match(String(first.then), /cuts nothing: the effort is done/);
		assert.doesNotMatch(String(first.then), /source branch/, "--done cuts nothing, so recreates nothing: no promise that it does");
		// A resumed session runs it without --done: push.json still says done.
		const waiting = await runCommand("push", { "close-iteration": true }, env);
		assert.equal(waiting.step, "waiting");
		assert.match(String(waiting.then), /cuts nothing: the effort is done/);
		const rebaser = join(h.t.root, "rebaser");
		sh(h.t.root, "clone", "-q", h.t.remote, rebaser);
		sh(rebaser, "switch", "-q", "-c", "merging", `origin/${EFFORT}`);
		sh(rebaser, "push", "-q", "origin", "HEAD:refs/heads/main");
		h.host.prs[0]!.state = "merged";
		const last = await runCommand("push", { "close-iteration": true }, env);
		assert.deepEqual([last.step, last.done], ["done", true]);
		assert.match(String(last.then), /katy:effort --retire alpha/);
		// The last close says what the iteration brings too, before the effort retires (katy-rpc 1.28.20).
		const merged = (last.steps as Record<string, any>[]).find((s) => s.step === "merged")!;
		assert.deepEqual(merged.brings.map((b: { url: string }) => b.url), [WORK]);
		assert.equal(h.remoteTip(ITER2), "", "no next iteration cut");
		assert.ok(!existsSync(pendingFile(o.main)), "the close is over");
		assert.equal((await runCommand("push", { done: true, "dry-run": true }, env).catch((e: { code: string }) => e)).code, "invalid", "--done goes with --close-iteration");
	} finally {
		h.t.done();
	}
});

test("the host deleted the effort's branch when its PR merged (katy#299): the close recreates it at main's merged tip, a plain push, and cuts .2; unmerged, nothing is recreated", async () => {
	const h = await onIteration();
	try {
		const { o, env } = h;
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
		const described = await runCommand("push", { "close-iteration": true, request: await h.word() }, env);
		assert.equal(described.step, "described");
		assert.match(String(described.then), /deleting its source branch on merge is fine: the close recreates it when it cuts nosedive\/effort\/alpha\.2/, "said before the merge too");
		const compacted = h.remoteTip(EFFORT);
		const drop = () => sh(h.t.remote, "update-ref", "-d", `refs/heads/${EFFORT}`);

		// Gone before the PR merged: the close waits, recreating and cutting nothing; the wait says deleting it is fine.
		drop();
		const waiting = await runCommand("push", { "close-iteration": true }, env);
		assert.equal(waiting.step, "waiting");
		assert.match(String(waiting.then), /deleting its source branch on merge is fine/);
		assert.deepEqual([h.remoteTip(EFFORT), h.remoteTip(ITER2)], ["", ""]);

		// Merged (main fast-forwarded to the compacted tip), the source branch deleted: recreated at main's tip, .2 cut.
		sh(h.t.remote, "update-ref", "refs/heads/main", compacted);
		h.trunkWork("late.txt", "late trunk work");
		const mainTip = h.remoteTip("main");
		h.host.prs[0]!.state = "merged";
		const done = await runCommand("push", { "close-iteration": true }, env);
		assert.equal(done.step, "done");
		const next = (done.steps as Record<string, any>[]).find((s) => s.step === "next")!;
		assert.match(next.notes.join("\n"), new RegExp(`origin had no ${EFFORT.replace(/\//g, "\\/")} \\(deleted when its PR merged\\): recreated at main's merged tip ${mainTip.slice(0, 12)}, a plain push`));
		assert.equal(h.remoteTip(EFFORT), mainTip, "recreated at main's merged tip");
		sh(o.main, "fetch", "-q", "origin");
		assert.equal(h.remoteTip(ITER2), sh(o.main, "rev-parse", "HEAD"));
		assert.equal(sh(o.main, "rev-parse", "HEAD^"), mainTip, "cut from main alone: the recreated branch is main's tip");
		assert.equal(sh(o.main, "log", "-1", "--format=%s"), "root(alpha): start iteration 2");
		assert.ok(!existsSync(pendingFile(o.main)));
	} finally {
		h.t.done();
	}
});

test("cutNext: a missing effort branch is refused unless the PR merged; a present one is left as it was", async () => {
	const h = await onIteration();
	try {
		const { o } = h;
		const source = sh(o.main, "rev-parse", "HEAD");
		const effort = { name: "alpha", branch: EFFORT, path: h.made.path };
		const iteration = { n: 1, branch: ITER1 };
		const before = h.remoteTip(EFFORT);
		assert.notEqual(before, "");
		sh(h.t.remote, "update-ref", "-d", `refs/heads/${EFFORT}`);
		const refused = await cutNext({ main: o.main, effort, iteration, local: "alpha", source });
		assert.ok("why" in refused);
		assert.equal(refused.step, "next");
		assert.match(refused.why, /couldn't fetch main and nosedive\/effort\/alpha/);
		assert.deepEqual([h.remoteTip(EFFORT), h.remoteTip(ITER2)], ["", ""], "nothing recreated or cut");
		// Merged, but the cut's own push fails after the recreate: the refusal says origin already changed.
		const hook = join(h.t.remote, "hooks", "pre-receive");
		writeFileSync(hook, `#!/bin/sh\nwhile read old new ref; do case "$ref" in *.2) echo "no .2" >&2; exit 1;; esac; done\n`);
		chmodSync(hook, 0o755);
		const half = await cutNext({ main: o.main, effort, iteration, local: "alpha", source, merged: true });
		assert.ok("why" in half);
		assert.match(half.why, /^couldn't push nosedive\/effort\/alpha\.2 \(a plain push\): .*\(origin had no nosedive\/effort\/alpha \(deleted when its PR merged\): recreated at main's merged tip [0-9a-f]{12}, a plain push\)$/s);
		assert.equal(h.remoteTip(EFFORT), h.remoteTip("main"), "recreated before the refusal");
		rmSync(hook);
		// Present: no recreate note, the branch untouched.
		sh(h.t.remote, "update-ref", `refs/heads/${EFFORT}`, before);
		const cut = await cutNext({ main: o.main, effort, iteration, local: "alpha", source, merged: true });
		assert.ok(!("why" in cut));
		assert.ok(!cut.notes.some((n) => /recreated/.test(n)), "a present branch isn't recreated");
		assert.equal(h.remoteTip(EFFORT), before);
		assert.equal(h.remoteTip(ITER2), cut.commit);
	} finally {
		h.t.done();
	}
});

test("a close left waiting in push.json: the retire's first run keeps it, and once the retire commit is pushed the retire drops it", async () => {
	const h = await onIteration();
	try {
		const { o, env } = h;
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
		assert.equal((await runCommand("push", { "close-iteration": true, request: await h.word() }, env)).step, "described");
		const rebaser = join(h.t.root, "rebaser");
		sh(h.t.root, "clone", "-q", h.t.remote, rebaser);
		sh(rebaser, "switch", "-q", "-c", "merging", `origin/${EFFORT}`);
		sh(rebaser, "push", "-q", "origin", "HEAD:refs/heads/main");
		h.host.prs[0]!.state = "merged";
		await runCommand("effort", { retire: "alpha", "dry-run": true }, env);
		const built = (await runCommand("effort", { retire: "alpha" }, env)).retired as { closeDropped?: string; commands: string[] };
		assert.equal(built.closeDropped, undefined, "the retire commit isn't pushed yet: the pilot may still decline it");
		assert.equal(readPending(o.main)?.phase, "merge");
		runPrinted(built.commands[0]!);
		const retired = (await runCommand("effort", { retire: "alpha" }, env)).retired as { closeDropped?: string };
		assert.equal(retired.closeDropped, ITER1);
		assert.ok(!existsSync(pendingFile(o.main)));
		assert.equal(h.remoteTip(ITER2), "", "no next iteration cut");
	} finally {
		h.t.done();
	}
});

test("katy:push --close-iteration refuses off an iteration, and on a conflict merging main in, pushing nothing; plain katy:push on an iteration names it", async () => {
	const h = await onIteration();
	try {
		const { o, env } = h;
		const plain = (await runCommand("push", { "dry-run": true }, env).catch((e: unknown) => e)) as { code: string; message: string };
		assert.equal(plain.code, "iteration");
		assert.match(plain.message, /katy:push --close-iteration/);

		commit(o.main, "feat(chat.x): one side", { "same.txt": "iteration\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
		h.trunkWork("same.txt", "the other side");
		const before = { iter: h.remoteTip(ITER1), effort: h.remoteTip(EFFORT), local: sh(o.main, "rev-parse", "HEAD") };
		const e = (await runCommand("push", { "close-iteration": true }, env).catch((x: unknown) => x)) as { code: string; message: string; details: { steps: { step: string; refusals: { items?: string[] }[] }[] } };
		assert.equal(e.code, "refused");
		assert.match(e.message, /main doesn't merge cleanly into nosedive\/effort\/alpha\.1/);
		assert.deepEqual(e.details.steps.at(-1)!.refusals[0]!.items, ["same.txt"]);
		assert.deepEqual([h.remoteTip(ITER1), h.remoteTip(EFFORT), sh(o.main, "rev-parse", "HEAD")], [before.iter, before.effort, before.local]);
		assert.equal(sh(o.main, "status", "--porcelain", "--untracked-files=no"), "");

		// On the effort's own branch there is no iteration to close.
		sh(o.main, "branch", "--set-upstream-to", `origin/${EFFORT}`, "alpha");
		const off = (await runCommand("push", { "close-iteration": true, "dry-run": true }, env).catch((x: unknown) => x)) as { code: string };
		assert.equal(off.code, "no-iteration");
	} finally {
		h.t.done();
	}
});

test("katy:push --close-iteration fails closed and keeps its state: a plan refusal or a dirty iteration worktree pushes nothing, a waiting close can't be overwritten, review work restarts it, an existing next iteration is refused", async () => {
	const h = await onIteration();
	try {
		const { o, env } = h;
		const refusal = (params: Record<string, unknown>) => runCommand("push", params, env).then(() => null, (e: { code: string; message: string; details: { steps: { refusals?: { items?: string[] }[] }[] } }) => e);
		const tips = () => [h.remoteTip(ITER1), h.remoteTip(EFFORT), sh(o.main, "rev-parse", "HEAD")];

		// A landed dive not dropped: refused by the plan, before the iteration or the effort's branch is pushed.
		const dive = "01a25730-0000-7000-8000-0000000000dd";
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n", [`kb/${dive}.md`]: `---\nkind: dive\nid: ${dive}\nname: 0000dd.chat.x\nmeta:\n  feat: x\n  outcome: landed\n---\n` });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
		h.trunkWork("trunk.txt", "trunk work");
		let before = tips();
		const landed = await refusal({ "close-iteration": true });
		assert.equal(landed?.code, "refused");
		assert.match(landed!.message, /landed dives not yet dropped/);
		assert.deepEqual(tips(), before, "nothing pushed, the checkout unmoved");
		sh(o.main, "rm", "-q", `kb/${dive}.md`);
		commit(o.main, "feat(chat.x): drop its landed dive 0000dd");
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);

		// Another worktree recording to the iteration with uncommitted changes: refused, naming it.
		sh(o.main, "fetch", "-q", "origin");
		const wt = join(h.t.root, "wt-iter");
		sh(o.main, "worktree", "add", "-q", "-b", "iter-home", wt, `origin/${ITER1}`);
		sh(o.main, "branch", "-q", "--set-upstream-to", `origin/${ITER1}`, "iter-home");
		writeFileSync(join(wt, "chat.txt"), "dirty\n");
		before = tips();
		const dirty = await refusal({ "close-iteration": true });
		assert.match(dirty!.message, /a worktree recording to nosedive\/effort\/alpha\.1 holds work the close would leave out/);
		assert.ok(dirty!.details.steps.at(-1)!.refusals![0]!.items!.some((i) => i.startsWith(wt) && i.endsWith("uncommitted changes")));
		assert.deepEqual(tips(), before);
		sh(o.main, "worktree", "remove", "--force", wt);

		// Closed, pushed and described: the close waits for its PR to merge.
		const word = await h.word();
		assert.equal((await runCommand("push", { "close-iteration": true, request: word }, env)).step, "described");

		// Another effort's push can't overwrite the waiting close.
		await createEffort(o, "beta");
		await switchEffort(o, "beta");
		assert.equal((await refusal({}))?.code, "pending");
		await switchEffort(o, "alpha");
		assert.equal(readPending(o.main)?.phase, "merge");

		// Review asks for more: pushed to the iteration, the close starts over with it.
		commit(o.main, "feat(chat.x): after review", { "review.txt": "review\n" });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
		// Its first word was spent by the first close's push: the restart needs the pilot's word again.
		assert.equal((await refusal({ "close-iteration": true, request: word }))?.code, "no-word");
		const again = await runCommand("push", { "close-iteration": true, request: await h.word() }, env);
		assert.equal(again.step, "described");
		const subjects = (again.steps as Record<string, any>[]).find((s) => s.step === "compact")!.buckets.map((b: { subject: string }) => b.subject);
		assert.ok(subjects.includes(BUCKETS ? "misc: update 2 files" : "feat(chat.x): threads (and 1 more)"), subjects.join("; "));

		// Merged, but origin has .2 already: refused with how to take it up; the checkout is left as it was.
		h.host.prs[0]!.state = "merged";
		sh(o.main, "push", "-q", "origin", `origin/main:refs/heads/${ITER2}`);
		const head = sh(o.main, "rev-parse", "HEAD");
		const exists = await refusal({ "close-iteration": true });
		assert.equal(exists?.code, "not-cut");
		assert.match(exists!.message, /origin already has nosedive\/effort\/alpha\.2: take it up by hand: .*reset --keep origin\/nosedive\/effort\/alpha\.2/);
		assert.equal(sh(o.main, "rev-parse", "HEAD"), head);
		assert.equal(sh(o.main, "rev-parse", "--abbrev-ref", "alpha@{upstream}"), `origin/${ITER1}`);
	} finally {
		h.t.done();
	}
});
