import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { catFileBatch } from "./catfile.ts";
import { GIT_READ_TIMEOUT_MS, gitDeadline, withGitTimeout } from "./gitx.ts";
import { configMap, configUnread, findHero, gitAsync, gitBin, gitSlots, GIT_ASYNC_TIMEOUT_MS, GIT_CONCURRENCY, scopedConfigMaps, sharedReads } from "./hero.ts";
import { trackSpawns } from "./perf.ts";
import { assign, assignments, assignmentsAsync, externalFile, rosterView, rosterViewAsync, unplacedAsync, withStarted, worktreeAgent } from "./roster.ts";
import { serveRpc } from "./rpc.ts";
import { parseWorktrees, readWorktrees, worktrees } from "./status.ts";
import { makeHero, rosterHero, tempDir } from "./test-hero.ts";

// The rpc's status and agents read the hero's worktrees with async git, in parallel, one config call per worktree in
// place of one per key. These tests hold the new reads to what the old per-key, synchronous ones gave, and show the
// rpc answering other calls while a slow status or agents runs.

const FEAT = "01a24214-0000-7000-8000-0000000000f5";
const DIVE = "01a24214-0000-7000-8000-0000000000d1";

const sh = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });

/** The old reads, one synchronous git call per key, as status.ts and roster.ts made them before. */
const old = {
	get: (dir: string, ...args: string[]) => {
		const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
		return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
	},
	worktrees(dir: string) {
		const main = dir.replace(/\\/g, "/").toLowerCase();
		return parseWorktrees(old.get(dir, "worktree", "list", "--porcelain").out)
			.filter(({ path }) => path.replace(/\\/g, "/").toLowerCase() !== main)
			.map(({ path, head, branch }) => {
				const exists = existsSync(path);
				const config = (key: string) => (exists ? old.get(path, "config", "--get", key).out || null : null);
				return { feat: config("nosedive.feat") ?? config("nosedive.helm.feat"), dive: config("nosedive.dive"), agent: config("nosedive.agent"), dirty: exists ? old.get(path, "status", "--porcelain").out.length > 0 : false, path, branch, head };
			});
	},
	agent(dir: string) {
		const get = (key: string) => {
			const r = old.get(dir, "config", "--worktree", "--get", key);
			return r.ok ? r.out || null : null;
		};
		const agent = get("nosedive.agent");
		return { agent, feat: get("nosedive.feat"), dive: get("nosedive.dive"), since: agent ? get("nosedive.agentSince") : null, pr: get("nosedive.pr") };
	},
};

/**
 * A hero with per-worktree config on and worktrees whose config covers the cases a one-call read must match: an agent
 * with its time, feat, dive and PR; a feat only through `nosedive.helm.feat`; repo-level and per-worktree values; a key
 * set twice (the last wins); a key with no value; a section written in capitals; a dirty one; one whose directory is
 * gone; and a work tree outside the hero.
 */
function fixture() {
	const dir = makeHero();
	sh(dir, "config", "extensions.worktreeConfig", "true");
	sh(dir, "config", "nosedive.dive", DIVE); // repo level: status reads it in every worktree, the roster never
	const tree = (name: string) => {
		const path = join(dir, ".nosedive", "local", "feats", name);
		sh(dir, "worktree", "add", "-q", "-b", name, path);
		return path;
	};
	const placed = tree("placed");
	const helm = tree("helm");
	const twice = tree("twice");
	const odd = tree("odd");
	const dirty = tree("dirty");
	const gone = tree("gone");
	tree("plain");
	const hero = findHero(dir, {});
	writeFileSync(join(hero.local, "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart, nell-wynn]\n");
	assign(hero, "ada-voss", placed, { feat: FEAT, dive: DIVE, pr: "https://example.com/pr/1" });
	sh(helm, "config", "--worktree", "nosedive.helm.feat", FEAT);
	sh(twice, "config", "--worktree", "--add", "nosedive.agent", "milo-hart");
	sh(twice, "config", "--worktree", "--add", "nosedive.agent", "nell-wynn");
	sh(twice, "config", "--worktree", "nosedive.agentSince", "2026-01-02T03:04:05.000Z");
	// A section in capitals and a key with no value, written as a person might.
	appendFileSync(sh(odd, "rev-parse", "--path-format=absolute", "--git-path", "config.worktree").stdout.trim(),"[NoseDive]\n\tFeat = " + FEAT + "\n\tdive\n");
	writeFileSync(join(dirty, "new.txt"), "x");
	rmSync(gone, { recursive: true, force: true });
	// A work tree outside the hero, recorded in agents.json.
	const outside = tempDir("katy-outside-");
	sh(outside, "init", "-q", "-b", "side");
	sh(outside, "remote", "add", "origin", "https://example.com/side.git");
	mkdirSync(join(hero.local, "katy"), { recursive: true });
	writeFileSync(externalFile(hero), JSON.stringify({ worktrees: [
		{ path: outside, agent: "nell-wynn", repo: null, branch: null, pr: null, feat: null, dive: null, since: "2026-01-01T00:00:00.000Z" },
		{ path: join(outside, "missing"), agent: "x-y", repo: "https://example.com/r.git", branch: "kept", pr: null, feat: null, dive: null, since: "2026-01-01T00:00:00.000Z" },
	] }));
	return { dir, hero, placed, helm, twice, odd, dirty, gone, outside };
}

test("configMap: each key's last value, section and name lowercased, a subsection kept, a valueless key empty", () => {
	const map = configMap("nosedive.agent\none\0nosedive.agent\ntwo\0nosedive.Helm.feat\nx\0nosedive.dive\0");
	assert.deepEqual([...map], [["nosedive.agent", "two"], ["nosedive.Helm.feat", "x"], ["nosedive.dive", ""]]);
	assert.deepEqual([...configMap("")], []);
});

test("scopedConfigMaps: every scope's keys as configMap reads them, and the worktree file's own alone", () => {
	const own = (origin: string) => origin === "file:/wt/config.worktree";
	const z = "global\0file:/home/.gitconfig\0nosedive.agent\none\0local\0file:/repo/config\0nosedive.Helm.feat\nx\0worktree\0file:/wt/config.worktree\0nosedive.agent\ntwo\0worktree\0file:/wt/config.worktree\0nosedive.dive\0worktree\0file:/elsewhere/included\0nosedive.pr\nhttps://example.com/1\0";
	const { config, worktree } = scopedConfigMaps(z, own);
	assert.deepEqual([...config], [["nosedive.agent", "two"], ["nosedive.Helm.feat", "x"], ["nosedive.dive", ""], ["nosedive.pr", "https://example.com/1"]]);
	assert.deepEqual([...worktree], [["nosedive.agent", "two"], ["nosedive.dive", ""]], "a file the worktree config includes isn't the worktree's own, as --worktree never followed includes");
	assert.deepEqual(scopedConfigMaps("", own), { config: new Map(), worktree: new Map() });
});

test("an agent named only in a file the worktree's config includes is not taken as the worktree's: --worktree never followed includes", async () => {
	const { dir, a } = rosterHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	assign(hero, "ada-stone", a);
	assert.equal((await assignmentsAsync(hero)).find((w) => w.path === a)?.agent, "ada-stone");
	// A second worktree whose own config only includes a file naming an agent.
	const b = tempDir("katy-wt-included-");
	rmSync(b, { recursive: true, force: true });
	sh(dir, "worktree", "add", "-q", "--detach", b);
	const included = join(tempDir("katy-included-"), "agent.cfg");
	writeFileSync(included, "[nosedive]\n\tagent = milo-hart\n");
	sh(b, "config", "--worktree", "include.path", included);
	assert.equal(sh(b, "config", "--worktree", "--get", "nosedive.agent").stdout.trim(), "", "git's own --worktree read doesn't follow the include");
	const listed = await assignmentsAsync(hero);
	assert.equal(listed.find((w) => w.path === b)?.agent ?? null, null, JSON.stringify(listed));
	assert.equal(listed.find((w) => w.path === a)?.agent, "ada-stone", "its own file still counts");
});

test("gitBin: the first git on PATH, looked up again when PATH changes", () => {
	const bin = gitBin();
	assert.ok(bin === "git" || (bin.endsWith("git") && existsSync(bin)), bin);
	if (process.platform === "win32") return;
	const dir = tempDir("katy-bin-");
	writeFileSync(join(dir, "git"), "#!/bin/sh\nexit 0\n");
	chmodSync(join(dir, "git"), 0o755);
	assert.equal(gitBin({ PATH: `${dir}:${process.env.PATH}` }), join(dir, "git"));
	assert.equal(gitBin({ PATH: `relative:${dir}` }), join(dir, "git"), "a relative entry is passed over");
	assert.equal(gitBin(), bin, "back to the first");
});

test("gitAsync: git's answer as git() gives it, trimmed, with the raw output too; a failure is not ok; GIT_CONCURRENCY at once", async () => {
	const dir = makeHero();
	const head = await gitAsync(dir, "symbolic-ref", "--short", "-q", "HEAD");
	assert.deepEqual([head.ok, head.out, head.raw], [true, "main", "main\n"]);
	assert.deepEqual(await gitAsync(dir, "config", "--get", "no.such"), { ok: false, out: "", raw: "", exit: 1 }, "a plain failure with its exit code, not a timeout");
	assert.equal(configUnread(await gitAsync(dir, "config", "--get", "no.such")), false, "exit 1: no key, which is known");
	assert.equal(configUnread(await gitAsync(join(dir, "not-a-repo"), "config", "--get", "no.such")), true, "any other failure: unknown");
	// Many at once: GIT_CONCURRENCY run, the rest wait their turn, and all answer.
	const calls = Array.from({ length: GIT_CONCURRENCY * 3 }, () => gitAsync(dir, "rev-parse", "--is-inside-work-tree"));
	assert.deepEqual(gitSlots(), { running: GIT_CONCURRENCY, waiting: GIT_CONCURRENCY * 2 });
	const all = await Promise.all(calls);
	assert.ok(all.every((r) => r.ok && r.out === "true"));
	assert.deepEqual(gitSlots(), { running: 0, waiting: 0 });
});

test("gitAsync: a hung git is killed at the deadline, the call is not ok, and its slot is freed", { skip: process.platform === "win32" ? "a shell git shim" : false }, async () => {
	assert.ok(GIT_ASYNC_TIMEOUT_MS >= 30_000, "a generous deadline outside a scope");
	const dir = makeHero();
	// A git that hangs, its sleep a child of its own: killing the shim leaves the sleep holding the pipes open.
	const shim = tempDir("katy-hung-git-");
	writeFileSync(join(shim, "git"), "#!/bin/sh\nsleep 10\n");
	chmodSync(join(shim, "git"), 0o755);
	const path = process.env.PATH;
	process.env.PATH = `${shim}:${path}`;
	try {
		const started = performance.now();
		// One more than the slots: the last waits, and runs once a hung one is killed.
		const calls = withGitTimeout(300, () => Promise.all(Array.from({ length: GIT_CONCURRENCY + 1 }, () => gitAsync(dir, "status"))));
		assert.deepEqual(gitSlots(), { running: GIT_CONCURRENCY, waiting: 1 });
		const all = await calls;
		const took = performance.now() - started;
		assert.ok(all.every((r) => !r.ok && r.out === "" && r.timedOut), JSON.stringify(all));
		assert.ok(took < 5_000, `killed at the deadline, not when git ended: ${Math.round(took)} ms`);
		assert.deepEqual(gitSlots(), { running: 0, waiting: 0 });
	} finally {
		process.env.PATH = path;
	}
	// The slots serve the next call.
	assert.equal((await gitAsync(dir, "rev-parse", "--is-inside-work-tree")).out, "true");
});

test("status's worktrees and the roster read in one config call each give what the per-key reads gave", async () => {
	const f = fixture();
	// Status: every worktree, its feat (helm's too), dive (the repo's when the worktree sets none), agent and dirt.
	const got = (await worktrees(f.hero)).map(({ context: _c, ...rest }) => rest);
	assert.deepEqual(got, old.worktrees(f.dir), "the same, in git's order");
	const by = Object.fromEntries(got.map((w) => [w.path, w]));
	assert.equal(by[f.helm]!.feat, FEAT);
	assert.equal(by[f.twice]!.agent, "nell-wynn", "the last of two values");
	assert.equal(by[f.odd]!.feat, FEAT, "a section in capitals");
	assert.equal(by[f.odd]!.dive, null, "a key with no value, last, is empty: unset, as --get gives it");
	assert.equal(by[f.dirty]!.dirty, true);
	assert.deepEqual([by[f.gone]!.agent, by[f.gone]!.dirty], [null, false]);
	// Roster: each worktree's own config only (--worktree), the same as the per-key reads, sync and async alike.
	for (const path of [f.placed, f.helm, f.twice, f.odd]) {
		const { pr: _pr, ...agent } = old.agent(path);
		assert.deepEqual(worktreeAgent(path), agent, path);
	}
	const sync = assignments(f.hero);
	const async = await assignmentsAsync(f.hero);
	assert.deepEqual(async, sync);
	for (const a of sync.filter((each) => !each.external && existsSync(each.path))) {
		const want = old.agent(a.path);
		assert.deepEqual({ agent: a.agent, feat: a.feat, dive: a.dive, since: a.since, pr: a.pr }, want, a.path);
	}
	const placed = sync.find((a) => a.path === f.placed)!;
	assert.deepEqual([placed.agent, placed.feat, placed.dive, placed.pr], ["ada-voss", FEAT, DIVE, "https://example.com/pr/1"]);
	assert.deepEqual(sync.filter((a) => a.external).map((a) => [a.agent, a.branch, a.repo]), [["nell-wynn", "side", "https://example.com/side.git"], ["x-y", "kept", "https://example.com/r.git"]]);
	// The whole view: busy names, their last activity and order the same.
	const now = Date.now();
	assert.deepEqual(await rosterViewAsync(f.hero, now), rosterView(f.hero, now));
	// With per-worktree config off, the roster reads none, either way.
	sh(f.dir, "config", "extensions.worktreeConfig", "false");
	assert.deepEqual(await assignmentsAsync(f.hero), assignments(f.hero));
	assert.equal((await rosterViewAsync(f.hero, now)).worktreeConfig, false);
});

/** Lines an rpc writes, with the time each came. */
function reader(output: PassThrough) {
	const lines: { at: number; line: Record<string, any> }[] = [];
	let buffer = "";
	const waiters: (() => void)[] = [];
	output.on("data", (chunk: Buffer) => {
		buffer += chunk.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part) lines.push({ at: performance.now(), line: JSON.parse(part) });
		for (const wake of waiters.splice(0)) wake();
	});
	const next = async (pick: (line: Record<string, any>) => boolean) => {
		for (;;) {
			const hit = lines.find((each) => pick(each.line));
			if (hit) return hit;
			await new Promise<void>((resolve) => waiters.push(resolve));
		}
	};
	return { lines, next };
}

test("the rpc answers other calls while a slow status or agents reads the worktrees", { skip: process.platform === "win32" ? "a shell git shim" : false }, async () => {
	const dir = makeHero();
	sh(dir, "config", "extensions.worktreeConfig", "true");
	const N = 16;
	for (let i = 0; i < N; i++) sh(dir, "worktree", "add", "-q", "-b", `w${i}`, join(dir, ".nosedive", "local", "feats", `w${i}`));
	const hero = findHero(dir, {});
	writeFileSync(join(hero.local, "config.yaml"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
	assign(hero, "ada-voss", join(dir, ".nosedive", "local", "feats", "w0"));
	// Every git call takes 40 ms more: a synchronous read of N worktrees would hold the rpc for seconds.
	const real = gitBin();
	const shim = tempDir("katy-slow-git-");
	writeFileSync(join(shim, "git"), `#!/bin/sh\nsleep 0.04\nexec ${JSON.stringify(real === "git" ? "/usr/bin/git" : real)} "$@"\n`);
	chmodSync(join(shim, "git"), 0o755);
	const path = process.env.PATH;
	process.env.PATH = `${shim}:${path}`;
	const input = new PassThrough();
	const output = new PassThrough();
	const { next } = reader(output);
	const done = serveRpc(input, output, { cwd: dir, env: { ...process.env, NOSEDIVE_HERO: "" } });
	try {
		await next((line) => line.event === "ready");
		for (const method of ["agents", "status"]) {
			// The longest the event loop went without a tick while the call ran.
			let last = performance.now();
			let stall = 0;
			const tick = setInterval(() => {
				const t = performance.now();
				stall = Math.max(stall, t - last);
				last = t;
			}, 5);
			const sent = performance.now();
			input.write(`${JSON.stringify({ id: `${method}-1`, method, params: {} })}\n`);
			// A cheap call once the slow one is under way.
			await new Promise((resolve) => setTimeout(resolve, 20));
			input.write(`${JSON.stringify({ id: `${method}-hello`, method: "hello", params: { version: "1" } })}\n`);
			const slow = await next((line) => line.id === `${method}-1`);
			const cheap = await next((line) => line.id === `${method}-hello`);
			clearInterval(tick);
			assert.equal(slow.line.ok, true, JSON.stringify(slow.line));
			assert.ok(cheap.at < slow.at, `${method}: hello answered ${Math.round(cheap.at - sent)} ms in, before ${method} (${Math.round(slow.at - sent)} ms)`);
			// agents is all worktree reads: two git calls per worktree at 40 ms each would take N * 2 * 40 ms one after
			// another. (status also reads the efforts, whose git runs one call at a time: not timed here.)
			if (method === "agents") assert.ok(slow.at - sent < N * 2 * 40, `${method} read the worktrees in parallel: ${Math.round(slow.at - sent)} ms`);
			assert.ok(stall < 400, `${method}: the event loop never stalled long (${Math.round(stall)} ms)`);
		}
	} finally {
		process.env.PATH = path;
		input.end();
		await done;
	}
});

const POSIX_ONLY = { skip: process.platform === "win32" ? "a shell git shim" : false };

/** The real git, for a shim to run on to. */
const realGit = () => (gitBin() === "git" ? "/usr/bin/git" : gitBin());

/** A `git` shim first on PATH (a fresh PATH, so gitBin looks git up again), running `body`; `restore` puts PATH back. */
function gitShim(body: string) {
	const dir = tempDir("katy-git-shim-");
	const file = join(dir, "git");
	writeFileSync(file, `#!/bin/sh\n${body}\n`);
	chmodSync(file, 0o755);
	const path = process.env.PATH;
	process.env.PATH = `${dir}:${path}`;
	return { file, restore: () => void (process.env.PATH = path) };
}

test("gitAsync never prompts: git runs with GIT_TERMINAL_PROMPT=0", POSIX_ONLY, async () => {
	const dir = makeHero();
	const was = process.env.GIT_TERMINAL_PROMPT;
	process.env.GIT_TERMINAL_PROMPT = "1";
	const shim = gitShim(`printf '%s' "$GIT_TERMINAL_PROMPT"`);
	try {
		assert.equal((await gitAsync(dir, "fetch")).out, "0");
	} finally {
		shim.restore();
		if (was === undefined) delete process.env.GIT_TERMINAL_PROMPT;
		else process.env.GIT_TERMINAL_PROMPT = was;
	}
});

test("catFileBatch spawns gitBin's git, looks git up again when it is gone, and a hung one is killed at its deadline", POSIX_ONLY, async () => {
	const dir = makeHero();
	const real = realGit();
	// A working shim, found by gitBin and spawned: then removed, so the cached path fails with ENOENT once.
	const shim = gitShim(`exec ${JSON.stringify(real)} "$@"`);
	try {
		assert.equal((await catFileBatch(dir, ["HEAD"]))?.get("HEAD")?.type, "commit");
		assert.equal(gitBin(), shim.file, "cat-file ran the git gitBin found");
		rmSync(shim.file);
		assert.equal(await catFileBatch(dir, ["HEAD"]), null, "the cached git is gone");
		assert.notEqual(gitBin(), shim.file, "gitMissing forgot it");
		assert.equal((await catFileBatch(dir, ["HEAD"]))?.get("HEAD")?.type, "commit", "the next read finds git again");
	} finally {
		shim.restore();
	}
	// A cat-file that hangs: killed at the scope's deadline, the read failed (null), not hung.
	const hung = gitShim("exec sleep 10");
	try {
		const started = performance.now();
		assert.equal(await withGitTimeout(300, () => catFileBatch(dir, ["HEAD"])), null);
		assert.ok(performance.now() - started < 5_000, "killed at the deadline");
	} finally {
		hung.restore();
	}
});

test("gitDeadline: with no scope, the fallback deadline kills the child; with neither, none is armed", POSIX_ONLY, async () => {
	assert.ok(GIT_READ_TIMEOUT_MS >= 30_000, "a generous fallback for local reads");
	const child = spawn("sleep", ["10"], { stdio: ["ignore", "pipe", "pipe"] });
	const started = performance.now();
	const why = await new Promise<string>((resolve) => gitDeadline(child, resolve, 200));
	assert.match(why, /timed out after 200 ms/);
	assert.ok(performance.now() - started < 5_000);
	await new Promise((resolve) => child.once("exit", resolve));
	assert.equal(child.signalCode, "SIGKILL");
	const other = spawn("sleep", ["0.3"], { stdio: "ignore" });
	let fired = false;
	const disarm = gitDeadline(other, () => (fired = true));
	await new Promise((resolve) => other.once("exit", resolve));
	disarm();
	assert.equal(fired, false);
});

test("the roster's synchronous own-config read looks git up again when it is gone", POSIX_ONLY, () => {
	const { a } = rosterHero();
	const shim = gitShim(`exec ${JSON.stringify(realGit())} "$@"`);
	try {
		assert.deepEqual(worktreeAgent(a), { agent: null, feat: null, dive: null, since: null });
		assert.equal(gitBin(), shim.file);
		rmSync(shim.file);
		worktreeAgent(a);
		assert.notEqual(gitBin(), shim.file, "gitMissing forgot the git that is gone");
	} finally {
		shim.restore();
	}
});

test("overlapping status and agents reads share one run: the same git calls as one, each caller its own copy", async () => {
	const { dir, a } = rosterHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	assign(hero, "ada-stone", a);
	const tracker = trackSpawns();
	try {
		const spawned = async (fn: () => Promise<unknown>) => {
			tracker.reset();
			const answer = await fn();
			return { answer, git: tracker.counts().programs.git ?? 0 };
		};
		const one = await spawned(() => worktrees(hero));
		assert.ok(one.git > 0);
		const three = await spawned(() => Promise.all([worktrees(hero), worktrees(hero), worktrees(hero)]));
		assert.equal(three.git, one.git, "three overlapping worktree reads spawn what one does");
		const [x, y] = three.answer as unknown[][];
		assert.deepEqual(x, one.answer);
		assert.notEqual(x, y, "each caller gets a copy of its own");
		// agents (rosterViewAsync) and status (assignmentsAsync, for its unplaced agents) share their reads too.
		const now = Date.now();
		const roster = await spawned(() => rosterViewAsync(hero, now));
		const both = await spawned(() => Promise.all([rosterViewAsync(hero, now), rosterViewAsync(hero, now), assignmentsAsync(hero)]));
		assert.equal(both.git, roster.git, "agents twice and status's assignments: one read");
		assert.deepEqual((both.answer as unknown[])[0], roster.answer);
		// katy:status reads its worktrees and the assignments at once: one worktree list and one config read per worktree,
		// shared, where each used to make its own.
		tracker.reset();
		const [trees] = await Promise.all([worktrees(hero), assignmentsAsync(hero)]);
		const git = tracker.counts().git;
		assert.equal(git.worktree, 1, "one worktree list");
		assert.equal(git.config, trees.length + 1, "one config read per worktree, and extensions.worktreeConfig");
		assert.equal(sharedReads(), 0, "nothing held once the reads end");
		// Shared, never cached: a later call reads again.
		assert.equal((await spawned(() => worktrees(hero))).git, one.git);
	} finally {
		tracker.stop();
	}
});

test("unplaced agents read no assignments, and run no git, while no name is held long enough to be unplaced", async () => {
	const { dir, a } = rosterHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	assign(hero, "ada-stone", a);
	const now = Date.now();
	const tracker = trackSpawns();
	try {
		assert.deepEqual(await unplacedAsync(hero, now), { list: [], unknown: false });
		assert.equal(tracker.counts().total, 0, "no name held: nothing to read");
		// A name held for a minute is not unplaced yet: still nothing read.
		withStarted(hero, (value) => ({ value: { ...value, started: [...value.started, { agent: "milo-hart", session: "s1", tool: "t-milo", agentId: "m1", description: "milo-hart's task", type: "general-purpose", since: new Date(now - 60_000).toISOString() }] }, result: null }));
		assert.deepEqual(await unplacedAsync(hero, now), { list: [], unknown: false });
		assert.equal(tracker.counts().total, 0, "held, not long enough");
		// Held over 5 minutes: the assignments are read, and it is listed.
		withStarted(hero, (value) => ({ value: { ...value, started: value.started.map((r) => ({ ...r, since: new Date(now - 10 * 60_000).toISOString() })) }, result: null }));
		assert.deepEqual((await unplacedAsync(hero, now)).list.map((u) => u.name), ["milo-hart"]);
		assert.ok(tracker.counts().total > 0, "read once a name could be unplaced");
	} finally {
		tracker.stop();
	}
});

test("a timed-out read is unknown: status's dirt is null, not clean, agents lists the work trees it couldn't read, and no name is flagged unplaced", POSIX_ONLY, async () => {
	const { dir, a, b } = rosterHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	writeFileSync(join(hero.local, "config.yaml"), "katy:\n  subagents: [ada-stone, milo-hart]\n");
	assign(hero, "ada-stone", a);
	// milo-hart is held by the agent hooks for 10 minutes with no worktree: unplaced, when the reads can say so.
	const now = Date.now();
	withStarted(hero, (value) => ({ value: { ...value, started: [...value.started, { agent: "milo-hart", session: "s1", tool: "t-milo", agentId: "m1", description: "milo-hart's task", type: "general-purpose", since: new Date(now - 10 * 60_000).toISOString() }] }, result: null }));
	assert.deepEqual((await worktrees(hero)).map((w) => w.dirty), [false, false], "clean when read");
	// `git status` and per-worktree config reads (the one `--show-scope` read status and agents share) hang; everything else runs.
	const shim = gitShim(`case " $* " in *" status "*|*" --show-scope "*) exec sleep 10;; esac\nexec ${JSON.stringify(realGit())} "$@"`);
	try {
		const trees = await withGitTimeout(500, () => readWorktrees(hero));
		assert.equal(trees.unread, false);
		assert.deepEqual(trees.list.map((w) => [w.path, w.dirty]), [[a, null], [b, null]], "unknown, never clean");
		const view = await withGitTimeout(500, () => rosterViewAsync(hero));
		assert.deepEqual(view.unread?.sort(), [a, b].sort(), "who works there is unknown, not idle");
		const list = await withGitTimeout(500, () => assignmentsAsync(hero));
		assert.ok(list.filter((w) => !w.external).every((w) => w.unread), JSON.stringify(list));
		const roster = await withGitTimeout(500, () => rosterViewAsync(hero, now));
		assert.equal(roster.roster.find((r) => r.name === "milo-hart")?.unplaced, false, "it may be placed where katy couldn't read");
		assert.deepEqual(await withGitTimeout(500, () => unplacedAsync(hero, now)), { list: [], unknown: true });
	} finally {
		shim.restore();
	}
	// Read again with git answering: known, and no unread.
	assert.equal((await rosterViewAsync(hero)).unread, undefined);
	assert.equal((await rosterViewAsync(hero)).roster.find((r) => r.name === "ada-stone")?.busy, true);
	assert.equal((await rosterViewAsync(hero, now)).roster.find((r) => r.name === "milo-hart")?.unplaced, true);
	assert.deepEqual((await unplacedAsync(hero, now)).list.map((u) => u.name), ["milo-hart"]);
});

test("a worktree list that fails, not only one that times out, leaves agents unread rather than idle", POSIX_ONLY, async () => {
	const { dir, a } = rosterHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	assign(hero, "ada-stone", a);
	const shim = gitShim(`case " $* " in *" worktree list "*) echo broken >&2; exit 128;; esac\nexec ${JSON.stringify(realGit())} "$@"`);
	try {
		const view = await rosterViewAsync(hero);
		assert.deepEqual(view.unread, [dir], "the main checkout's list couldn't be read");
		assert.equal(view.roster.find((r) => r.name === "ada-stone")?.busy, false, "nothing read, nothing placed");
		// No name held: nothing could be unplaced, so nothing is read and nothing is unknown.
		const now = Date.now();
		assert.deepEqual(await unplacedAsync(hero, now), { list: [], unknown: false });
		// A name held over 5 minutes: the failed list hides whether it is placed.
		withStarted(hero, (value) => ({ value: { ...value, started: [...value.started, { agent: "milo-hart", session: "s1", tool: "t-milo", agentId: "m1", description: "milo-hart's task", type: "general-purpose", since: new Date(now - 10 * 60_000).toISOString() }] }, result: null }));
		assert.deepEqual(await unplacedAsync(hero, now), { list: [], unknown: true });
	} finally {
		shim.restore();
	}
});
