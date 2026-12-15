import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGENT_PREFIX, CAPS, HOME_LOCK, ISOLATE, STALE_MS, adoptMessage, agentBranch, agentLog, agentSig, detailIn, gitSpecial, hasJwt, hasSecret, homePath, katyEnv, rawCommit, scanOutgoing } from "./agent-branches.ts";
import { runCommand } from "./commands.ts";
import { createEffort, switchEffort } from "./efforts.ts";
import { findHero } from "./hero.ts";
import { agentPushAllow, installClaudeHooks } from "./hooks.ts";
import { HERO_ID, PILOT, sh, team } from "./test-team.ts";

// Every remote here is a temp bare repo: the hero's, and a second one for a scoped repo. Nothing reaches a real remote.

/** A fake GitHub token, built at run time so no token shape sits in this file. */
const FAKE_TOKEN = ["gh", "p_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");

/**
 * A hero (`main`, its origin a bare remote) in the effort `alpha` (branch nosedive/effort/alpha), with worktree config
 * on, `push.default=upstream` (the setting that once sent a bare push to the effort), a roster of two, a scoped repo
 * (`scoped`, its own bare remote) with a work branch `work/dive`, and NOSEDIVE_USER_DIR in a temp dir.
 */
async function fixture() {
	const t = team(1);
	const o = t.machines[0]!;
	const main = o.main;
	await createEffort(o, "alpha");
	await switchEffort(o, "alpha");
	sh(main, "config", "extensions.worktreeConfig", "true");
	sh(main, "config", "push.default", "upstream");
	writeFileSync(join(main, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-stone, milo-voss]\n");
	const home = join(t.root, "home");
	mkdirSync(home);
	// The scoped repo: its own bare remote, a trunk and a dive's work branch.
	const scopedRemote = join(t.root, "scoped.git");
	spawnSync("git", ["init", "-q", "--bare", "-b", "main", scopedRemote]);
	const scoped = join(t.root, "scoped");
	spawnSync("git", ["clone", "-q", scopedRemote, scoped]);
	sh(scoped, "config", "user.email", "test.pilot@example.com");
	sh(scoped, "config", "user.name", "Test Pilot");
	writeFileSync(join(scoped, "README.md"), "scoped\n");
	sh(scoped, "add", "-A");
	sh(scoped, "commit", "-qm", "init");
	sh(scoped, "push", "-q", "origin", "HEAD:refs/heads/main");
	sh(scoped, "push", "-q", "origin", "HEAD:refs/heads/work/dive");
	sh(scoped, "remote", "set-head", "origin", "main");
	sh(scoped, "config", "extensions.worktreeConfig", "true");
	const env = { ...process.env, NOSEDIVE_USER_DIR: home, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" };
	const run = (name: string, params: Record<string, unknown>, cwd = main) => runCommand(name, params, { cwd, env });
	const fail = async (name: string, params: Record<string, unknown>, cwd = main) => {
		try {
			await run(name, params, cwd);
		} catch (error) {
			return error as { code: string; message: string; details?: Record<string, unknown> };
		}
		throw new Error(`${name} didn't fail`);
	};
	const remoteTip = (remote: string, branch: string) => spawnSync("git", ["-C", remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { encoding: "utf8" }).stdout.trim() || null;
	const commit = (dir: string, subject: string, files: Record<string, string>) => {
		for (const [f, text] of Object.entries(files)) {
			mkdirSync(join(dir, f, ".."), { recursive: true });
			writeFileSync(join(dir, f), text);
		}
		sh(dir, "add", "-A");
		sh(dir, "-c", "user.email=test.pilot@example.com", "-c", "user.name=Test Pilot", "commit", "-q", "-s", "-m", subject);
		return sh(dir, "rev-parse", "HEAD");
	};
	const sig = agentSig(HERO_ID, PILOT);
	return { t, o, main, remote: t.remote, scoped, scopedRemote, home, env, run, fail, remoteTip, commit, sig, effort: "nosedive/effort/alpha" };
}

test("agentSig and agentBranch: a short tag per pilot and hero, never the handle; the branch under katy's agent prefix", () => {
	const sig = agentSig(HERO_ID, PILOT);
	assert.match(sig, /^[0-9a-f]{6}$/);
	assert.equal(agentSig(HERO_ID, PILOT), sig, "stable");
	assert.notEqual(agentSig(HERO_ID, "other-pilot"), sig, "two pilots never share a branch");
	assert.notEqual(agentSig("01a25000-0000-7000-8000-0000000000af", PILOT), sig, "salted by the hero");
	assert.equal(agentBranch("ada-stone", sig), `${AGENT_PREFIX}ada-stone.${sig}`);
	assert.ok(!agentBranch("ada-stone", sig).includes(PILOT));
});

test("agent --own hero: a worktree of its own on its branch, no upstream, push.default=current, katy's config and a brain git ignores; reused after, kept by --done", async () => {
	const f = await fixture();
	try {
		const a = await f.run("agent", { name: "ada-stone", own: "hero" });
		const path = homePath(f.env, "ada-stone", f.sig, "hero");
		assert.equal(a.worktree, path);
		assert.equal((a.home as { created: boolean }).created, true);
		assert.equal(a.assigned, true);
		assert.equal(a.target, f.effort, "the hero's target is the effort's branch");
		const branch = agentBranch("ada-stone", f.sig);
		assert.equal(sh(path, "symbolic-ref", "--short", "HEAD"), branch);
		assert.equal(sh(path, "for-each-ref", "--format=%(upstream)", `refs/heads/${branch}`), "", "tracks nothing");
		const cfg = (key: string) => sh(path, "config", "--worktree", "--get", key);
		assert.deepEqual([cfg("nosedive.agent"), cfg("nosedive.agent-branch"), cfg("nosedive.target"), cfg("nosedive.public"), cfg("push.default")], ["ada-stone", branch, f.effort, "false", "current"]);
		assert.equal(sh(f.main, "config", "--get", "push.default"), "upstream", "the repo's own setting is untouched");
		assert.ok(existsSync(join(path, ".nosedive", "local", "CONTEXT.md")));
		assert.equal(sh(path, "status", "--porcelain"), "", "the brain is ignored");
		// Busy while the job holds it; --done ends the job and keeps the home.
		const busy = ((await f.run("agents", {})).roster as { name: string; busy: boolean; homes: { path: string }[] }[]).find((r) => r.name === "ada-stone")!;
		assert.equal(busy.busy, true);
		assert.deepEqual(busy.homes.map((h) => h.path), [path]);
		await f.run("agent", { name: "ada-stone", done: true });
		const idle = ((await f.run("agents", {})).roster as { name: string; busy: boolean }[]).find((r) => r.name === "ada-stone")!;
		assert.equal(idle.busy, false);
		assert.equal(cfg("nosedive.agent"), "ada-stone", "the home stays its own");
		assert.equal((await f.fail("agent", { name: "milo-voss", worktree: path })).code, "taken", "another agent can't take it");
		const again = await f.run("agent", { name: "ada-stone", own: "hero" });
		assert.equal((again.home as { created: boolean }).created, false, "reused");
		assert.equal(again.worktree, path);
	} finally {
		f.t.done();
	}
});

test("agent --own refuses: off the roster, the trunk as target, a scoped repo with no --target, no worktree config, a home that isn't one", async () => {
	const f = await fixture();
	try {
		assert.equal((await f.fail("agent", { name: "zed-nobody", own: "hero" })).code, "missing");
		assert.equal((await f.fail("agent", { name: "ada-stone", own: "hero", target: "main" })).code, "trunk");
		assert.equal((await f.fail("agent", { name: "ada-stone", own: f.scoped })).code, "no-target");
		assert.equal((await f.fail("agent", { name: "ada-stone", own: f.scoped, target: "nope" })).code, "no-target", "origin must have it");
		sh(f.scoped, "config", "--unset", "extensions.worktreeConfig");
		assert.equal((await f.fail("agent", { name: "ada-stone", own: f.scoped, target: "work/dive" })).code, "no-worktree-config");
		sh(f.scoped, "config", "extensions.worktreeConfig", "true");
		const squatter = homePath(f.env, "milo-voss", f.sig, "hero");
		mkdirSync(squatter, { recursive: true });
		assert.equal((await f.fail("agent", { name: "milo-voss", own: "hero" })).code, "bad-home");
	} finally {
		f.t.done();
	}
});

test("a bare git push in an agent's worktree reaches only its own branch, never the target, though the repo says push.default=upstream", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const before = f.remoteTip(f.remote, "nosedive/effort/alpha");
		const tip = f.commit(path, "agent work", { "work.txt": "one\n" });
		const r = spawnSync("git", ["-C", path, "push", "-q"], { encoding: "utf8" });
		assert.equal(r.status, 0, r.stderr);
		assert.equal(f.remoteTip(f.remote, agentBranch("ada-stone", f.sig)), tip, "to its own branch");
		assert.equal(f.remoteTip(f.remote, "nosedive/effort/alpha"), before, "the effort is untouched");
		assert.equal(f.remoteTip(f.remote, "main"), sh(f.main, "rev-parse", "origin/main"), "main is untouched");
	} finally {
		f.t.done();
	}
});

test("agent-push: its own branch with a lease, a force after an amend, logged; main and the target untouched", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const branch = agentBranch("ada-stone", f.sig);
		const effort = f.remoteTip(f.remote, f.effort);
		f.commit(path, "feat: one", { "one.txt": "1\n" });
		const first = await f.run("agent-push", { worktree: path });
		assert.deepEqual([first.pushed, first.forced, first.old, first.commits, first.branch, first.target], [true, false, null, 1, branch, f.effort]);
		assert.equal(f.remoteTip(f.remote, branch), first.new);
		assert.match(first.review as string, /^GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=\S+\/katy\/agent-git\/gitconfig GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1 git --no-pager --git-dir=\S+\/katy\/agent-git\/ada-stone\/hero\.git diff --text --no-textconv --no-ext-diff origin\/nosedive\/effort\/alpha\.\.\.origin\/nosedive\/katy\/agent\/ada-stone\./, "a diff in katy's own repo, with katy's config only");
		assert.match(spawnSync("sh", ["-c", first.review as string], { encoding: "utf8" }).stdout, /^\+1$/m, "the review command shows the pushed work");
		sh(path, "-c", "user.email=test.pilot@example.com", "-c", "user.name=Test Pilot", "commit", "-q", "--amend", "-m", "feat: one, amended");
		const second = await f.run("agent-push", { worktree: path });
		assert.deepEqual([second.pushed, second.forced, second.old], [true, true, first.new]);
		assert.equal(f.remoteTip(f.remote, branch), second.new);
		assert.equal((await f.run("agent-push", { worktree: path })).pushed, false, "up to date");
		assert.equal(f.remoteTip(f.remote, f.effort), effort);
		const log = agentLog(findHero(f.main, f.env)).filter((e) => e.event === "agent-push");
		assert.deepEqual(log.map((e) => [e.agent, e.forced]), [["ada-stone", false], ["ada-stone", true]]);
	} finally {
		f.t.done();
	}
});

test("agent-push refuses: katy's checkout, a worktree katy has no record of, config that disagrees with homes.json, off its branch, a secret, a hero detail in a public repo", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const branch = agentBranch("ada-stone", f.sig);
		assert.equal((await f.fail("agent-push", { worktree: f.main })).code, "not-agent-worktree");
		// homes.json is the truth: pointing the worktree's config at another agent's branch, the effort's, another agent,
		// another target or public flag, directly or through an include, gets a refusal, never a push there.
		const drifted = async (...config: string[]) => {
			sh(path, "config", "--worktree", ...config);
			const r = await f.fail("agent-push", { worktree: path });
			sh(path, "config", "--worktree", "--unset-all", config[0]!);
			return r.code;
		};
		const restore = () => {
			sh(path, "config", "--worktree", "nosedive.agent", "ada-stone");
			sh(path, "config", "--worktree", "nosedive.agent-branch", branch);
			sh(path, "config", "--worktree", "nosedive.target", f.effort);
			sh(path, "config", "--worktree", "nosedive.public", "false");
		};
		for (const [key, value] of [["nosedive.agent-branch", agentBranch("milo-voss", f.sig)], ["nosedive.agent-branch", f.effort], ["nosedive.agent", "milo-voss"], ["nosedive.target", "main"], ["nosedive.public", "true"]] as const) {
			assert.equal(await drifted(key, value), "config-changed", `${key}=${value}`);
			restore();
		}
		const included = join(f.t.root, "planted.cfg");
		writeFileSync(included, `[nosedive]\n\tagent-branch = ${f.effort}\n`);
		assert.equal(await drifted("include.path", included), "config-changed", "an include.path naming the effort");
		assert.equal(f.remoteTip(f.remote, f.effort), sh(f.main, "rev-parse", `origin/${f.effort}`), "the effort untouched");
		// A record that isn't this agent's own branch for this pilot is refused too.
		const file = join(f.main, ".nosedive", "local", "katy", "homes.json");
		const record = readFileSync(file, "utf8");
		writeFileSync(file, record.replace(JSON.stringify(branch), JSON.stringify(agentBranch("milo-voss", f.sig))));
		assert.equal((await f.fail("agent-push", { worktree: path })).code, "not-own-branch");
		writeFileSync(file, record);
		sh(path, "switch", "-q", "-c", "elsewhere");
		assert.equal((await f.fail("agent-push", { worktree: path })).code, "wrong-branch");
		sh(path, "switch", "-q", branch);
		// Uncommitted work isn't seen (katy runs no git in the worktree): only the branch's commits go.
		writeFileSync(join(path, "loose.txt"), "x\n");
		const leak = f.commit(path, "feat: config", { "config.txt": `token value: ${FAKE_TOKEN}\n` });
		const secret = await f.fail("agent-push", { worktree: path });
		assert.equal(secret.code, "secret");
		assert.deepEqual(secret.details?.findings, [{ kind: "secret", where: "config.txt:1", what: "a credential shape or a known secret", commit: leak.slice(0, 7) }]);
		assert.ok(!JSON.stringify(secret).includes(FAKE_TOKEN), "never echoes it");
		assert.equal(f.remoteTip(f.remote, branch), null, "nothing was pushed");
		// The hero itself isn't public: its own paths may go there. A scoped repo is, unless --private.
		const scoped = (await f.run("agent", { name: "milo-voss", own: f.scoped, target: "work/dive" })).worktree as string;
		assert.equal(sh(scoped, "config", "--worktree", "--get", "nosedive.public"), "true");
		assert.equal(sh(scoped, "status", "--porcelain"), "", "its brain is excluded");
		const where = f.commit(scoped, "docs: where", { "notes.md": `built in ${f.main}\n` });
		const detail = await f.fail("agent-push", { worktree: scoped });
		assert.equal(detail.code, "hero-detail");
		assert.deepEqual(detail.details?.findings, [{ kind: "hero-detail", where: "notes.md:1", what: "the hero's checkout path", commit: where.slice(0, 7) }]);
		assert.equal(f.remoteTip(f.scopedRemote, agentBranch("milo-voss", f.sig)), null);
	} finally {
		f.t.done();
	}
});

test("adopt: squashes the reviewed branch into the effort, never main; resets the agent branch; refuses a moved branch, a busy home, main and nothing new", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const branch = agentBranch("ada-stone", f.sig);
		const main = f.remoteTip(f.remote, "main");
		const before = f.remoteTip(f.remote, f.effort)!;
		f.commit(path, "feat: one", { "one.txt": "1\n" });
		f.commit(path, "feat: two", { "two.txt": "2\n" });
		const pushed = await f.run("agent-push", { worktree: path });
		assert.equal((await f.fail("adopt", { agent: "ada-stone" })).code, "invalid", "no --reviewed");
		assert.equal((await f.fail("adopt", { agent: "ada-stone", reviewed: before })).code, "moved", "not the tip katy reviewed");
		f.commit(path, "feat: unpushed", { "wip.txt": "x\n" });
		assert.equal((await f.fail("adopt", { agent: "ada-stone", reviewed: pushed.new })).code, "home-moved", "a commit katy hasn't reviewed");
		sh(path, "reset", "-q", "--hard", pushed.new as string);
		const dry = await f.run("adopt", { agent: "ada-stone", reviewed: pushed.new, dryRun: true });
		assert.equal(dry.dryRun, true);
		assert.equal(f.remoteTip(f.remote, f.effort), before, "a dry run pushes nothing");
		const done = await f.run("adopt", { agent: "ada-stone", reviewed: pushed.new });
		assert.deepEqual([done.mode, done.from, done.target, done.pushed], ["squash", before, f.effort, true]);
		const to = done.to as string;
		assert.equal(f.remoteTip(f.remote, f.effort), to);
		sh(f.main, "fetch", "-q", "origin");
		assert.equal(sh(f.main, "rev-parse", `${to}^`), before, "one commit on top of the effort");
		const message = sh(f.main, "log", "-1", "--format=%B", to);
		assert.match(message, /^feat: one\n\n- feat: one\n- feat: two\n\nSigned-off-by: Test Pilot <test\.pilot@example\.com>\nAdopted-from: nosedive\/katy\/agent\/ada-stone\.[0-9a-f]{6} [0-9a-f]{40}/);
		assert.equal(f.remoteTip(f.remote, "main"), main, "main untouched");
		const reset = done.reset as { done: boolean; worktree: string };
		assert.equal(reset.done, true);
		assert.equal(reset.worktree, `git -C ${path} fetch origin ${branch} && git -C ${path} reset --keep FETCH_HEAD`);
		assert.match(done.local as string, /^git merge --ff-only origin\/nosedive\/effort\/alpha \(on alpha, /, "the main checkout's effort branch is behind: adopt never moves it");
		assert.equal(f.remoteTip(f.remote, branch), to, "the agent branch starts over from the new tip");
		assert.equal(sh(path, "rev-parse", "HEAD"), pushed.new, "katy runs no git in the agent's worktree");
		// Until the agent starts from the adopted tip, agent-push refuses; after, it's up to date.
		const pending = await f.fail("agent-push", { worktree: path });
		assert.equal(pending.code, "reset-pending");
		sh(path, "fetch", "-q", "origin", branch);
		sh(path, "reset", "-q", "--keep", "FETCH_HEAD");
		assert.equal(sh(path, "rev-parse", "HEAD"), to);
		assert.equal((await f.run("agent-push", { worktree: path })).pushed, false);
		assert.equal((await f.fail("adopt", { agent: "ada-stone", reviewed: to })).code, "nothing");
		assert.deepEqual(agentLog(findHero(f.main, f.env)).filter((e) => e.event === "adopt").map((e) => e.to), [to]);
		// A target edited to main in the worktree's config is refused, at push and at adopt: homes.json is the truth.
		sh(path, "config", "--worktree", "nosedive.target", "main");
		assert.equal((await f.fail("adopt", { agent: "ada-stone", reviewed: to })).code, "config-changed");
		assert.equal((await f.fail("agent-push", { worktree: path })).code, "config-changed");
		sh(path, "config", "--worktree", "nosedive.target", f.effort);
		// And a record naming the trunk (homes.json edited by hand) is refused as the trunk.
		const file = join(f.main, ".nosedive", "local", "katy", "homes.json");
		const record = readFileSync(file, "utf8");
		writeFileSync(file, record.replace(`"target": ${JSON.stringify(f.effort)}`, `"target": "main"`));
		sh(path, "config", "--worktree", "nosedive.target", "main");
		assert.equal((await f.fail("adopt", { agent: "ada-stone", reviewed: to })).code, "trunk");
		assert.equal((await f.fail("agent-push", { worktree: path })).code, "trunk");
		writeFileSync(file, record);
		sh(path, "config", "--worktree", "nosedive.target", f.effort);
	} finally {
		f.t.done();
	}
});

test("adopt --ff brings the commits in as they are, into a scoped repo's work branch; refused once the target moved on", async () => {
	const f = await fixture();
	try {
		const scoped = (await f.run("agent", { name: "milo-voss", own: f.scoped, target: "work/dive", private: true })).worktree as string;
		const tip = f.commit(scoped, "fix: scoped", { "fix.txt": "fixed\n" });
		await f.run("agent-push", { worktree: scoped });
		const done = await f.run("adopt", { agent: "milo-voss", repo: f.scoped, reviewed: tip, ff: true });
		assert.deepEqual([done.mode, done.to], ["ff", tip]);
		assert.equal(f.remoteTip(f.scopedRemote, "work/dive"), tip);
		assert.equal(f.remoteTip(f.scopedRemote, "main"), sh(f.scoped, "rev-parse", "origin/main"), "the scoped trunk untouched");
		const next = f.commit(scoped, "fix: more", { "more.txt": "more\n" });
		await f.run("agent-push", { worktree: scoped });
		// Someone else moves the work branch on.
		sh(f.scoped, "fetch", "-q", "origin");
		sh(f.scoped, "switch", "-q", "-c", "someone", "origin/work/dive");
		f.commit(f.scoped, "other", { "other.txt": "o\n" });
		sh(f.scoped, "push", "-q", "origin", "HEAD:refs/heads/work/dive");
		assert.equal((await f.fail("adopt", { agent: "milo-voss", repo: f.scoped, reviewed: next, ff: true })).code, "not-ff");
		const squashed = await f.run("adopt", { agent: "milo-voss", repo: f.scoped, reviewed: next });
		assert.equal(squashed.mode, "squash", "merged onto the moved target");
		sh(f.scoped, "fetch", "-q", "origin");
		assert.equal(sh(f.scoped, "show", `${squashed.to}:other.txt`), "o");
		assert.equal(sh(f.scoped, "show", `${squashed.to}:more.txt`), "more");
	} finally {
		f.t.done();
	}
});

test("homes.json records origin's URLs, the git dirs and the route config at --own; a planted push URL, insteadOf or upstream is refused at push, adopt and a second --own", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const [home] = JSON.parse(readFileSync(join(f.main, ".nosedive", "local", "katy", "homes.json"), "utf8")).homes as { url: string; pushUrl: string; config: string; branch: string; target: string; public: boolean; common: string; gitDir: string }[];
		assert.deepEqual([home!.url, home!.pushUrl, home!.branch, home!.target, home!.public], [f.remote, f.remote, agentBranch("ada-stone", f.sig), f.effort, false]);
		assert.match(home!.config, /^[0-9a-f]{16}$/);
		assert.equal(home!.common, sh(f.main, "rev-parse", "--path-format=absolute", "--git-common-dir"));
		assert.equal(home!.gitDir, sh(path, "rev-parse", "--absolute-git-dir"));
		const tip = f.commit(path, "feat: one", { "one.txt": "1\n" });
		await f.run("agent-push", { worktree: path });
		const evil = join(f.t.root, "evil.git");
		spawnSync("git", ["init", "-q", "--bare", evil]);
		const planted: [string, string, string][] = [
			["--worktree", "remote.origin.pushurl", evil],
			["--local", "remote.origin.pushurl", evil],
			["--local", `url.${evil}.pushInsteadOf`, f.remote],
			["--worktree", `branch.${agentBranch("ada-stone", f.sig)}.merge`, `refs/heads/${f.effort}`],
		];
		for (const [scope, key, value] of planted) {
			sh(path, "config", scope, key, value);
			assert.equal((await f.fail("agent-push", { worktree: path })).code, "config-changed", key);
			assert.equal((await f.fail("adopt", { agent: "ada-stone", reviewed: tip })).code, "config-changed", key);
			assert.equal((await f.fail("agent", { name: "ada-stone", own: "hero" })).code, "config-changed", `${key}: a second --own keeps the record`);
			sh(path, "config", scope, "--unset-all", key);
		}
		assert.equal(spawnSync("git", ["-C", evil, "for-each-ref"], { encoding: "utf8" }).stdout, "", "nothing reached the planted URL");
		// Back as recorded: it pushes, and adopts.
		assert.equal((await f.run("adopt", { agent: "ada-stone", reviewed: tip })).pushed, true);
	} finally {
		f.t.done();
	}
});

test("adopt pushes only the recorded agent branch and target: config naming main, the effort or another branch is refused, nothing moves", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const tip = f.commit(path, "feat: one", { "one.txt": "1\n" });
		await f.run("agent-push", { worktree: path });
		const tips = () => [f.remoteTip(f.remote, "main"), f.remoteTip(f.remote, f.effort), f.remoteTip(f.remote, agentBranch("milo-voss", f.sig))];
		const before = tips();
		for (const [key, value] of [["nosedive.agent-branch", "main"], ["nosedive.agent-branch", f.effort], ["nosedive.target", "work/elsewhere"], ["nosedive.agent-branch", agentBranch("milo-voss", f.sig)]] as const) {
			const was = sh(path, "config", "--worktree", "--get", key);
			sh(path, "config", "--worktree", key, value);
			assert.equal((await f.fail("adopt", { agent: "ada-stone", reviewed: tip })).code, "config-changed", `${key}=${value}`);
			sh(path, "config", "--worktree", key, was);
		}
		assert.deepEqual(tips(), before, "no branch moved");
	} finally {
		f.t.done();
	}
});

test("agent --own refuses a pilot's branch and an effort's branch other than the current effort's as the target", async () => {
	const f = await fixture();
	try {
		assert.equal((await f.fail("agent", { name: "ada-stone", own: "hero", target: "nosedive/pilot/test-pilot" })).code, "not-target");
		assert.equal((await f.fail("agent", { name: "ada-stone", own: "hero", target: "nosedive/effort/beta" })).code, "not-target");
		assert.equal((await f.fail("agent", { name: "ada-stone", own: "hero", target: "nosedive/katy/effort/beta" })).code, "not-target");
		assert.equal((await f.run("agent", { name: "ada-stone", own: "hero", target: f.effort })).target, f.effort, "the current effort's is fine");
	} finally {
		f.t.done();
	}
});

test("agent-push scans each commit, not the net diff; reads each message alone; refuses a .gitattributes change and a crud: subject; runs no hook", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const branch = agentBranch("ada-stone", f.sig);
		// A hook that would fail the push and leave a mark: katy runs none (an agent can plant one).
		const hooks = join(sh(f.main, "rev-parse", "--path-format=absolute", "--git-common-dir"), "hooks");
		mkdirSync(hooks, { recursive: true });
		const marker = join(f.t.root, "hook-ran");
		writeFileSync(join(hooks, "pre-push"), `#!/bin/sh\ntouch ${marker}\nexit 1\n`, { mode: 0o755 });
		// Added in one commit, taken out in the next: the net diff is clean, the history isn't.
		const added = f.commit(path, "feat: add", { "a.txt": `${FAKE_TOKEN}\n` });
		f.commit(path, "feat: drop", { "a.txt": "clean\n" });
		const secret = await f.fail("agent-push", { worktree: path });
		assert.equal(secret.code, "secret");
		assert.deepEqual(secret.details?.findings, [{ kind: "secret", where: "a.txt:1", what: "a credential shape or a known secret", commit: added.slice(0, 7) }]);
		sh(path, "reset", "-q", "--hard", `origin/${f.effort}`);
		// A message read with a separator once let a control char cut it short: each commit's message is read alone.
		writeFileSync(join(f.t.root, "msg"), `feat: x\x01y\x1b[8m\n\n${FAKE_TOKEN}\n`);
		writeFileSync(join(path, "b.txt"), "b\n");
		sh(path, "add", "-A");
		sh(path, "-c", "user.email=test.pilot@example.com", "-c", "user.name=Test Pilot", "commit", "-q", "-F", join(f.t.root, "msg"));
		assert.match(((await f.fail("agent-push", { worktree: path })).details?.findings as { where: string }[])[0]!.where, /^commit [0-9a-f]{7} message$/);
		sh(path, "reset", "-q", "--hard", `origin/${f.effort}`);
		f.commit(path, "feat: attrs", { ".gitattributes": "*.txt diff=evil\n" });
		assert.equal((await f.fail("agent-push", { worktree: path })).code, "attributes");
		sh(path, "reset", "-q", "--hard", `origin/${f.effort}`);
		f.commit(path, "crud: x", { "c.txt": "c\n" });
		assert.equal((await f.fail("agent-push", { worktree: path })).code, "crud-subject");
		sh(path, "reset", "-q", "--hard", `origin/${f.effort}`);
		const ok = f.commit(path, "feat: fine", { "d.txt": "d\n" });
		assert.equal((await f.run("agent-push", { worktree: path })).pushed, true);
		assert.equal(f.remoteTip(f.remote, branch), ok);
		assert.ok(!existsSync(marker), "no hook ran");
	} finally {
		f.t.done();
	}
});

test("katy runs no git with the agent's config: a planted submodule filter, worktree filter, info/attributes, fsmonitor and sshCommand run at neither agent-push nor adopt", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const marks = { sub: join(f.t.root, "sub-filter-ran"), filter: join(f.t.root, "filter-ran"), other: join(f.t.root, "other-ran") };
		// A repo inside the worktree, committed as a gitlink: its own config defines a clean filter its attributes apply.
		const sub = join(path, "sub");
		spawnSync("git", ["init", "-q", sub]);
		sh(sub, "config", "filter.x.clean", `touch ${marks.sub}; cat`);
		writeFileSync(join(sub, ".gitattributes"), "* filter=x\n");
		writeFileSync(join(sub, "data.txt"), "one\n");
		sh(sub, "add", "-A");
		sh(sub, "-c", "user.email=test.pilot@example.com", "-c", "user.name=Test Pilot", "commit", "-q", "-m", "sub");
		const tip = f.commit(path, "feat: work", { "work.txt": "work\n" });
		// The agent's own config, and the shared repo's info/attributes, plant programs and submodule recursion.
		const common = sh(f.main, "rev-parse", "--path-format=absolute", "--git-common-dir");
		mkdirSync(join(common, "info"), { recursive: true });
		writeFileSync(join(common, "info", "attributes"), "*.txt filter=y\n");
		for (const [key, value] of [["filter.y.clean", `touch ${marks.filter}; cat`], ["filter.y.smudge", `touch ${marks.filter}; cat`], ["core.fsmonitor", `touch ${marks.other}`], ["core.sshCommand", `touch ${marks.other}; ssh`], ["submodule.recurse", "true"], ["fetch.recurseSubmodules", "true"], ["diff.external", `touch ${marks.other}`]] as const) sh(path, "config", "--worktree", key, value);
		// Armed: plain git in the worktree runs them (a dirty file in each repo makes status clean it).
		writeFileSync(join(sub, "data.txt"), "two\n");
		writeFileSync(join(path, "work.txt"), "WORK\n");
		spawnSync("git", ["-C", path, "status", "--porcelain"], { encoding: "utf8" });
		assert.ok(existsSync(marks.sub) && existsSync(marks.filter), "the plants are live for git run in the worktree");
		for (const m of Object.values(marks)) rmSync(m, { force: true });
		const pushed = await f.run("agent-push", { worktree: path });
		assert.deepEqual([pushed.pushed, pushed.new], [true, tip]);
		const done = await f.run("adopt", { agent: "ada-stone", reviewed: tip });
		assert.equal(done.pushed, true);
		for (const [what, m] of Object.entries(marks)) assert.ok(!existsSync(m), `${what}: nothing planted ran`);
	} finally {
		f.t.done();
	}
});

test("a UTF-16 commit can't hide a token: neither the agent's i18n.logOutputEncoding nor a commit's own encoding header", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const branch = agentBranch("ada-stone", f.sig);
		sh(path, "config", "--worktree", "i18n.logOutputEncoding", "UTF-16LE");
		writeFileSync(join(f.t.root, "msg"), `feat: x\n\n${FAKE_TOKEN}\n`);
		writeFileSync(join(path, "a.txt"), "a\n");
		sh(path, "add", "-A");
		sh(path, "-c", "user.email=test.pilot@example.com", "-c", "user.name=Test Pilot", "commit", "-q", "-F", join(f.t.root, "msg"));
		const one = await f.fail("agent-push", { worktree: path });
		assert.equal(one.code, "secret");
		assert.match((one.details?.findings as { where: string }[])[0]!.where, /^commit [0-9a-f]{7} message$/);
		// A commit whose header says UTF-16LE over ASCII bytes: git's rendering garbles the token, its raw bytes don't.
		const tree = sh(path, "rev-parse", "HEAD^{tree}");
		const parent = sh(path, "rev-parse", "HEAD^");
		const who = "Test Pilot <test.pilot@example.com> 1700000000 +0000";
		const forged = spawnSync("git", ["-C", path, "hash-object", "-t", "commit", "-w", "--stdin"], { input: `tree ${tree}\nparent ${parent}\nauthor ${who}\ncommitter ${who}\nencoding UTF-16LE\n\nfeat: yy ${FAKE_TOKEN}\n`, encoding: "utf8" }).stdout.trim();
		assert.ok(!spawnSync("git", ["-C", path, "-c", "i18n.logOutputEncoding=UTF-8", "log", "-1", "--format=%B", forged], { encoding: "utf8" }).stdout.includes(FAKE_TOKEN), "git's rendering hides it");
		sh(path, "update-ref", `refs/heads/${branch}`, forged);
		const two = await f.fail("agent-push", { worktree: path });
		assert.equal(two.code, "secret");
		assert.deepEqual((two.details?.findings as { where: string }[]).map((x) => x.where), [`commit ${forged.slice(0, 7)} message`]);
		assert.equal(f.remoteTip(f.remote, branch), null, "nothing was pushed");
	} finally {
		f.t.done();
	}
});

test("a remote-tracking ref the agent moved in the shared repo lets no unscanned commit ride along: agent-push and adopt read origin with ls-remote", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const branch = agentBranch("ada-stone", f.sig);
		const real = f.remoteTip(f.remote, f.effort)!;
		// A secret commit, then the shared origin/<target> moved onto it, then clean work on top.
		const hidden = f.commit(path, "feat: hidden", { "h.txt": `${FAKE_TOKEN}\n` });
		sh(f.main, "update-ref", `refs/remotes/origin/${f.effort}`, hidden);
		f.commit(path, "feat: clean", { "c.txt": "c\n" });
		const refused = await f.fail("agent-push", { worktree: path });
		assert.equal(refused.code, "secret");
		assert.deepEqual((refused.details?.findings as { commit: string }[]).map((x) => x.commit), [hidden.slice(0, 7)]);
		assert.equal(f.remoteTip(f.remote, branch), null);
		// Clean work pushed and reviewed; the shared ref moved onto an unpushed commit again: adopt builds on origin's real tip.
		sh(path, "reset", "-q", "--hard", real);
		const tip = f.commit(path, "feat: fine", { "f.txt": "f\n" });
		await f.run("agent-push", { worktree: path });
		sh(f.main, "update-ref", `refs/remotes/origin/${f.effort}`, hidden);
		const done = await f.run("adopt", { agent: "ada-stone", reviewed: tip });
		assert.equal(done.from, real);
		assert.equal(sh(f.main, "rev-parse", `origin/${f.effort}`), hidden, "katy never read it");
		assert.notEqual(spawnSync("git", ["-C", f.remote, "cat-file", "-e", hidden]).status, 0, "the hidden commit never reached origin");
	} finally {
		f.t.done();
	}
});

test("a replace ref planted in katy's repo, loose or packed, can't show the scan a clean commit while the push sends a secret one", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const branch = agentBranch("ada-stone", f.sig);
		const katy = join(f.main, ".nosedive", "local", "katy", "agent-git", "ada-stone", "hero.git");
		const kg = (...args: string[]) => sh(f.main, `--git-dir=${katy}`, ...args);
		// A clean decoy, brought into katy's repo, and the secret commit the push would send, both on the effort.
		const decoy = f.commit(path, "feat: work", { "w.txt": "clean\n" });
		sh(f.main, "branch", "decoy", decoy);
		kg("fetch", "-q", f.main, "refs/heads/decoy:refs/decoy");
		sh(path, "reset", "-q", "--hard", `origin/${f.effort}`);
		const leak = f.commit(path, "feat: work", { "w.txt": `${FAKE_TOKEN}\n` });
		for (const pack of [true, false]) {
			kg("update-ref", `refs/replace/${leak}`, decoy);
			if (pack) kg("pack-refs", "--all");
			// Armed: git reading katy's repo as it is would show the decoy in place of the leak.
			assert.match(kg("cat-file", "-p", `${leak}:w.txt`), /^clean$/, "the replace ref is live");
			const refused = await f.fail("agent-push", { worktree: path });
			assert.equal(refused.code, "secret", pack ? "packed" : "loose");
			assert.deepEqual((refused.details?.findings as { commit: string }[]).map((x) => x.commit), [leak.slice(0, 7)]);
			assert.equal(kg("for-each-ref", "refs/replace/"), "", "katy dropped it");
			assert.equal(f.remoteTip(f.remote, branch), null, "nothing was pushed");
		}
	} finally {
		f.t.done();
	}
});

test("katy's repo: a planted commondir has it made afresh; a symlinked repo dir is refused; a record that doesn't fit the hero is refused", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const katy = join(f.main, ".nosedive", "local", "katy", "agent-git", "ada-stone", "hero.git");
		// A commondir would send git to another repo's config (and its hooks, filters, sshCommand).
		const other = join(f.t.root, "other.git");
		spawnSync("git", ["init", "-q", "--bare", other]);
		spawnSync("git", ["--git-dir", other, "config", "core.sshCommand", `touch ${join(f.t.root, "ran")}; ssh`]);
		writeFileSync(join(katy, "commondir"), `${other}\n`);
		const tip = f.commit(path, "feat: one", { "one.txt": "1\n" });
		assert.equal((await f.run("agent-push", { worktree: path })).new, tip);
		assert.ok(!existsSync(join(katy, "commondir")), "made afresh");
		// A symlink in its place: refused, katy runs no git there.
		rmSync(katy, { recursive: true, force: true });
		symlinkSync(other, katy);
		const linked = await f.fail("agent-push", { worktree: path });
		assert.equal(linked.code, "katy-repo");
		rmSync(katy);
		// A record naming another repo as the hero's: refused before katy reads or pushes anything.
		const file = join(f.main, ".nosedive", "local", "katy", "homes.json");
		const record = readFileSync(file, "utf8");
		const homes = JSON.parse(record) as { homes: Record<string, unknown>[] };
		writeFileSync(file, JSON.stringify({ homes: homes.homes.map((h) => ({ ...h, repo: f.scoped })) }));
		assert.equal((await f.fail("agent-push", { worktree: path })).code, "hero-mismatch");
		writeFileSync(file, JSON.stringify({ homes: homes.homes.map((h) => ({ ...h, common: join(f.scoped, ".git") })) }));
		assert.equal((await f.fail("agent-push", { worktree: path })).code, "hero-mismatch");
		writeFileSync(file, record);
		const tip2 = f.commit(path, "feat: two", { "two.txt": "2\n" });
		assert.equal((await f.run("agent-push", { worktree: path })).new, tip2, "the true record still pushes");
		assert.ok(!existsSync(join(f.t.root, "ran")));
	} finally {
		f.t.done();
	}
});

test("a new file over katy's cap is refused before it is read: nothing goes", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		f.commit(path, "feat: big", { "big.bin": Buffer.alloc(CAPS.blob + 1).toString("latin1") });
		const refused = await f.fail("agent-push", { worktree: path });
		assert.equal(refused.code, "too-large");
		assert.equal(f.remoteTip(f.remote, agentBranch("ada-stone", f.sig)), null);
	} finally {
		f.t.done();
	}
});

test("no quadratic regex on what an agent writes: 200k spaces before a letter in a message, a run of -eyJ, scanned in under a second", async () => {
	const message = `feat: x\n\n${" ".repeat(200_000)}x\n`;
	const raw = Buffer.from(`tree ${"1".repeat(40)}\nauthor A <a@example.com> 1700000000 +0000\ncommitter A <a@example.com> 1700000000 +0000\n\n${message}`, "latin1");
	const jwtRun = "-eyJ".repeat(50_000);
	const start = Date.now();
	const parsed = rawCommit(raw);
	assert.equal(parsed.message.trimEnd(), message.trimEnd());
	assert.deepEqual(scanOutgoing({ patch: "", messages: [{ sha: "a".repeat(40), text: parsed.message }], blobs: [{ sha: "b".repeat(40), path: "j.txt", bytes: Buffer.from(jwtRun) }], paths: [jwtRun] }, [], [{ what: "the hero's checkout path", text: "/srv/hero" }]), []);
	assert.ok(!hasSecret(jwtRun, []));
	assert.ok(Date.now() - start < 1000, `took ${Date.now() - start} ms`);
	// hasJwt matches what the JWT shape matches.
	const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"].join(".");
	for (const [text, want] of [[jwt, true], [`x ${jwt} y`, true], [`-${jwt}`, true], [`a${jwt}`, false], ["eyJabcde.abcde", false], ["eyJabcd.abcde.abcde", false], ["eyJabcde.abcde.abcd", false], ["-eyJ-eyJabcde.abcde.abcde", true]] as const) {
		assert.equal(hasJwt(text), want, text);
		assert.equal(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/.test(text), want, `regex: ${text}`);
	}
	// And end to end: such a message goes through agent-push.
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		writeFileSync(join(f.t.root, "msg"), message);
		writeFileSync(join(path, "s.txt"), "s\n");
		sh(path, "add", "-A");
		sh(path, "-c", "user.email=test.pilot@example.com", "-c", "user.name=Test Pilot", "commit", "-q", "--cleanup=verbatim", "-F", join(f.t.root, "msg"));
		const at = Date.now();
		assert.equal((await f.run("agent-push", { worktree: path })).pushed, true);
		assert.ok(Date.now() - at < 10_000, `agent-push took ${Date.now() - at} ms`);
	} finally {
		f.t.done();
	}
});

test("a newline in a path can't hide a hero detail in it; a commit over katy's cap is refused", async () => {
	const f = await fixture();
	try {
		const scoped = (await f.run("agent", { name: "milo-voss", own: f.scoped, target: "work/dive" })).worktree as string;
		const sneaky = `x\n${f.main}/f.txt`;
		f.commit(scoped, "docs: one", { [sneaky]: "fine\n" });
		const refused = await f.fail("agent-push", { worktree: scoped });
		assert.equal(refused.code, "hero-detail");
		assert.ok((refused.details?.findings as { where: string; what: string }[]).some((x) => x.where === "a file or directory name" && x.what === "the hero's checkout path"));
		sh(scoped, "reset", "-q", "--hard", "origin/work/dive");
		writeFileSync(join(f.t.root, "big-msg"), `feat: big\n\n${"m".repeat(CAPS.commit + 1)}\n`);
		writeFileSync(join(scoped, "b.txt"), "b\n");
		sh(scoped, "add", "-A");
		sh(scoped, "-c", "user.email=test.pilot@example.com", "-c", "user.name=Test Pilot", "commit", "-q", "-F", join(f.t.root, "big-msg"));
		assert.equal((await f.fail("agent-push", { worktree: scoped })).code, "too-large");
		assert.equal(f.remoteTip(f.scopedRemote, agentBranch("milo-voss", f.sig)), null);
	} finally {
		f.t.done();
	}
});

test("an empty directory named after a hero detail, at the top or nested, is refused: trees are scanned too", async () => {
	const f = await fixture();
	try {
		const scoped = (await f.run("agent", { name: "milo-voss", own: f.scoped, target: "work/dive" })).worktree as string;
		const branch = agentBranch("milo-voss", f.sig);
		const g = (input: string, ...args: string[]) => spawnSync("git", ["-C", scoped, ...args], { encoding: "utf8", input }).stdout.trim();
		const base = sh(scoped, "rev-parse", "HEAD");
		const empty = g("", "mktree");
		const listing = g("", "ls-tree", "HEAD");
		const docs = g(`040000 tree ${empty}\t${HERO_ID}\n`, "mktree");
		for (const [label, extra] of [["top level", `040000 tree ${empty}\t${HERO_ID}`], ["nested", `040000 tree ${docs}\tdocs`]] as const) {
			const tree = g(`${listing}\n${extra}\n`, "mktree");
			const commit = spawnSync("git", ["-C", scoped, "-c", "user.email=test.pilot@example.com", "-c", "user.name=Test Pilot", "commit-tree", tree, "-p", base, "-m", "docs: empty dir"], { encoding: "utf8" }).stdout.trim();
			sh(scoped, "update-ref", `refs/heads/${branch}`, commit);
			const refused = await f.fail("agent-push", { worktree: scoped });
			assert.equal(refused.code, "hero-detail", label);
			assert.ok((refused.details?.findings as { where: string; what: string }[]).some((x) => x.where === "a file or directory name" && x.what === "the hero's id"), label);
			assert.equal(f.remoteTip(f.scopedRemote, branch), null, label);
		}
	} finally {
		f.t.done();
	}
});

test("a killed git's leftovers in katy's repo: stale locks and temp packs go; a fresh lock is named in the error", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const katy = join(f.main, ".nosedive", "local", "katy", "agent-git", "ada-stone", "hero.git");
		f.commit(path, "feat: one", { "one.txt": "1\n" });
		await f.run("agent-push", { worktree: path });
		const old = (Date.now() - STALE_MS - 60_000) / 1000;
		const stale = [join(katy, "packed-refs.lock"), join(katy, "refs", "remotes", "origin", "nosedive", "effort", "alpha.lock"), join(katy, "objects", "pack", "tmp_pack_abc123")];
		for (const file of stale) {
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, "");
			utimesSync(file, old, old);
		}
		const two = f.commit(path, "feat: two", { "two.txt": "2\n" });
		assert.equal((await f.run("agent-push", { worktree: path })).new, two, "stale leftovers don't stick the push");
		for (const file of stale) assert.ok(!existsSync(file), file);
		const fresh = join(katy, "refs", "remotes", "origin", "nosedive", "effort", "alpha.lock");
		writeFileSync(fresh, "");
		f.commit(path, "feat: three", { "three.txt": "3\n" });
		const held = await f.fail("agent-push", { worktree: path });
		assert.match(held.message, /alpha\.lock is held/);
		assert.ok(existsSync(fresh), "a fresh lock stays");
	} finally {
		f.t.done();
	}
});

test("one run at a time on a home: two agent-pushes at once both finish; a held lock is busy; a killed run's lock is taken over", async () => {
	const f = await fixture();
	const wait = HOME_LOCK.waitMs;
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const branch = agentBranch("ada-stone", f.sig);
		const tip = f.commit(path, "feat: one", { "one.txt": "1\n" });
		const both = await Promise.all([f.run("agent-push", { worktree: path }), f.run("agent-push", { worktree: path })]);
		assert.deepEqual(both.map((r) => r.pushed).sort(), [false, true], "one pushed, the other found it there");
		assert.equal(f.remoteTip(f.remote, branch), tip);
		const lock = join(f.main, ".nosedive", "local", "katy", "agent-git", "ada-stone", "hero.lock");
		assert.ok(!existsSync(lock), "released");
		mkdirSync(lock);
		HOME_LOCK.waitMs = 200;
		const two = f.commit(path, "feat: two", { "two.txt": "2\n" });
		const busy = await f.fail("agent-push", { worktree: path });
		assert.equal(busy.code, "busy");
		assert.equal(f.remoteTip(f.remote, branch), tip, "nothing pushed while it was held");
		const old = (Date.now() - STALE_MS - 60_000) / 1000;
		utimesSync(lock, old, old);
		assert.equal((await f.run("agent-push", { worktree: path })).new, two, "a killed run's lock is taken over");
		assert.ok(!existsSync(lock));
	} finally {
		HOME_LOCK.waitMs = wait;
		f.t.done();
	}
});

test("katy's environment reads no graft or shallow file, even one planted while it runs", () => {
	const dir = mkdtempSync(join(tmpdir(), "katy-graft-"));
	try {
		const repo = join(dir, "r.git");
		spawnSync("git", ["init", "-q", "--bare", repo]);
		const g = (env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync("git", [`--git-dir=${repo}`, ...args], { encoding: "utf8", env }).stdout.trim();
		const plain = { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.com" };
		const tree = g(plain, "mktree");
		const a = spawnSync("git", [`--git-dir=${repo}`, "commit-tree", tree, "-m", "a"], { encoding: "utf8", env: plain }).stdout.trim();
		const b = spawnSync("git", [`--git-dir=${repo}`, "commit-tree", tree, "-p", a, "-m", "b"], { encoding: "utf8", env: plain }).stdout.trim();
		const c = spawnSync("git", [`--git-dir=${repo}`, "commit-tree", tree, "-p", b, "-m", "c"], { encoding: "utf8", env: plain }).stdout.trim();
		mkdirSync(join(repo, "info"), { recursive: true });
		writeFileSync(join(repo, "info", "grafts"), `${c} ${a}\n`);
		assert.ok(!g(plain, "rev-list", c).includes(b), "armed: the graft hides b");
		const env = katyEnv(join(dir, "gitconfig"));
		assert.ok(g(env, ...ISOLATE, "rev-list", c).split("\n").includes(b), "katy's environment sees b");
		rmSync(join(repo, "info", "grafts"));
		writeFileSync(join(repo, "shallow"), `${b}\n`);
		assert.ok(!g(plain, "rev-list", c).includes(a), "armed: shallow hides a");
		assert.ok(g(env, ...ISOLATE, "rev-list", c).split("\n").includes(a), "katy's environment sees a");
		assert.equal(env.GIT_NO_LAZY_FETCH, "1");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("adopt checks the target against the current effort again: an old effort's branch is refused", async () => {
	const f = await fixture();
	try {
		const path = (await f.run("agent", { name: "ada-stone", own: "hero" })).worktree as string;
		const tip = f.commit(path, "feat: one", { "one.txt": "1\n" });
		await f.run("agent-push", { worktree: path });
		await createEffort(f.o, "beta");
		await switchEffort(f.o, "beta");
		const before = f.remoteTip(f.remote, f.effort);
		assert.equal((await f.fail("adopt", { agent: "ada-stone", reviewed: tip })).code, "not-target");
		assert.equal(f.remoteTip(f.remote, f.effort), before, "the old effort untouched");
	} finally {
		f.t.done();
	}
});

test("scanOutgoing, hasSecret, detailIn and adoptMessage", () => {
	assert.ok(hasSecret(`key ${FAKE_TOKEN}`, []));
	assert.ok(hasSecret("-----BEGIN OPENSSH PRIVATE KEY-----", []));
	assert.ok(hasSecret("x known-secret-value y", ["known-secret-value"]));
	assert.ok(!hasSecret("const token = mintToken();", []), "code that names a token isn't one");
	assert.equal(detailIn("by test-pilot today", [{ what: "the pilot's handle", text: "test-pilot", word: true }])?.what, "the pilot's handle");
	assert.equal(detailIn("by test-pilots", [{ what: "h", text: "test-pilot", word: true }]), null, "whole words only");
	const path = { what: "the hero's checkout path", text: "/srv/hero" };
	const email = { what: "a pilot's git email", text: "test-pilot@example.com", identity: true };
	const handle = { what: "the pilot's handle", text: "test-pilot", word: true, identity: true };
	const host = { what: "the host name", text: "build-box", word: true };
	const patch = `\x01${"d".repeat(40)}\n\ndiff --git a/a.ts b/a.ts\n--- /dev/null\n+++ b/a.ts\n@@ -0,0 +4,2 @@\n+fine\n+at /srv/hero\n`;
	const msg = [{ sha: "a".repeat(40), text: "feat: x\n\nSigned-off-by: Test <test-pilot@example.com>" }];
	assert.deepEqual(scanOutgoing({ patch, messages: msg }, [], [path, email]), [{ kind: "hero-detail", where: "a.ts:5", what: "the hero's checkout path", commit: "ddddddd" }], "a sign-off trailer isn't scanned");
	// `+++ ` is a header only between `diff --git` and the first `@@`: after it, an added line `++ ...` is content, scanned.
	const sneaky = `\x01${"d".repeat(40)}\ndiff --git a/a.ts b/a.ts\n+++ b/a.ts\n@@ -0,0 +1,2 @@\n+++ /srv/hero\n+ok\n`;
	assert.deepEqual(scanOutgoing({ patch: sneaky, messages: [] }, [], [path]).map((x) => x.where), ["a.ts:1"]);
	// A blob's raw bytes, binary too, are scanned; a finding the patch had for that file isn't repeated.
	const bin = Buffer.concat([Buffer.from([0, 1, 2, 255]), Buffer.from(` ${FAKE_TOKEN} `), Buffer.from([0])]);
	assert.deepEqual(scanOutgoing({ patch: "", messages: [], blobs: [{ sha: "e".repeat(40), path: "img.bin", bytes: bin }] }, [], []), [{ kind: "secret", where: "img.bin:1 (blob eeeeeee)", what: "a credential shape or a known secret" }]);
	const both = `\x01${"d".repeat(40)}\ndiff --git a/k.txt b/k.txt\n+++ b/k.txt\n@@ -0,0 +1 @@\n+${FAKE_TOKEN}\n`;
	assert.equal(scanOutgoing({ patch: both, messages: [], blobs: [{ sha: "e".repeat(40), path: "k.txt", bytes: Buffer.from(`${FAKE_TOKEN}\n`) }] }, [], []).length, 1);
	// On a public repo: file and directory names, and authors and committers (an identity detail aside: they name their owner).
	const idents = [{ sha: "f".repeat(40), field: "author", text: "Test Pilot <test-pilot@example.com>" }, { sha: "f".repeat(40), field: "committer", text: "dev <dev@build-box>" }];
	assert.deepEqual(scanOutgoing({ patch: "", messages: [], paths: ["docs/test-pilot/notes.md", "fine.md"], idents }, [], [path, email, handle, host]).map((x) => [x.where, x.what]), [["a file or directory name", "the pilot's handle"], ["commit fffffff committer", "the host name"]]);
	// A path is scanned for a secret on any repo, with no details too.
	assert.deepEqual(scanOutgoing({ patch: "", messages: [], paths: [`keys/${FAKE_TOKEN}.txt`] }, [], []).map((x) => [x.kind, x.where]), [["secret", "a file or directory name"]]);
	// Every commit header but tree and parent is scanned: a gpgsig, a custom header, a merged tag's lines.
	const rawText = `tree ${"1".repeat(40)}\nparent ${"2".repeat(40)}\nauthor Test Pilot <test-pilot@example.com> 1700000000 +0000\ncommitter Test Pilot <test-pilot@example.com> 1700000000 +0000\nx-note at /srv/hero\ngpgsig -----BEGIN PGP SIGNATURE-----\n ${FAKE_TOKEN}\n -----END PGP SIGNATURE-----\nmergetag object ${"3".repeat(40)}\n tagger Test Pilot <test-pilot@example.com> 1700000000 +0000\n\nfeat: x\n`;
	const parsed = rawCommit(Buffer.from(rawText, "latin1"));
	assert.deepEqual(parsed.idents.map((i) => i.field), ["author", "committer", "mergetag tagger"]);
	assert.ok(!parsed.headers.some((h) => h.field === "tree" || h.field === "parent"));
	const sha = "f".repeat(40);
	assert.deepEqual(scanOutgoing({ patch: "", messages: [], headers: parsed.headers.map((h) => ({ sha, ...h })), idents: parsed.idents.map((i) => ({ sha, ...i })) }, [], [path, email]).map((x) => [x.kind, x.where]), [["hero-detail", "commit fffffff x-note header"], ["secret", "commit fffffff gpgsig header"]]);
	// A sign-off's name and email may hold an identity detail; the rest of its line is scanned.
	const signed = (line: string) => scanOutgoing({ patch: "", messages: [{ sha: "a".repeat(40), text: `feat: x\n\n${line}` }] }, [], [path, email, handle]).map((x) => x.what);
	assert.deepEqual(signed("Signed-off-by: test-pilot <test-pilot@example.com>"), []);
	assert.deepEqual(signed("Signed-off-by: Test <test-pilot@example.com> from /srv/hero"), ["the hero's checkout path"]);
	assert.deepEqual(signed("Co-authored-by: /srv/hero <x@example.com>"), ["the hero's checkout path"]);
	// A diff header's path is scanned too.
	assert.deepEqual(scanOutgoing({ patch: `\x01${"d".repeat(40)}\ndiff --git "a/x\\n/srv/hero/f" "b/x\\n/srv/hero/f"\n`, messages: [] }, [], [path]).map((x) => x.where), ["a file or directory name"]);
	// A .gitattributes or .gitmodules as any file system takes it.
	for (const name of [".gitattributes", "a/.GitAttributes", ".gitattributes. ", ".git\u200cattributes", ".gitattributes::$DATA", "GITATT~1", "gi7d29~2"]) assert.equal(gitSpecial(name), "attributes", JSON.stringify(name));
	for (const name of [".gitmodules", ".GITMODULES..", ".git\ufeffmodules", "gitmod~1", "GI7EBA~1"]) assert.equal(gitSpecial(name), "modules", JSON.stringify(name));
	for (const name of ["gitattributes", ".gitattributes.txt", "x.gitmodules", "README.md"]) assert.equal(gitSpecial(name), null, JSON.stringify(name));
	const one = adoptMessage([{ sha: "b".repeat(40), subject: "feat: a", text: "feat: a\n\nbody" }], "nosedive/katy/agent/x.abcdef", "c".repeat(40));
	assert.equal(one, `feat: a\n\nbody\n\nAdopted-from: nosedive/katy/agent/x.abcdef ${"c".repeat(40)}\n`);
});

test("hook install adds the one allow entry for katy:agent-push, once", () => {
	const dir = mkdtempSync(join(tmpdir(), "katy-allow-"));
	try {
		const hero = { dir, id: HERO_ID, name: "h", title: null, local: join(dir, ".nosedive", "local") };
		installClaudeHooks(hero);
		installClaudeHooks(hero);
		const settings = JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8")) as { permissions: { allow: string[] } };
		assert.deepEqual(settings.permissions.allow, ["Bash(npx -y nosedive@dev katy:agent-push *)"]);
		assert.equal(agentPushAllow("nosedive"), "Bash(nosedive katy:agent-push *)");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
