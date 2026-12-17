import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { withGitTimeout } from "./gitx.ts";
import { configMap, findHero, gitAsync, gitBin, gitSlots, GIT_ASYNC_TIMEOUT_MS, GIT_CONCURRENCY } from "./hero.ts";
import { assign, assignments, assignmentsAsync, externalFile, rosterView, rosterViewAsync, worktreeAgent } from "./roster.ts";
import { serveRpc } from "./rpc.ts";
import { parseWorktrees, worktrees } from "./status.ts";
import { makeHero, tempDir } from "./test-hero.ts";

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
	assert.equal((await gitAsync(dir, "config", "--get", "no.such")).ok, false);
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
		assert.ok(all.every((r) => !r.ok && r.out === ""), JSON.stringify(all));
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
