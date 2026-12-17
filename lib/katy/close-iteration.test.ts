import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { createEffort, modeOf, switchEffort } from "./efforts.ts";
import { effortTitle, iterationTitle, rootIteration } from "./ensure.ts";
import { pendingFile, readPending } from "./push.ts";
import { commit, EMAIL, fakeHost, sh, team } from "./test-team.ts";

// katy:push --close-iteration (katy#238). Every remote is a temp bare repo and gh is a fake: the lease push it prints is
// run against that temp remote only, as a subagent would run it with the pilot's word.

const EFFORT = "nosedive/effort/alpha";
const ITER1 = `${EFFORT}.1`;
const ITER2 = `${EFFORT}.2`;

/** A hero on a GitHub origin whose effort alpha is worked on iteration 1: the local `alpha` records to `<effort branch>.1`. */
async function onIteration() {
	const t = team(1, "git@github.com:o/hero.git");
	const o = t.machines[0]!;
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
	return { t, o, made, host, env, trunkWork, remoteTip };
}

/** Runs a printed lease push (`git -C <dir> push ...`) against the temp remote, as katy's subagent would. */
const runPrinted = (command: string) => {
	const argv = command.split(" ").slice(1);
	sh(argv[1]!, ...argv.slice(2));
};

test("effortTitle, rootIteration and iterationTitle: the root's first heading (never one in a fence), its meta.iteration", () => {
	const doc = "---\nkind: katy:effort\nid: x\nname: improve-things\nmeta:\n  pilot: p\n  hero-branch: b\n  iteration: 3\n---\n\n```md\n# not this\n```\n\n# Improve things\n\n## What we want\n";
	assert.equal(effortTitle(doc, "improve-things"), "Improve things");
	assert.equal(rootIteration(doc), 3);
	assert.equal(iterationTitle("Improve things", 3), "Improve things: iteration 3");
	assert.equal(effortTitle("---\nname: x\n---\n\nno heading\n", "x"), "x", "no heading: the effort's name");
	assert.equal(rootIteration("---\nmeta:\n  iteration: 0\n---\n"), null);
	assert.equal(rootIteration("---\nmeta:\n  pilot: p\n---\n\n  iteration: 2\n"), null, "only the front matter's meta");
});

test("katy:push --close-iteration: merge main in, fast-forward the effort's branch, compact it, describe the PR as '<title>: iteration 1', then cut .2", async () => {
	const h = await onIteration();
	try {
		const { o, env } = h;
		commit(o.main, "feat(chat.x): threads", { "chat.txt": "threads\n" });
		commit(o.main, "katy: say how an iteration closes", { "KATY.md": "# Katy\n\nClose with katy:push --close-iteration.\n" });
		commit(o.main, "root(alpha): state of iteration 1", { [h.made.path]: `${readFileSync(join(o.main, h.made.path), "utf8")}\n## State of iteration 1\n` });
		sh(o.main, "push", "-q", "origin", `HEAD:refs/heads/${ITER1}`);
		h.trunkWork("trunk.txt", "trunk work");
		const before = { iter: h.remoteTip(ITER1), effort: h.remoteTip(EFFORT), local: sh(o.main, "rev-parse", "HEAD") };

		// A dry run merges in memory and plans: nothing pushed, no ref moved.
		const dry = await runCommand("push", { "close-iteration": true, "dry-run": true }, env);
		const dsteps = dry.steps as Record<string, any>[];
		assert.deepEqual(dsteps.map((s) => s.step), ["merge", "fast-forward", "check", "condense", "compact"]);
		assert.deepEqual(dsteps[0]!.merges.map((m: { from: string }) => m.from), ["main"], "main merged in; the effort's branch is already in the iteration");
		assert.deepEqual([dry.iteration, dry.next], [{ n: 1, branch: ITER1 }, { n: 2, branch: ITER2 }]);
		assert.deepEqual([h.remoteTip(ITER1), h.remoteTip(EFFORT), sh(o.main, "rev-parse", "HEAD")], [before.iter, before.effort, before.local], "a dry run pushes and moves nothing");
		assert.ok(!existsSync(pendingFile(o.main)));

		// 1-3: the iteration takes main and is pushed plainly; the effort's branch fast-forwards to it; the lease push printed.
		const run = await runCommand("push", { "close-iteration": true }, env);
		const steps = run.steps as Record<string, any>[];
		const tip = sh(o.main, "rev-parse", "HEAD");
		assert.equal(sh(o.main, "log", "-1", "--format=%s", tip), `Merge main into ${ITER1}`);
		assert.deepEqual([h.remoteTip(ITER1), h.remoteTip(EFFORT)], [tip, tip], "the iteration and the effort's branch are both at the merged tip");
		assert.deepEqual([steps[0]!.pushed, steps[1]!.pushed], [true, true]);
		const compact = steps.find((s) => s.step === "compact")!;
		assert.deepEqual(compact.feats.map((f: { subject: string }) => f.subject), ["feat(alpha): mint the alpha effort", "feat(chat.x): threads", "katy: say how an iteration closes", "root(alpha): state of iteration 1"]);
		const command = String(run.command);
		assert.match(command, new RegExp(`^git -C \\S+ push --force-with-lease=${EFFORT.replace(/\//g, "\\/")}:${tip} origin [0-9a-f]{40}:refs\\/heads\\/${EFFORT.replace(/\//g, "\\/")}$`));
		assert.deepEqual(readPending(o.main)?.iteration, { n: 1, branch: ITER1 });

		runPrinted(command);
		const compacted = h.remoteTip(EFFORT);
		assert.deepEqual(sh(o.main, "log", "--format=%s", `origin/main..${compacted}`).split("\n"), ["root(alpha): state of iteration 1", "katy: say how an iteration closes", "feat(chat.x): threads", "feat(alpha): mint the alpha effort"], "one commit per feat or root, KATY.md alone in a katy: commit, no merge or bookkeeping");
		assert.equal(sh(o.main, "show", "--format=", "--name-only", `${compacted}~1`), "KATY.md", "the katy: commit touches KATY.md alone");
		assert.equal(sh(o.main, "rev-parse", `${compacted}~4`), sh(o.main, "rev-parse", "origin/main"), "on main's tip");
		assert.equal(h.remoteTip(ITER1), tip, "the iteration itself is never force-pushed");

		// 4: once pushed, the PR is described, titled mechanically.
		const described = await runCommand("push", { "close-iteration": true }, env);
		assert.equal(described.step, "described");
		assert.equal(h.host.prs[0]!.title, "Alpha: iteration 1");
		assert.equal(h.host.prs[0]!.branch, EFFORT);
		assert.equal(readPending(o.main)?.phase, "merge");

		// Not merged yet: it waits, cutting nothing.
		const waiting = await runCommand("push", { "close-iteration": true }, env);
		assert.equal(waiting.step, "waiting");
		assert.equal(h.remoteTip(ITER2), "");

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
		assert.deepEqual(tsteps.find((s) => s.step === "compact")!.feats.map((f: { subject: string }) => f.subject), ["root(alpha): start iteration 2", "feat(state.x): the ref"]);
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
