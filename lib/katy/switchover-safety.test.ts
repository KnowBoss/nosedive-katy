import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "./commands.ts";
import { createEffort, markerFile, readMarker, switchingFile, takeSwitching, watchEffort } from "./efforts.ts";
const deadPid = async () => {
	const dead = spawn(process.execPath, ["-e", ""]);
	await new Promise((r) => dead.on("exit", r));
	return dead.pid!;
};
import { findHero } from "./hero.ts";
import { serveRpc } from "./rpc.ts";
import { logSwitchIssue, planSwitch, prepareSwitch } from "./switchover.ts";
import { startApp } from "./test-hero.ts";
import { commit, HERO_ID, sh, team } from "./test-team.ts";

// The second moot of katy#39: a failure after the checkout moved, a switch whose rpc dies, notes the guard dropped, a
// stalled fetch holding the lock, and the nits. Every remote is a temp bare repo.

type Item = { kind: string; text?: string; thread?: string; data?: Record<string, string> };
const items = async (cwd: string) => ((await runCommand("thread", {}, { cwd })) as { items: Item[] }).items;
const said = async (cwd: string, thread: unknown) => (await items(cwd)).filter((i) => i.thread === thread && i.kind === "message").map((i) => i.text!);
const failed = (params: Record<string, unknown>, env: { cwd: string; env?: NodeJS.ProcessEnv }) =>
	runCommand("effort-switch", params, env).then(
		(r) => assert.fail(`expected a failed switch: ${JSON.stringify(r).slice(0, 300)}`),
		(e: { code?: string; details?: Record<string, any> }) => (assert.ok(e.details, String(e.code)), e.details as Record<string, any>),
	);
/** A remote whose upload-pack sleeps `seconds` first (this temp repo's config only): a stalled fetch. */
function slowFetch(main: string, seconds: number) {
	const script = join(mkdtempSync(join(tmpdir(), "katy-slow-")), "upload-pack.sh");
	writeFileSync(script, `#!/bin/sh\nsleep ${seconds}\nexec git-upload-pack "$@"\n`);
	chmodSync(script, 0o755);
	sh(main, "config", "remote.origin.uploadpack", script);
}
/** b pushes a commit adding `file` to alpha's branch; a's local alpha is now behind. */
async function behind(t: ReturnType<typeof team>, file: string) {
	const [a, b] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
	await createEffort(a, "alpha", { iterations: false });
	sh(b.main, "fetch", "-q", "origin");
	sh(b.main, "switch", "-q", "-c", "alpha", "--track", "origin/nosedive/effort/alpha");
	commit(b.main, "adds a file", { [file]: "theirs\n" });
	sh(b.main, "push", "-q", "origin", "alpha:nosedive/effort/alpha");
	return { a, b };
}

test("an untracked file in the fast-forward's way fails the switch before anything moves; the UI never sees alpha", async () => {
	const t = team(2);
	try {
		const { a } = await behind(t, "x.txt");
		writeFileSync(join(a.main, "x.txt"), "mine, untracked\n");
		const alphaBefore = sh(a.main, "rev-parse", "alpha");
		const events: unknown[] = [];
		const stop = watchEffort(a.main, (e) => events.push(e), 100);
		await new Promise((r) => setTimeout(r, 300));
		const r = await failed({ to: "alpha", pilot: "test-pilot" }, { cwd: a.main });
		await new Promise((r) => setTimeout(r, 400));
		stop();
		assert.deepEqual([r.code, sh(a.main, "branch", "--show-current"), readMarker(a.main)], ["untracked", "main", null]);
		assert.deepEqual(events, [], "no effort event: HEAD never moved");
		assert.equal((await runCommand("efforts", {}, { cwd: a.main })).effort, null);
		assert.equal(readFileSync(join(a.main, "x.txt"), "utf8"), "mine, untracked\n", "never overwritten");
		assert.equal(sh(a.main, "rev-parse", "alpha"), alphaBefore, "the branch's ref is back where it was: nothing moved");
		const text = (await said(a.main, r.thread))[1]!;
		assert.match(text, /Nothing moved: you're still on the hero/);
		assert.match(text, /Untracked files in the way: `x\.txt`/);
	} finally {
		t.done();
	}
});

test("a failure after the checkout moved switches it back, and the brain with it; the app stays on main", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		// The marker can't be written (a directory in its place): the last step fails, after the switch.
		mkdirSync(markerFile(o.main), { recursive: true });
		const brain = join(o.main, ".nosedive", "local", "BRAIN.md");
		const r = await failed({ to: "alpha", pilot: "test-pilot" }, { cwd: o.main });
		assert.equal(sh(o.main, "branch", "--show-current"), "main");
		const text = (await said(o.main, r.thread))[1]!;
		assert.match(text, /I switched it back to `main`, so you're still on the hero/);
		assert.ok(existsSync(brain), "BRAIN.md is there");
		assert.doesNotMatch(readFileSync(brain, "utf8"), /effort alpha/, "BRAIN.md is main mode's again");
	} finally {
		t.done();
	}
});

test("when switching back fails too, the failure says exactly where HEAD is", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		mkdirSync(markerFile(o.main), { recursive: true });
		const doc = sh(o.main, "ls-tree", "-r", "--name-only", "alpha", "efforts").split("\n").find((f) => f.endsWith(".md"))!;
		const onMain = sh(o.main, "ls-tree", "-r", "--name-only", "main", "efforts").split("\n").includes(doc);
		const plan = await planSwitch(o, "alpha");
		const held = takeSwitching(o.main, "alpha", { fromBranch: "main" });
		const outcome = await prepareSwitch(findHero(o.main), plan, {
			// Mid-switch, an edit to a file main doesn't have (or has otherwise): git won't carry it back.
			save: async () => {
				writeFileSync(join(o.main, onMain ? "kb/stray-but-tracked.md" : doc), "edited mid-switch\n");
				if (onMain) {
					sh(o.main, "add", "kb/stray-but-tracked.md");
					sh(o.main, "commit", "-q", "-m", "only on alpha");
					writeFileSync(join(o.main, "kb/stray-but-tracked.md"), "and edited\n");
				}
				return {};
			},
		}).finally(() => held.release());
		assert.equal(outcome.state, "failed");
		assert.equal(sh(o.main, "branch", "--show-current"), "alpha");
		assert.match(outcome.text, /I couldn't switch back \(.*\): HEAD is on `alpha` \([0-9a-f]+\), not where it was \(`main`\)/);
		assert.match(outcome.text, /The checkout moved and I couldn't switch it back: HEAD is on `alpha`/);
	} finally {
		t.done();
	}
});

test("while a switch is in flight, katy:efforts answers where it started, and says which switch is running", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const plan = await planSwitch(o, "alpha");
		const held = takeSwitching(o.main, "alpha", { fromBranch: "main" });
		let mid: Record<string, unknown> = {};
		const outcome = await prepareSwitch(findHero(o.main), plan, {
			save: async () => {
				mid = await runCommand("efforts", {}, { cwd: o.main });
				return {};
			},
		}).finally(() => held.release());
		assert.equal(outcome.state, "ready");
		assert.deepEqual([mid.mode, mid.effort, mid.branch, (mid.switching as { to: string }).to], ["hero", null, "main", "alpha"]);
		const after = await runCommand("efforts", {}, { cwd: o.main });
		assert.deepEqual([after.effort, after.switching], ["alpha", null]);
	} finally {
		t.done();
	}
});

test("a stalled fetch fails at the switch's git deadline; the switch goes on with what is local and releases its lock", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		slowFetch(o.main, 30);
		const began = Date.now();
		const r = await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: o.main, env: { ...process.env, KATY_SWITCH_GIT_TIMEOUT_MS: "400" } });
		assert.ok(Date.now() - began < 15_000, `took ${Date.now() - began} ms`);
		assert.equal(r.state, "ready");
		assert.ok((r.fix as string[]).some((f) => /Couldn't fetch `main` from origin \(git timed out after 400 ms\)/.test(f)), JSON.stringify(r.fix));
		assert.equal(existsSync(switchingFile(o.main)), false, "the lock is released");
	} finally {
		t.done();
	}
});

test("already on the effort, behind, with an edit in the way: ready, not fast-forwarded, the file named", async () => {
	const t = team(2);
	try {
		const { a, b } = await behind(t, "y.txt");
		sh(a.main, "switch", "-q", "alpha");
		commit(b.main, "changes y", { "y.txt": "theirs again\n" });
		sh(b.main, "push", "-q", "origin", "alpha:nosedive/effort/alpha");
		sh(a.main, "pull", "-q", "--ff-only");
		commit(b.main, "and again", { "y.txt": "third\n" });
		sh(b.main, "push", "-q", "origin", "alpha:nosedive/effort/alpha");
		writeFileSync(join(a.main, "y.txt"), "mine\n");
		const r = await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: a.main });
		assert.equal(r.state, "ready");
		assert.ok((r.fix as string[]).some((f) => /`alpha` is 1 commit behind its upstream; I didn't fast-forward it \(uncommitted changes in `y\.txt`\)/.test(f)), JSON.stringify(r.fix));
		assert.equal(readFileSync(join(a.main, "y.txt"), "utf8"), "mine\n");
	} finally {
		t.done();
	}
});

test("a state save that kept nothing says so, not 'saved locally only'", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const plan = await planSwitch(o, "alpha");
		const held = takeSwitching(o.main, "alpha", { fromBranch: "main" });
		const outcome = await prepareSwitch(findHero(o.main), plan, { save: async () => ({ commit: null, pushed: false, refused: true, error: "a hook said no" }) }).finally(() => held.release());
		assert.ok(outcome.fix.some((f) => /Your state wasn't saved \(a hook said no\)/.test(f)), JSON.stringify(outcome.fix));
		assert.ok(!outcome.fix.some((f) => /saved locally only/.test(f)));
	} finally {
		t.done();
	}
});

test("claimed katy: the switch's own notes survive brij going away mid-switch (no guard drops them)", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: o.main });
		const app = startApp(o.main);
		slowFetch(o.main, 2);
		const input = new PassThrough();
		const output = new PassThrough();
		const lines: Record<string, any>[] = [];
		let buffer = "";
		output.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			const parts = buffer.split("\n");
			buffer = parts.pop()!;
			for (const part of parts) if (part) lines.push(JSON.parse(part));
		});
		const hold = setInterval(() => undefined, 1_000);
		const done = serveRpc(input, output, { cwd: o.main }, { app: "brij" });
		while (!lines.some((l) => l.event === "ready")) await new Promise((r) => setTimeout(r, 20));
		input.write(`${JSON.stringify({ id: 1, method: "effort-switch", params: { to: "alpha", pilot: "test-pilot", via: "brij" } })}\n`);
		while (!lines.some((l) => l.event === "effort-switch")) await new Promise((r) => setTimeout(r, 20));
		rmSync(app, { force: true }); // brij stopped: no running app holds the rpc now
		const deadline = Date.now() + 20_000;
		while (!lines.some((l) => l.event === "effort-switch" && l.state !== "preparing") && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
		input.end();
		await done;
		clearInterval(hold);
		const thread = lines.find((l) => l.id === 1)!.result.thread;
		const notes = await said(o.main, thread);
		assert.equal(notes.length, 2, JSON.stringify(notes));
		assert.match(notes[1]!, /^Ready:/);
		assert.deepEqual((await items(o.main)).filter((i) => i.kind === "effort" && i.thread === thread).map((i) => i.data!.state), ["preparing", "ready"]);
	} finally {
		t.done();
	}
});

test("what a switch couldn't write is listed by katy:status for a day, whoever asks (never consumed)", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		logSwitchIssue(o.main, { thread: "t1", to: "alpha", what: "katy's ready message", error: "disk full" });
		const first = await runCommand("status", {}, { cwd: o.main });
		assert.deepEqual((first.switchIssues as { what: string; error: string }[]).map((i) => [i.what, i.error]), [["katy's ready message", "disk full"]]);
		assert.equal(((await runCommand("status", {}, { cwd: o.main })).switchIssues as unknown[]).length, 1, "a second status still lists it");
	} finally {
		t.done();
	}
});

test("a switch whose rpc died mid-way: katy:status reports it; the next effort-switch says so in its thread and switches back", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const thread = (await runCommand("effort-switch", { to: "main", pilot: "test-pilot" }, { cwd: o.main })).thread as string;
		// A dead rpc's record: it had moved HEAD to alpha and never wrote the marker.
		sh(o.main, "switch", "-q", "alpha");
		const dead = spawn(process.execPath, ["-e", ""]);
		await new Promise((r) => dead.on("exit", r));
		mkdirSync(dirname(switchingFile(o.main)), { recursive: true });
		writeFileSync(switchingFile(o.main), JSON.stringify({ pid: dead.pid, to: "alpha", since: new Date().toISOString(), thread, fromBranch: "main", fromEffort: "main" }));
		const st = await runCommand("status", {}, { cwd: o.main });
		assert.deepEqual([(st.staleSwitch as { to: string }).to, sh(o.main, "branch", "--show-current"), existsSync(switchingFile(o.main))], ["alpha", "alpha", true], "status only reports");
		await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: o.main }).catch(() => undefined);
		assert.equal(existsSync(switchingFile(o.main)), false);
		const notes = await said(o.main, thread);
		assert.match(notes.at(-1)!, /^I stopped before the switch to the alpha effort finished: katy:rpc ended mid-switch .* I switched it back to `main`/);
		assert.equal((await items(o.main)).filter((i) => i.kind === "effort" && i.thread === thread).at(-1)!.data!.code, "stopped");
	} finally {
		t.done();
	}
});

test("a SIGTERM to katy:rpc mid-switch (brij stopping) lets the switch finish, then the rpc exits", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		slowFetch(o.main, 2);
		const main = fileURLToPath(new URL("./rpc-main.ts", import.meta.url));
		const proc = spawn(process.execPath, [main], { cwd: o.main, stdio: ["pipe", "pipe", "pipe"] });
		const lines: Record<string, any>[] = [];
		let buffer = "";
		proc.stdout!.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			const parts = buffer.split("\n");
			buffer = parts.pop()!;
			for (const part of parts) if (part) lines.push(JSON.parse(part));
		});
		const exited = new Promise<number | null>((r) => proc.on("exit", (code, signal) => r(signal ? -1 : code)));
		while (!lines.some((l) => l.event === "ready")) await new Promise((r) => setTimeout(r, 20));
		proc.stdin!.write(`${JSON.stringify({ id: 1, method: "effort-switch", params: { to: "alpha", pilot: "test-pilot" } })}\n`);
		while (!lines.some((l) => l.event === "effort-switch")) await new Promise((r) => setTimeout(r, 20));
		proc.stdin!.end();
		proc.kill("SIGTERM");
		await exited;
		assert.equal(lines.find((l) => l.event === "effort-switch" && l.state !== "preparing")?.state, "ready", JSON.stringify(lines.filter((l) => l.event)));
		assert.deepEqual([sh(o.main, "branch", "--show-current"), readMarker(o.main)?.effort, existsSync(switchingFile(o.main))], ["alpha", "alpha", false]);
	} finally {
		t.done();
	}
});

test("a dead switch's record never undoes the pilot's own moves: HEAD elsewhere (or long ago) is left, and said", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const thread = (await runCommand("effort-switch", { to: "main", pilot: "test-pilot" }, { cwd: o.main })).thread as string;
		writeFileSync(switchingFile(o.main), JSON.stringify({ pid: await deadPid(), to: "alpha", since: new Date().toISOString(), thread, fromBranch: "main", fromEffort: "main" }));
		sh(o.main, "switch", "-q", "-c", "my-work");
		commit(o.main, "the pilot's own work");
		await runCommand("status", {}, { cwd: o.main });
		assert.equal(sh(o.main, "branch", "--show-current"), "my-work", "status moves nothing");
		await runCommand("effort-switch", { to: "main", pilot: "test-pilot" }, { cwd: o.main }).catch(() => undefined);
		const notes = await said(o.main, thread);
		assert.match(notes.find((n) => n.startsWith("I stopped before"))!, /I didn't switch the checkout back \(HEAD is on `my-work`/);
		// And a record from long ago, HEAD on its target: left too.
		sh(o.main, "switch", "-q", "alpha");
		writeFileSync(switchingFile(o.main), JSON.stringify({ pid: await deadPid(), to: "alpha", since: "2026-11-01T00:00:00.000Z", thread, fromBranch: "main", fromEffort: "main" }));
		await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: o.main }).catch(() => undefined);
		assert.equal(sh(o.main, "branch", "--show-current"), "alpha");
	} finally {
		t.done();
	}
});

test("a switching record older than SWITCH_MAX_MS is stale whatever its pid (a pid reused after a reboot)", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		mkdirSync(dirname(switchingFile(o.main)), { recursive: true });
		writeFileSync(switchingFile(o.main), JSON.stringify({ pid: process.pid, to: "alpha", since: "2026-11-01T00:00:00.000Z", fromBranch: "old-branch" }));
		const e = await runCommand("efforts", {}, { cwd: o.main });
		assert.deepEqual([e.branch, e.switching], ["main", null]);
		const r = await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: o.main });
		assert.equal(r.state, "ready");
	} finally {
		t.done();
	}
});

test("brij exiting mid-switch (its end of the pipe closed, then SIGTERM): the switch still finishes and says ready", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		slowFetch(o.main, 2);
		const main = fileURLToPath(new URL("./rpc-main.ts", import.meta.url));
		const proc = spawn(process.execPath, [main], { cwd: o.main, stdio: ["pipe", "pipe", "pipe"] });
		const lines: Record<string, any>[] = [];
		let buffer = "";
		proc.stdout!.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			const parts = buffer.split("\n");
			buffer = parts.pop()!;
			for (const part of parts) if (part) lines.push(JSON.parse(part));
		});
		const exited = new Promise((r) => proc.on("exit", r));
		while (!lines.some((l) => l.event === "ready")) await new Promise((r) => setTimeout(r, 20));
		proc.stdin!.write(`${JSON.stringify({ id: 1, method: "effort-switch", params: { to: "alpha", pilot: "test-pilot" } })}\n`);
		while (!lines.some((l) => l.event === "effort-switch")) await new Promise((r) => setTimeout(r, 20));
		const thread = lines.find((l) => l.event === "effort-switch")!.thread;
		proc.stdout!.destroy(); // brij is gone: every later write hits a closed pipe
		proc.stdin!.end();
		proc.kill("SIGTERM");
		await exited;
		assert.deepEqual([sh(o.main, "branch", "--show-current"), readMarker(o.main)?.effort, existsSync(switchingFile(o.main))], ["alpha", "alpha", false]);
		assert.match((await said(o.main, thread)).at(-1)!, /^Ready:/);
		assert.equal((await items(o.main)).filter((i) => i.kind === "effort" && i.thread === thread).at(-1)!.data!.state, "ready");
	} finally {
		t.done();
	}
});

test("a target branch checked out in another worktree is refused before anything moves, its ref included", async () => {
	const t = team(2);
	try {
		const { a } = await behind(t, "z.txt");
		const wt = join(mkdtempSync(join(tmpdir(), "katy-wt-")), "wt");
		sh(a.main, "worktree", "add", "-q", wt, "alpha");
		const before = sh(a.main, "rev-parse", "alpha");
		const r = await failed({ to: "alpha", pilot: "test-pilot" }, { cwd: a.main });
		assert.equal(r.code, "worktree");
		assert.doesNotMatch(r.error, /can't switch to alpha: can't switch/);
		assert.deepEqual([sh(a.main, "rev-parse", "alpha"), sh(wt, "status", "--porcelain"), sh(a.main, "branch", "--show-current")], [before, "", "main"]);
	} finally {
		t.done();
	}
});

test("a switch refused for a dirty tree leaves the git config alone (nosedive.hero is set only once the checkout may move)", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		writeFileSync(join(o.main, "kb", `${HERO_ID}.md`), "changed\n");
		const r = await failed({ to: "alpha", pilot: "test-pilot" }, { cwd: o.main });
		assert.equal(r.code, "dirty");
		assert.throws(() => sh(o.main, "config", "--local", "--get", "nosedive.hero"), "unset");
	} finally {
		t.done();
	}
});

test("a dead switch is reaped before the next one plans: its from is where the checkout really is, and the brains stay apart", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		await createEffort(o, "beta");
		writeFileSync(join(o.main, ".nosedive", "local", "BRAIN.md"), "# main mode's brain\n");
		const thread = (await runCommand("effort-switch", { to: "main", pilot: "test-pilot" }, { cwd: o.main })).thread as string;
		sh(o.main, "switch", "-q", "alpha");
		writeFileSync(switchingFile(o.main), JSON.stringify({ pid: await deadPid(), to: "alpha", since: new Date().toISOString(), thread, fromBranch: "main", fromEffort: "main" }));
		const r = await runCommand("effort-switch", { to: "beta", pilot: "test-pilot" }, { cwd: o.main });
		assert.deepEqual([r.state, r.from], ["ready", "hero"]);
		const kept = join(o.main, ".nosedive", "local", "katy", "efforts", "alpha", "BRAIN.md");
		assert.ok(!existsSync(kept) || !/main mode's brain/.test(readFileSync(kept, "utf8")), "main mode's brain isn't filed under alpha");
	} finally {
		t.done();
	}
});

test("a failure after the thread opens still ends it: a failed note and outcome, never stuck at preparing", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		// The request's own writes pass the gate once (the request item), then it refuses (the thread's tag).
		let gated = 0;
		const gate = async () => {
			if (++gated >= 2) throw new Error("the guard said no mid-way");
		};
		await assert.rejects(runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: o.main, gate }), /the guard said no mid-way/);
		const all = await items(o.main);
		const thread = all.find((i) => i.kind === "effort" && i.data?.state === "preparing")!.thread;
		assert.ok(thread, "the thread opened");
		assert.match((await said(o.main, thread)).at(-1)!, /^I couldn't start preparing your environment for the alpha effort: the guard said no mid-way\. Nothing moved/);
		assert.equal(all.filter((i) => i.kind === "effort" && i.thread === thread).at(-1)!.data!.state, "failed");
		assert.deepEqual([sh(o.main, "branch", "--show-current"), existsSync(switchingFile(o.main))], ["main", false]);
	} finally {
		t.done();
	}
});

test("the first switch on a machine with no local branch never fetches without the deadline", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
		await createEffort(a, "alpha");
		sh(b.main, "fetch", "-q", "origin");
		slowFetch(b.main, 12);
		const began = Date.now();
		await runCommand("effort-switch", { to: "alpha", pilot: "test-pilot" }, { cwd: b.main, env: { ...process.env, KATY_SWITCH_GIT_TIMEOUT_MS: "400" } }).catch(() => undefined);
		assert.ok(Date.now() - began < 8_000, `took ${Date.now() - began} ms`);
		assert.equal(existsSync(switchingFile(b.main)), false);
	} finally {
		t.done();
	}
});

test("a switch whose lock was taken over stops before it moves the checkout or writes the marker", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		const plan = await planSwitch(o, "alpha");
		const outcome = await prepareSwitch(findHero(o.main), plan, { lock: { ours: () => false } });
		assert.deepEqual([outcome.state, outcome.code, sh(o.main, "branch", "--show-current"), readMarker(o.main)], ["failed", "taken-over", "main", null]);
	} finally {
		t.done();
	}
});

test("Ctrl-C on brij (SIGINT to the group, then brij's own SIGTERM after stdin ends): the switch still finishes", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		slowFetch(o.main, 3);
		const main = fileURLToPath(new URL("./rpc-main.ts", import.meta.url));
		const proc = spawn(process.execPath, [main], { cwd: o.main, stdio: ["pipe", "pipe", "pipe"] });
		const lines: Record<string, any>[] = [];
		let buffer = "";
		proc.stdout!.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			const parts = buffer.split("\n");
			buffer = parts.pop()!;
			for (const part of parts) if (part) lines.push(JSON.parse(part));
		});
		const exited = new Promise((r) => proc.on("exit", r));
		while (!lines.some((l) => l.event === "ready")) await new Promise((r) => setTimeout(r, 20));
		proc.stdin!.write(`${JSON.stringify({ id: 1, method: "effort-switch", params: { to: "alpha", pilot: "test-pilot" } })}\n`);
		while (!lines.some((l) => l.event === "effort-switch")) await new Promise((r) => setTimeout(r, 20));
		proc.kill("SIGINT");
		proc.stdin!.end();
		await new Promise((r) => setTimeout(r, 2_000));
		proc.kill("SIGTERM");
		await exited;
		assert.equal(lines.filter((l) => l.event === "effort-switch").at(-1)?.state, "ready", JSON.stringify(lines.filter((l) => l.event === "effort-switch")));
		assert.deepEqual([sh(o.main, "branch", "--show-current"), readMarker(o.main)?.effort, existsSync(switchingFile(o.main))], ["alpha", "alpha", false]);
	} finally {
		t.done();
	}
});

test("a dirty tree refused leaves origin/HEAD alone too (set only once the checkout may move)", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		sh(o.main, "remote", "set-head", "origin", "--delete");
		writeFileSync(join(o.main, "kb", `${HERO_ID}.md`), "changed\n");
		const r = await failed({ to: "alpha", pilot: "test-pilot" }, { cwd: o.main });
		assert.equal(r.code, "dirty");
		assert.throws(() => sh(o.main, "symbolic-ref", "-q", "refs/remotes/origin/HEAD"));
	} finally {
		t.done();
	}
});

test("a refused switch puts back a local branch it repointed (and its tracking), or removes one it made", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
		await createEffort(a, "alpha", { iterations: false });
		sh(a.main, "switch", "-q", "alpha");
		commit(a.main, "adds x", { "x.txt": "theirs\n" });
		sh(a.main, "push", "-q", "origin", "alpha:nosedive/effort/alpha");
		sh(a.main, "switch", "-q", "main");
		sh(b.main, "fetch", "-q", "origin");
		writeFileSync(join(b.main, "x.txt"), "mine, untracked\n");
		// First switch on b: no local alpha. Refused: none is left behind.
		const first = await failed({ to: "alpha", pilot: "test-pilot" }, { cwd: b.main });
		assert.equal(first.code, "untracked");
		assert.throws(() => sh(b.main, "rev-parse", "-q", "--verify", "refs/heads/alpha"), "no alpha branch left");
		assert.throws(() => sh(b.main, "config", "--get", "branch.alpha.merge"));
		// A local alpha of the pilot's, tracking main: refused, it stays as it was.
		sh(b.main, "branch", "-q", "--track", "alpha", "origin/main");
		const before = [sh(b.main, "rev-parse", "alpha"), sh(b.main, "config", "--get", "branch.alpha.merge")];
		const second = await failed({ to: "alpha", pilot: "test-pilot" }, { cwd: b.main });
		assert.equal(second.code, "untracked");
		assert.deepEqual([sh(b.main, "rev-parse", "alpha"), sh(b.main, "config", "--get", "branch.alpha.merge")], before);
		assert.match((await said(b.main, second.thread)).at(-1)!, /Nothing moved: you're still on the hero/);
	} finally {
		t.done();
	}
});

test("a refused switch from a split home leaves its push refspecs as they were (the pilot's push still works)", async () => {
	const t = team(2);
	try {
		const [a, b] = t.machines as [typeof t.machines[0], typeof t.machines[0]];
		await createEffort(a, "alpha", { iterations: false });
		sh(a.main, "switch", "-q", "alpha");
		commit(a.main, "adds x", { "x.txt": "theirs\n" });
		sh(a.main, "push", "-q", "origin", "alpha:nosedive/effort/alpha");
		sh(a.main, "switch", "-q", "main");
		sh(b.main, "fetch", "-q", "origin");
		sh(b.main, "switch", "-q", "-c", "home");
		sh(b.main, "config", "branch.home.pushRemote", "origin");
		sh(b.main, "config", "--add", "remote.origin.push", "refs/heads/home:refs/heads/nosedive/pilot/test-pilot");
		sh(b.main, "branch", "--set-upstream-to", "origin/main", "home");
		const before = sh(b.main, "config", "--get-all", "remote.origin.push");
		writeFileSync(join(b.main, "x.txt"), "mine, untracked\n");
		const r = await failed({ to: "alpha", pilot: "test-pilot" }, { cwd: b.main });
		assert.equal(r.code, "untracked");
		assert.equal(sh(b.main, "config", "--get-all", "remote.origin.push"), before);
		sh(b.main, "push", "-q", "--dry-run", "origin");
	} finally {
		t.done();
	}
});

test("a failed switch never undoes the pilot's own move meanwhile; a tree they dirtied meanwhile is the dirty-tree flow", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		await createEffort(o, "alpha");
		sh(o.main, "branch", "-q", "other");
		slowFetch(o.main, 3);
		const p = failed({ to: "alpha", pilot: "test-pilot" }, { cwd: o.main });
		await new Promise((r) => setTimeout(r, 1_500));
		sh(o.main, "switch", "-q", "other");
		writeFileSync(join(o.main, "kb", `${HERO_ID}.md`), "the pilot's own edit\n");
		const r = await p;
		assert.equal(r.code, "dirty");
		assert.ok((r.fix as string[]).some((f) => new RegExp(`kb/${HERO_ID}\\.md`).test(f)), JSON.stringify(r.fix));
		assert.deepEqual([sh(o.main, "branch", "--show-current"), readFileSync(join(o.main, "kb", `${HERO_ID}.md`), "utf8")], ["other", "the pilot's own edit\n"]);
		assert.match((await said(o.main, r.thread)).at(-1)!, /I moved nothing: HEAD is on `other`/);
	} finally {
		t.done();
	}
});
