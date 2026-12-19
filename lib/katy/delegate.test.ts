import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { codex } from "./delegate-codex.ts";
import { detectLimit, type Launch } from "./delegate-harness.ts";
import { OPENCODE_MESSAGE, opencode, opencodeConfig, opencodeReport } from "./delegate-opencode.ts";
import { composeBrief, delegateRuns, featChecks, readStatus, resolveTree, type RunDeps, runDelegate, seatOps, startDelegate, viaShell, wearsWork } from "./delegate.ts";
import { findHero } from "./hero.ts";
import { pidAlive, readSeats, rosterView } from "./roster.ts";
import { makeHero, tempDir } from "./test-hero.ts";

const FEAT = "01a29030-0000-7000-8000-0000000000f1";
const SHELL = { ...process.env, NOSEDIVE_HERO: "", KATY_SESSION: undefined, KATY_TOKEN: undefined };

const gitIn = (dir: string, ...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });

/** A hero with a feat, and a work tree outside it (a dock's clone, as katy's layout keeps one). */
function setup(feat = `---\nkind: feat\nid: ${FEAT}\nname: tiny-feat\ngist: "A trivial feat"\n---\n\n# Tiny feat\n\n## Goal\n\nWrite HELLO.md.\n\n## Done when\n\n- [ ] HELLO.md says hello.\n- [ ] npm test passes.\n`) {
	const dir = makeHero();
	writeFileSync(join(dir, "kb", `${FEAT}.md`), feat);
	const tree = tempDir("katy-tree-");
	gitIn(tree, "init", "-q", "-b", "main");
	writeFileSync(join(tree, "README.md"), "tree\n");
	gitIn(tree, "add", "-A");
	gitIn(tree, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "seed");
	return { dir, hero: findHero(dir, SHELL), tree };
}

test("delegate: the brief, for a plain hero (the feat inline), and a work or legacy hero (nosedive jump)", async () => {
	const { hero, tree } = setup();
	const opts = { feat: FEAT, seat: "ada-stone", tree, env: SHELL };
	const { buildBrief } = await import("./delegate.ts");
	const plain = await buildBrief(hero, opts);
	assert.match(plain.text, /^## Zerostars\n/, "the Zerostars block opens it");
	assert.match(plain.text, new RegExp(`\\nFeat: tiny-feat \\(${FEAT}\\)\\n`));
	assert.match(plain.text, /You are a subagent doing this task yourself\. Do not delegate\.\nYou are ada-stone\.\nYour worktree: /);
	assert.match(plain.text, /The feat's brief, in full[\s\S]*### Goal\n\nWrite HELLO\.md\./, "inline, its headings under the brief's");
	assert.doesNotMatch(plain.text, /nosedive jump/);
	assert.match(plain.text, /## Checks\n\n- npm test passes\.\n/, "the checks the feat names");
	assert.match(plain.text, /git commit -s[\s\S]*No Co-Authored-By trailer[\s\S]*Never push/);
	assert.match(plain.text, /## Report\n\nFinish with a short report/);
	// A hero wearing nosedive-work: its root links the work repo's doc as a cape.
	for (const [name, origin] of [["work", "nosedive-work"], ["legacy", "nosedive-legacy"]] as const) {
		const { dir, hero: worn, tree: t2 } = setup();
		mkdirSync(join(dir, ".nosedive", "repos"), { recursive: true });
		writeFileSync(join(dir, ".nosedive", "repos", "01a15ba8-0bff-7ce3-83dc-e08af3633e26.md"), `---\nkind: repo\nid: 01a15ba8-0bff-7ce3-83dc-e08af3633e26\nname: ${name}\nmeta:\n  remotes:\n    origin: https://github.com/KnowBoss/${origin}.git\n---\n`);
		const root = join(dir, "kb", "01a25325-0000-7000-8000-000000000001.md");
		writeFileSync(root, readFileSync(root, "utf8").replace("gist:", "links:\n  - .nosedive/repos/01a15ba8-0bff-7ce3-83dc-e08af3633e26.md:\n      rel: .cape\ngist:"));
		assert.equal(wearsWork(dir), true, name);
		const brief = await buildBrief(worn, { ...opts, tree: t2 });
		assert.match(brief.text, new RegExp(`Run \`NOSEDIVE_HERO=.* npx -y nosedive@dev jump ${FEAT}\` and follow its instructions\\.`));
		assert.doesNotMatch(brief.text, /The feat's brief, in full/);
	}
	// A feat's own ## Checks wins; with none and no checks in its Done when, the standing default.
	assert.deepEqual(featChecks("# F\n\n## Checks\n\n- npm test\n- tsc --noEmit\n\n## Done when\n\n- [ ] x\n"), ["- npm test", "- tsc --noEmit"]);
	assert.match(composeBrief({ feat: { id: FEAT, name: "f", path: "p", text: "# F\n" }, zerostars: "## Zerostars\n", work: false, seat: "s", tree: "t", hero: "h" }), /## Checks\n\n- Run the repo's tests and typecheck/);
	// Never free text.
	await assert.rejects(buildBrief(hero, { ...opts, feat: "01a29030-0000-7000-8000-00000000dead" }), (e: { code?: string }) => e.code === "no-feat");
});

test("delegate: the tree, by --tree or katy's thread layout, never the hero's main checkout", () => {
	const { dir, hero, tree } = setup();
	assert.equal(resolveTree(hero, { feat: FEAT, tree }), resolveTree(hero, { feat: FEAT, tree: join(tree, ".") }));
	assert.throws(() => resolveTree(hero, { feat: FEAT, tree: dir }), (e: { code?: string }) => e.code === "main-checkout");
	assert.throws(() => resolveTree(hero, { feat: FEAT, tree: join(dir, "kb") }), (e: { code?: string }) => e.code === "main-checkout", "a folder of the main checkout is the main checkout");
	// The thread's tree: ~/.nosedive/docks/<hero-id>/<thread-id>/workspace/<repo>.
	const home = tempDir("katy-home-");
	const env = { ...SHELL, NOSEDIVE_USER_DIR: home };
	const thread = "6bb6e39b-5723-494c-bcd2-c0572119ed58";
	assert.throws(() => resolveTree(hero, { feat: FEAT, thread, env }), (e: { code?: string; message: string }) => e.code === "no-tree" && /Make one/.test(e.message) && /never builds in the hero's main checkout/.test(e.message));
	assert.throws(() => resolveTree(hero, { feat: FEAT, env }), (e: { code?: string }) => e.code === "no-tree");
	const repo = join(home, "docks", hero.id, thread, "workspace", "katy");
	mkdirSync(repo, { recursive: true });
	gitIn(repo, "init", "-q", "-b", "main");
	assert.equal(resolveTree(hero, { feat: FEAT, thread, env }).replace(/\\/g, "/").toLowerCase(), repo.replace(/\\/g, "/").toLowerCase());
	// A thread carrying the feat finds it too.
	assert.match(resolveTree(hero, { feat: FEAT, threads: [{ id: thread, feat: { id: FEAT } }], env }).replace(/\\/g, "/"), /workspace\/katy$/);
	// Several repos there: --tree picks.
	gitIn(join(home, "docks", hero.id, thread, "workspace", "other"), "init", "-q");
	mkdirSync(join(home, "docks", hero.id, thread, "workspace", "other"), { recursive: true });
	gitIn(join(home, "docks", hero.id, thread, "workspace", "other"), "init", "-q");
	assert.throws(() => resolveTree(hero, { feat: FEAT, thread, env }), (e: { code?: string }) => e.code === "several-trees");
});

const JOB = { tree: "/t", model: "m/x", brief: "# brief\nline two", briefFile: "/t/b/brief.md", reportFile: "/t/b/report.md", dirs: ["C:/extra"] };

test("delegate: opencode's command line (brief as a file, one-line message, permissions, never --auto)", () => {
	const start = opencode.start(JOB);
	assert.equal(start.cmd, "opencode");
	assert.deepEqual(start.args, ["run", OPENCODE_MESSAGE, "--dir", "/t", "-m", "m/x", "--format", "json", "-f", "/t/b/brief.md"]);
	assert.ok(!OPENCODE_MESSAGE.includes("\n"), "one line: opencode's Windows launcher cuts a message at its first newline");
	assert.ok(!start.args.includes("--auto"));
	assert.equal(start.cwd, "/t");
	assert.deepEqual(JSON.parse(start.env.OPENCODE_CONFIG_CONTENT!), { permission: { external_directory: { "*": "deny", "C:/extra/**": "allow", "C:\\extra\\**": "allow" } } });
	assert.deepEqual(JSON.parse(opencodeConfig([])), { permission: { external_directory: { "*": "deny" } } });
	const resume = opencode.resume(JOB);
	assert.deepEqual(resume.args.slice(2), ["--dir", "/t", "-m", "m/x", "--format", "json", "--continue"]);
	assert.ok(!resume.args.includes("--auto") && !resume.args.includes("-f"));
	// Its report: the last assistant message's text from --format json.
	const events = [
		{ type: "text", part: { type: "text", messageID: "a", text: "working" } },
		{ type: "tool_use", part: { type: "tool" } },
		{ type: "text", part: { type: "text", messageID: "b", text: "## Report" } },
		{ type: "text", part: { type: "text", messageID: "b", text: "All done." } },
	].map((e) => JSON.stringify(e)).join("\n");
	assert.equal(opencodeReport(events), "## Report\n\nAll done.");
	assert.equal(opencodeReport("plain text\n"), "plain text");
});

test("delegate: opencode's model check asks opencode models (probe injected)", async () => {
	const calls: string[][] = [];
	const probe = async (cmd: string, args: string[]) => (calls.push([cmd, ...args]), { ok: true, out: "github-copilot/claude-haiku-5.5\nopenai/gpt-5\n" });
	assert.equal(await opencode.checkModel("github-copilot/claude-haiku-5.5", probe), null);
	assert.match(String(await opencode.checkModel("nope/model", probe)), /doesn't offer nope\/model/);
	assert.deepEqual(calls[0], ["opencode", "models"]);
});

test("delegate: codex's command line (workspace-write, network, extra dirs, -o report, stdin closed) and its resume", () => {
	const start = codex.start(JOB);
	assert.deepEqual([start.cmd, ...start.args], ["codex", "exec", "-m", "m/x", "-C", "/t", "-s", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", "--add-dir", "C:/extra", "-o", "/t/b/report.md", "# brief\nline two"]);
	const resume = codex.resume(JOB);
	assert.deepEqual(resume.args.slice(0, 5), ["exec", "resume", "--last", "-m", "m/x"]);
	assert.equal(resume.cwd, "/t", "resume --last picks the newest session started in the tree");
	assert.ok(resume.args.includes("-o"));
	assert.equal(codex.report("anything"), null, "codex writes report.md itself");
});

test("delegate: a .cmd shim runs through cmd.exe on Windows, an .exe and anything elsewhere directly", () => {
	const l: Launch = { cmd: "opencode", args: ["run", "-m", "a/b", "Read the brief."], env: {}, cwd: "/" };
	const win = viaShell(l, "win32");
	assert.deepEqual(win.args.slice(0, 3), ["/d", "/s", "/c"]);
	assert.equal(win.args[3], `"opencode run -m a/b "Read the brief.""`);
	assert.equal(win.verbatim, true);
	assert.deepEqual(viaShell({ ...l, cmd: "C:/x/codex.exe" }, "win32"), { cmd: "C:/x/codex.exe", args: l.args, verbatim: false });
	assert.deepEqual(viaShell(l, "linux"), { cmd: "opencode", args: l.args, verbatim: false });
});

/** Codex's usage-limit message, as captured from a run that hit it. */
const CODEX_LIMIT = "[2026-12-19T22:10:03] ERROR: You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 6:42 PM.\n";

test("delegate: usage limits and when they reset, from captured harness output", () => {
	const now = new Date(2026, 11, 19, 15, 0).getTime();
	const at = detectLimit(CODEX_LIMIT, now);
	assert.equal(at?.until.getTime(), new Date(2026, 11, 19, 18, 42).getTime());
	assert.match(at!.line, /You've hit your usage limit/);
	// Past the time today: tomorrow.
	assert.equal(detectLimit(CODEX_LIMIT, new Date(2026, 11, 19, 19, 0).getTime())?.until.getTime(), new Date(2026, 11, 20, 18, 42).getTime());
	// With a date.
	assert.equal(detectLimit("You've hit your usage limit. try again at Dec 21st, 2026 9:05 AM.", now)?.until.getTime(), new Date(2026, 11, 21, 9, 5).getTime());
	// Relative, and none named (an hour).
	assert.equal(detectLimit("Error: rate limit exceeded, try again in 2 hours", now)?.until.getTime(), now + 2 * 3_600_000);
	assert.equal(detectLimit("quota exceeded", now)?.until.getTime(), now + 3_600_000);
	assert.equal(detectLimit("all good\n", now), null);
});

/** A run's folder as startDelegate leaves it, with the runner injected (never a real process). */
async function started(extra: { thread?: string | null } = {}) {
	const { dir, hero, tree } = setup();
	const runners: string[] = [];
	const result = await startDelegate(hero, { feat: FEAT, harness: "codex", tree, env: SHELL, ...extra }, { startRunner: (runDir) => (runners.push(runDir), process.pid), probe: async () => ({ ok: true, out: "" }) });
	return { dir, hero, tree, result, runners };
}

test("delegate: a captured Codex usage limit makes the run limited, schedules the resume, then it resumes the same session to done", async () => {
	const { hero, result } = await started({ thread: "t-1" });
	const launches: Launch[] = [];
	const states: string[] = [];
	const slept: number[] = [];
	const posts: string[] = [];
	const seat: string[] = [];
	let clock = new Date(2026, 11, 19, 15, 0).getTime();
	const deps: RunDeps = {
		now: () => clock,
		runHarness: async (launch) => {
			launches.push(launch);
			if (launches.length === 1) return { code: 1, stdout: "", stderr: CODEX_LIMIT };
			writeFileSync(result.dir + "/report.md", "## Report\n\nDone.\n");
			return { code: 0, stdout: "", stderr: "" };
		},
		sleep: async (ms) => {
			states.push(readStatus(result.dir)!.state);
			slept.push(ms);
			clock += ms;
		},
		post: async (thread, text) => posts.push(`${thread}: ${text}`),
		seat: { waiting: (what) => seat.push(`waiting ${what}`), resumed: () => seat.push("resumed"), free: () => seat.push("free") },
	};
	const done = await runDelegate(result.dir, deps);
	assert.equal(done.error, null);
	assert.deepEqual(states, ["limited"], "limited while it sleeps");
	assert.equal(slept[0], 3 * 3_600_000 + 42 * 60_000, "until 6:42 PM");
	assert.deepEqual(launches.map((l) => l.args.slice(0, 3)), [["exec", "-m", "gpt-5.6-sol"], ["exec", "resume", "--last"]]);
	assert.equal(done.state, "done");
	assert.equal(done.exitCode, 0);
	assert.equal(done.attempts, 2);
	assert.equal(done.report, result.dir + "/report.md".replace(/\//g, process.platform === "win32" ? "\\" : "/"));
	assert.ok(done.endedAt);
	assert.deepEqual(seat, [`waiting usage limit until ${new Date(2026, 11, 19, 18, 42).toISOString()}`, "resumed", "free"]);
	assert.equal(posts.length, 3);
	assert.match(posts[0]!, /^t-1: Started: codex/);
	assert.match(posts[1]!, /^t-1: Limited until .*it resumes then/);
	assert.match(posts[2]!, /^t-1: Done, report ready: /);
	// --status lists it.
	assert.deepEqual(delegateRuns(hero).map((r) => [r.run, r.state]), [[result.run, "done"]]);
});

test("delegate: status transitions: running, then failed on a non-zero exit; limited past its tries fails; no thread, no posts", async () => {
	const { result } = await started();
	assert.equal(readStatus(result.dir)!.state, "running");
	let posted = 0;
	const failed = await runDelegate(result.dir, { runHarness: async () => ({ code: 2, stdout: "", stderr: "boom" }), post: async () => posted++, seat: { waiting() {}, resumed() {}, free() {} } });
	assert.deepEqual([failed.state, failed.exitCode, failed.error], ["failed", 2, "codex exited 2."]);
	assert.equal(posted, 0, "no --thread, nothing posted");
	const again = await started();
	const job = JSON.parse(readFileSync(join(again.result.dir, "job.json"), "utf8"));
	writeFileSync(join(again.result.dir, "job.json"), JSON.stringify({ ...job, tries: 1 }));
	const limited = await runDelegate(again.result.dir, { runHarness: async () => ({ code: 1, stdout: CODEX_LIMIT, stderr: "" }), sleep: async () => undefined, seat: { waiting() {}, resumed() {}, free() {} } });
	assert.deepEqual([limited.state, limited.attempts], ["failed", 2]);
	assert.match(String(limited.error), /Still limited after 1 resume/);
	// A run that finished and reported is never taken for a limit, whatever its work said.
	const fine = await started();
	const ok = await runDelegate(fine.result.dir, { runHarness: async () => (writeFileSync(join(fine.result.dir, "report.md"), "usage limit docs updated\n"), { code: 0, stdout: "", stderr: "" }), seat: { waiting() {}, resumed() {}, free() {} } });
	assert.equal(ok.state, "done");
});

test("delegate: a seat holds any harness: bound busy with its harness and pid, waiting on a limit, freed on exit, a dead one flagged", async () => {
	const { dir, hero, tree, result, runners } = await started();
	assert.deepEqual(runners, [result.dir]);
	assert.ok(existsSync(join(result.dir, "brief.md")) && existsSync(join(result.dir, "status.json")) && existsSync(join(result.dir, "job.json")));
	assert.equal(result.state, "running");
	assert.equal(result.pid, process.pid);
	assert.equal(gitIn(tree, "status", "--porcelain").stdout, "", "the run's folder stays out of the tree's commits");
	let entry = rosterView(hero).roster.find((r) => r.name === "ada-stone")!;
	assert.deepEqual([entry.busy, entry.harness, entry.pid, entry.run, entry.dead, entry.worktree?.feat], [true, "codex", process.pid, result.run, false, FEAT]);
	assert.equal(entry.worktree?.path.replace(/\\/g, "/").toLowerCase(), tree.replace(/\\/g, "/").toLowerCase());
	// No other seat is free: the next delegate is refused.
	await assert.rejects(startDelegate(hero, { feat: FEAT, harness: "codex", tree, env: SHELL }, { startRunner: () => 1, probe: async () => ({ ok: true, out: "" }) }), (e: { code?: string }) => e.code === "roster-full");
	// Waiting on a usage limit, however long, while its process lives.
	const ops = seatOps(hero, { seat: "ada-stone", run: result.run });
	ops.waiting("usage limit until 6:42 PM");
	entry = rosterView(hero, Date.now() + 5 * 3_600_000).roster.find((r) => r.name === "ada-stone")!;
	assert.deepEqual(entry.waiting?.what, "usage limit until 6:42 PM");
	ops.resumed();
	// Freed when the run ends.
	ops.free();
	entry = rosterView(hero).roster.find((r) => r.name === "ada-stone")!;
	assert.deepEqual([entry.busy, entry.harness, entry.pid], [false, "native", null]);
	assert.deepEqual(readSeats(hero), []);
	// A seat whose process died: flagged dead, and katy:agent --done frees it.
	const gone = spawnSync(process.execPath, ["-e", "0"]).pid!;
	const next = await startDelegate(hero, { feat: FEAT, harness: "opencode", tree, env: SHELL }, { startRunner: () => gone, probe: async () => ({ ok: true, out: "github-copilot/claude-opus-5.5\n" }) });
	entry = rosterView(hero).roster.find((r) => r.name === "ada-stone")!;
	assert.deepEqual([entry.busy, entry.harness, entry.pid, entry.dead], [true, "opencode", gone, true]);
	assert.equal(next.model, "github-copilot/claude-opus-5.5", "opencode's default model");
	await runCommand("agent", { name: "ada-stone", done: true }, { cwd: dir, env: SHELL });
	assert.deepEqual([rosterView(hero).roster[0]!.busy, readSeats(hero).length], [false, 0]);
});

test("delegate: a process is alive unless kill(pid, 0) says ESRCH (EPERM is alive, as on Windows)", () => {
	const fail = (code: string) => () => {
		throw Object.assign(new Error(code), { code });
	};
	assert.equal(pidAlive(1234, () => true), true);
	assert.equal(pidAlive(1234, fail("EPERM")), true);
	assert.equal(pidAlive(1234, fail("ESRCH")), false);
	assert.equal(pidAlive(0, () => true), false);
	assert.equal(pidAlive(process.pid), true);
});

test("delegate: the default harness and model come from the hero's katy config", async () => {
	const { dir, hero, tree } = setup();
	writeFileSync(join(dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-stone, milo-hart]\n  delegate.harness: codex\n  delegate.models.codex: gpt-test\n  delegate.dirs: [C:/shared]\n  delegate.tries: 2\n");
	const r = await startDelegate(hero, { feat: FEAT, tree, env: SHELL, seat: "milo-hart" }, { startRunner: () => process.pid, probe: async () => ({ ok: true, out: "" }) });
	assert.deepEqual([r.harness, r.model, r.seat], ["codex", "gpt-test", "milo-hart"]);
	const job = JSON.parse(readFileSync(join(r.dir, "job.json"), "utf8"));
	assert.deepEqual([job.dirs, job.tries], [["C:/shared"], 2]);
	// Through the command too, with --status after.
	const env = { cwd: dir, env: SHELL, delegate: { startRunner: () => process.pid, probe: async () => ({ ok: true, out: "m/one\n" }) } };
	// One run per tree: the second goes to a tree of its own.
	await assert.rejects(runCommand("delegate", { feat: FEAT, harness: "opencode", model: "m/one", tree }, env), (e: { code?: string }) => e.code === "taken");
	const tree2 = setup().tree;
	const via = await runCommand("delegate", { feat: FEAT, harness: "opencode", model: "m/one", tree: tree2 }, env);
	assert.equal((via.delegated as { seat: string }).seat, "ada-stone");
	assert.match(String(via.next), /katy:delegate --status/);
	const listed = await runCommand("delegate", { status: true }, env);
	assert.equal((listed.runs as unknown[]).length, 2);
	await assert.rejects(runCommand("delegate", { feat: FEAT, harness: "opencode", model: "nope/x", tree: setup().tree }, env), (e: { code?: string }) => e.code === "bad-model");
	await assert.rejects(runCommand("delegate", { feat: FEAT, harness: "claude" }, env), (e: { code?: string }) => e.code === "invalid");
});
