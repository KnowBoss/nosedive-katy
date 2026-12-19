// katy:delegate (goal katy-delegate): hands a feat to an external harness (opencode, codex) with one command. The brief
// is built mechanically, the harness runs detached in the background in the feat's tree, a usage limit is slept off and
// the same session resumed, and the run's status and report land in `<tree>/.nosedive/local/delegate/<run-id>/`.
//
// The command (startDelegate) writes the run's folder, binds a roster seat to it and starts the runner
// (delegate-run.ts, runDelegate here) as a detached process that outlives it. Every spawn is injected, so tests never
// start a harness.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { docRef } from "./asker.ts";
import { KatyError, type KatyThread } from "./channel.ts";
import { type Adapter, type AdapterJob, detectLimit, HARNESSES, harnessNames, type Launch, type Probe } from "./delegate-harness.ts";
import { git, type Hero, nosediveHome } from "./hero.ts";
import { bindSeat, freeSeat, katySetting, markWaiting, dropWaits, releaseSeat, seatPid } from "./roster.ts";
import { gatherZerostars, type GatherOpts, zerostarsText } from "./zerostar-tiers.ts";

/** The harness when neither --harness nor the config's `delegate.harness` names one: opencode, by the pilot's rule (through 2026-12-31). */
export const DEFAULT_HARNESS = "opencode";
/** How many times a run resumes after a usage limit before it gives up (config `delegate.tries`). */
export const DEFAULT_TRIES = 5;

export type RunState = "running" | "limited" | "done" | "failed";

/** A run's status.json. */
export type RunStatus = {
	run: string;
	state: RunState;
	harness: string;
	model: string;
	feat: { id: string; name: string };
	seat: string;
	tree: string;
	dir: string;
	thread: string | null;
	pid: number | null;
	exitCode: number | null;
	startedAt: string;
	updatedAt: string;
	endedAt: string | null;
	/** Launches so far: the first, then one per resume. */
	attempts: number;
	limitedUntil: string | null;
	limitLine: string | null;
	error: string | null;
	report: string | null;
};

/** What the runner needs, beside status.json: job.json. */
export type RunJob = AdapterJob & { run: string; dir: string; hero: string; harness: string; seat: string; tries: number; thread: string | null; feat: { id: string; name: string } };

// ---- settings

/** The hero's katy config for delegate: `delegate.harness`, `delegate.models.<harness>`, `delegate.dirs`, `delegate.tries`. */
export function delegateConfig(hero: Pick<Hero, "local">) {
	const raw = katySetting(hero, "delegate.tries");
	const tries = raw === null ? NaN : Number(raw);
	return {
		harness: katySetting(hero, "delegate.harness"),
		model: (harness: string) => katySetting(hero, `delegate.models.${harness}`),
		dirs: (katySetting(hero, "delegate.dirs") ?? "").split("\n").map((d) => d.trim()).filter(Boolean),
		tries: Number.isInteger(tries) && tries >= 0 ? tries : DEFAULT_TRIES,
	};
}

// ---- the tree

const real = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
};

/** The repos under a thread's dock's `workspace/` (each a git checkout). */
function workspaceRepos(dock: string): string[] {
	const ws = join(dock, "workspace");
	try {
		return readdirSync(ws, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(ws, e.name, ".git"))).map((e) => join(ws, e.name)).sort();
	} catch {
		return [];
	}
}

/**
 * Where the run builds: `--tree`, else the tree of the thread given (`--thread`) or of a thread that carries the feat,
 * by katy's layout (`~/.nosedive/docks/<hero-id>/<thread-id>`, its repo the one checkout under `workspace/`). Refused
 * when none exists (`no-tree`, saying how to make one), when a dock holds several repos (`--tree` picks), and always on
 * the hero's main checkout (`main-checkout`).
 */
export function resolveTree(hero: Pick<Hero, "dir" | "id">, opts: { tree?: string | null; thread?: string | null; feat: string; threads?: Pick<KatyThread, "id" | "feat">[]; cwd?: string; env?: NodeJS.ProcessEnv }): string {
	let tree: string | null = null;
	if (opts.tree) {
		tree = resolve(opts.cwd ?? process.cwd(), opts.tree);
		if (!existsSync(tree)) throw new KatyError(`--tree ${opts.tree} is missing.`, 404, "no-tree");
	} else {
		const ids = [...new Set([...(opts.thread ? [opts.thread] : []), ...(opts.threads ?? []).filter((t) => t.feat?.id === opts.feat).map((t) => t.id)])];
		const base = join(nosediveHome(opts.env), "docks", hero.id);
		for (const id of ids) {
			const repos = workspaceRepos(join(base, id));
			if (repos.length > 1) throw new KatyError(`The thread's tree ${join(base, id)} holds ${repos.length} repos (${repos.map((r) => r.slice(r.lastIndexOf("workspace"))).join(", ")}): pick one with --tree.`, 409, "several-trees");
			if (repos.length === 1) {
				tree = repos[0]!;
				break;
			}
		}
		if (!tree) {
			const where = ids.length ? `No thread tree exists for ${ids.map((id) => join(base, id)).join(" or ")}` : `The feat has no thread, so it has no thread tree under ${base}`;
			throw new KatyError(`${where}. Make one: dock the repo into the thread's tree (~/.nosedive/docks/<hero-id>/<thread-id>/workspace/<repo>, on a feat branch), or cut a worktree, and pass it with --tree. katy:delegate never builds in the hero's main checkout.`, 404, "no-tree");
		}
	}
	const top = git(tree, "rev-parse", "--show-toplevel");
	if (!top.ok || !top.out) throw new KatyError(`${tree} isn't a git work tree: make one first (a dock, a clone or a worktree).`, 400, "no-tree");
	if (real(top.out) === real(hero.dir)) throw new KatyError(`${tree} is the hero's main checkout, which is katy's: katy:delegate never builds there. Cut a worktree or use the thread's tree.`, 400, "main-checkout");
	return resolve(top.out);
}

// ---- the brief

/** Whether the hero wears nosedive-work or nosedive-legacy: a `.cape` link of its root to that repo's doc. */
export function wearsWork(heroDir: string): boolean {
	const config = existsSync(join(heroDir, ".nosedive", "config.yaml")) ? readFileSync(join(heroDir, ".nosedive", "config.yaml"), "utf8") : "";
	const root = /^roots:\s*\r?\n\s*-\s*(?:root:\s*)?(\S+)/m.exec(config)?.[1];
	if (!root || !existsSync(join(heroDir, root))) return false;
	const text = readFileSync(join(heroDir, root), "utf8");
	const capes = [...text.matchAll(/^\s*-\s*["']?([^\s"':]+\.md)["']?:\s*\r?\n\s+rel:\s*\.cape\b/gm)].map((m) => m[1]!);
	return capes.some((path) => {
		const file = join(heroDir, path);
		if (!existsSync(file)) return false;
		const doc = readFileSync(file, "utf8");
		return /nosedive-(?:work|legacy)(?:\.git)?\b/.test(doc) || /^name:\s*["']?(?:work|legacy|nosedive-work|nosedive-legacy)["']?\s*$/m.test(doc);
	});
}

/** The body of a doc's `## <title>` section (to the next `## `), else null. */
function section(body: string, title: RegExp): string | null {
	const lines = body.split(/\r?\n/);
	const at = lines.findIndex((l) => /^##\s/.test(l) && title.test(l.replace(/^##\s+/, "")));
	if (at < 0) return null;
	let end = at + 1;
	while (end < lines.length && !/^##\s/.test(lines[end]!)) end++;
	return lines.slice(at + 1, end).join("\n").trim() || null;
}

/** The standing checks a feat names: its `## Checks` section, else its Done when lines about tests, typecheck or lint. */
export function featChecks(text: string): string[] {
	const own = section(text, /^checks\b/i);
	if (own) return own.split(/\r?\n/).filter((l) => l.trim());
	const done = section(text, /^done when\b/i) ?? "";
	return done.split(/\r?\n/).filter((l) => /\b(tests?|typecheck|tsc|lint|npm (?:run )?test|build)\b/i.test(l)).map((l) => l.replace(/^\s*-\s*\[[ x]\]\s*/i, "- "));
}

export type BriefInput = { feat: { id: string; name: string; path: string; text: string }; zerostars: string; work: boolean; seat: string; tree: string; hero: string };

/**
 * The brief, built mechanically: the feat's Zerostars block word for word, the feat line, the subagent template, then
 * `nosedive jump <quid>` (a hero wearing nosedive-work or nosedive-legacy) or the feat's brief inline, the standing
 * checks the feat names, the commit rules and the report format.
 */
export function composeBrief(b: BriefInput): string {
	const checks = featChecks(b.feat.text);
	const work = b.work
		? `Run \`NOSEDIVE_HERO=${b.tree} npx -y nosedive@dev jump ${b.feat.id}\` and follow its instructions.`
		: `The feat's brief, in full (from ${b.feat.path}):\n\n${b.feat.text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, "").trim().replace(/^(#+)/gm, "$1##")}`;
	return [
		b.zerostars.trimEnd(),
		"",
		`Feat: ${b.feat.name} (${b.feat.id})`,
		"",
		"You are a subagent doing this task yourself. Do not delegate.",
		`You are ${b.seat}.`,
		`Your worktree: ${b.tree}`,
		`The hero: ${b.hero} (read only: never build in it).`,
		"",
		"## The work",
		"",
		work,
		"",
		"## Checks",
		"",
		...(checks.length ? checks : ["- Run the repo's tests and typecheck, and leave them green."]),
		"",
		"## Commits",
		"",
		"- Commit with `git commit -s` (the DCO's Signed-off-by), conventional subjects.",
		"- No Co-Authored-By trailer.",
		"- Never push: katy audits the branch and opens the PR.",
		"",
		"## Report",
		"",
		"Finish with a short report, as your final message: what changed (files, commits), each check and its result, how each Done when was checked, open questions with options and a recommendation, and what you could not do.",
		"",
	].join("\n");
}

/** The brief for a feat in this hero: its Zerostars block (as `katy:zerostars --feat <quid> --print`), then composeBrief. */
export async function buildBrief(hero: Hero, opts: { feat: string; seat: string; tree: string; effort?: GatherOpts["effort"]; env?: NodeJS.ProcessEnv }): Promise<{ text: string; feat: { id: string; name: string } }> {
	const ref = docRef(opts.feat, [hero.dir]);
	if (!ref.path) throw new KatyError(`${opts.feat} isn't a doc in the hero: katy:delegate takes a feat, never free text.`, 404, "no-feat");
	const set = await gatherZerostars(hero, { feat: opts.feat, effort: opts.effort ?? null, env: opts.env ?? process.env });
	const feat = { id: opts.feat, name: ref.name ?? opts.feat };
	const text = composeBrief({ feat: { ...feat, path: ref.path, text: readFileSync(ref.path, "utf8") }, zerostars: zerostarsText(set), work: wearsWork(hero.dir), seat: opts.seat, tree: opts.tree, hero: hero.dir });
	return { text, feat };
}

// ---- runs and their status

export const runsDir = (tree: string) => join(tree, ".nosedive", "local", "delegate");
const indexFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "delegate.json");

/** A run id: sortable by start, then random. */
export const newRunId = (now: number) => `${new Date(now).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${randomBytes(3).toString("hex")}`;

function writeJson(file: string, value: unknown): void {
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(value, null, "\t")}\n`);
	renameSync(temp, file);
}

const readJson = <T>(file: string): T | null => {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as T;
	} catch {
		return null;
	}
};

export const readStatus = (dir: string) => readJson<RunStatus>(join(dir, "status.json"));

/** Moves a run's status on, stamping `updatedAt` (and `endedAt` when it ends). */
export function setStatus(dir: string, change: Partial<RunStatus>, now: number): RunStatus {
	const was = readStatus(dir);
	if (!was) throw new KatyError(`${dir} has no status.json.`, 404, "no-run");
	const at = new Date(now).toISOString();
	const next: RunStatus = { ...was, ...change, updatedAt: at };
	if ((next.state === "done" || next.state === "failed") && !next.endedAt) next.endedAt = at;
	writeJson(join(dir, "status.json"), next);
	return next;
}

/** The runs katy started from this hero, newest first, each with its status as it is now. */
export function delegateRuns(hero: Pick<Hero, "local">, run?: string | null): RunStatus[] {
	const index = readJson<{ runs: { run: string; dir: string }[] }>(indexFile(hero))?.runs ?? [];
	const picked = run ? index.filter((r) => r.run === run) : index;
	if (run && !picked.length) throw new KatyError(`No delegate run ${run}: katy:delegate --status lists them.`, 404, "no-run");
	return picked.map((r) => readStatus(r.dir)).filter((s): s is RunStatus => Boolean(s)).sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
}

function indexRun(hero: Pick<Hero, "local">, run: string, dir: string): void {
	const index = readJson<{ runs: { run: string; dir: string }[] }>(indexFile(hero))?.runs ?? [];
	writeJson(indexFile(hero), { runs: [...index.filter((r) => r.run !== run), { run, dir }] });
}

// ---- starting a run

/** Starts the detached runner for a run's folder: its pid. Injected in tests. */
export type StartRunner = (dir: string, job: RunJob) => number;

/** The runner, detached: its own process, stdio to the run's runner.log, unref'd so the katy command that started it can end. */
export const startRunner: StartRunner = (dir) => {
	const log = openSync(join(dir, "runner.log"), "a");
	try {
		const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(new URL("./delegate-run.ts", import.meta.url)), dir], { detached: true, stdio: ["ignore", log, log], windowsHide: true, cwd: dir });
		child.unref();
		if (!child.pid) throw new KatyError("The delegate runner didn't start.", 500, "spawn-failed");
		return child.pid;
	} finally {
		closeSync(log);
	}
};

export type StartOpts = { feat: string; harness?: string | null; model?: string | null; tree?: string | null; thread?: string | null; seat?: string | null; threads?: Pick<KatyThread, "id" | "feat">[]; effort?: GatherOpts["effort"]; cwd?: string; env?: NodeJS.ProcessEnv; now?: number };
export type StartDeps = { startRunner?: StartRunner; probe?: Probe };

/** The adapter for a harness name, or a refusal naming those there are. */
export function adapterOf(name: string): Adapter {
	const a = HARNESSES[name];
	if (!a) throw new KatyError(`katy:delegate has no adapter for ${name}: one of ${harnessNames().join(", ")}.`, 400, "invalid");
	return a;
}

/** `probe` for real: runs a command to its end (a model check). */
export const probe: Probe = (cmd, args) => new Promise((done) => {
	const launch = viaShell({ cmd, args, env: {}, cwd: process.cwd() });
	const child = spawn(launch.cmd, launch.args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: launch.verbatim });
	let out = "";
	child.stdout?.on("data", (c) => (out += c));
	child.stderr?.on("data", (c) => (out += c));
	child.on("error", (e) => done({ ok: false, out: e.message }));
	child.on("close", (code) => done({ ok: code === 0, out }));
});

/**
 * Keeps the run's folder out of the tree's commits: `.nosedive/local/` in the tree's own `info/exclude` (local to the
 * clone, never committed), unless git already ignores it.
 */
function excludeLocal(tree: string): void {
	if (git(tree, "check-ignore", "-q", ".nosedive/local/delegate/x").ok) return;
	const path = git(tree, "rev-parse", "--git-path", "info/exclude");
	if (!path.ok || !path.out) return;
	const file = resolve(tree, path.out);
	const had = existsSync(file) ? readFileSync(file, "utf8") : "";
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${had}${had && !had.endsWith("\n") ? "\n" : ""}.nosedive/local/\n`);
}

/**
 * katy:delegate: resolves the harness, model and tree, takes a seat, writes the brief and the run's folder, and starts
 * the runner in the background. Answers the run's status as it starts.
 */
export async function startDelegate(hero: Hero, opts: StartOpts, deps: StartDeps = {}): Promise<RunStatus & { brief: string }> {
	const config = delegateConfig(hero);
	const harness = opts.harness || config.harness || DEFAULT_HARNESS;
	const adapter = adapterOf(harness);
	const model = opts.model || config.model(harness) || adapter.defaultModel;
	// The feat and the tree first: neither needs the harness, so a refusal never starts one.
	if (!docRef(opts.feat, [hero.dir]).path) throw new KatyError(`${opts.feat} isn't a doc in the hero: katy:delegate takes a feat, never free text.`, 404, "no-feat");
	const tree = resolveTree(hero, { feat: opts.feat, tree: opts.tree, thread: opts.thread, threads: opts.threads, cwd: opts.cwd, env: opts.env });
	const why = await adapter.checkModel(model, deps.probe ?? probe);
	if (why) throw new KatyError(why, 400, "bad-model");
	const seat = freeSeat(hero, opts.seat);
	const now = opts.now ?? Date.now();
	const run = newRunId(now);
	const dir = join(runsDir(tree), run);
	// The seat first: a tree another seat works in is refused (`taken`) before anything is written.
	bindSeat(hero, seat, tree, { harness, run, feat: opts.feat });
	let job: RunJob;
	let pid: number;
	try {
		const { text, feat } = await buildBrief(hero, { feat: opts.feat, seat, tree, effort: opts.effort, env: opts.env });
		excludeLocal(tree);
		mkdirSync(dir, { recursive: true });
		const briefFile = join(dir, "brief.md");
		writeFileSync(briefFile, text);
		job = { run, dir, hero: hero.dir, harness, seat, tries: config.tries, thread: opts.thread ?? null, feat, tree, model, brief: text, briefFile, reportFile: join(dir, "report.md"), dirs: config.dirs };
		writeJson(join(dir, "job.json"), job);
		const at = new Date(now).toISOString();
		const status: RunStatus = { run, state: "running", harness, model, feat, seat, tree, dir, thread: job.thread, pid: null, exitCode: null, startedAt: at, updatedAt: at, endedAt: null, attempts: 0, limitedUntil: null, limitLine: null, error: null, report: null };
		writeJson(join(dir, "status.json"), status);
		indexRun(hero, run, dir);
	} catch (error) {
		releaseSeat(hero, seat, run);
		throw error;
	}
	try {
		pid = (deps.startRunner ?? startRunner)(dir, job);
	} catch (error) {
		releaseSeat(hero, seat, run);
		setStatus(dir, { state: "failed", error: (error as Error).message }, Date.now());
		throw error;
	}
	seatPid(hero, seat, run, pid);
	return { ...setStatus(dir, { pid }, now), brief: job.briefFile };
}

// ---- the runner

/** A Windows .cmd shim (opencode's) runs through cmd.exe; an .exe or anything elsewhere runs directly. */
export function viaShell(launch: Launch, platform = process.platform): { cmd: string; args: string[]; verbatim: boolean } {
	if (platform !== "win32" || /\.exe$/i.test(launch.cmd)) return { cmd: launch.cmd, args: launch.args, verbatim: false };
	const quote = (a: string) => (/^[\w./:\\=@-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`);
	return { cmd: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${[launch.cmd, ...launch.args].map(quote).join(" ")}"`], verbatim: true };
}

/** Runs one launch of the harness to its end, its output appended to `log`: its exit code and stdout. Injected in tests. */
export type RunHarness = (launch: Launch, log: string) => Promise<{ code: number | null; stdout: string; stderr: string }>;

export const runHarness: RunHarness = (launch, log) => new Promise((done) => {
	const shell = viaShell(launch);
	const fd = openSync(log, "a");
	const child = spawn(shell.cmd, shell.args, { cwd: launch.cwd, env: { ...process.env, ...launch.env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: shell.verbatim });
	let stdout = "";
	let stderr = "";
	const write = (chunk: Buffer) => {
		try {
			writeFileSync(fd, chunk);
		} catch { /* the log is best effort */ }
	};
	child.stdout?.on("data", (c: Buffer) => ((stdout += c), write(c)));
	child.stderr?.on("data", (c: Buffer) => ((stderr += c), write(c)));
	child.on("error", (e) => {
		stderr += e.message;
		write(Buffer.from(`${e.message}\n`));
	});
	child.on("close", (code) => {
		closeSync(fd);
		done({ code, stdout, stderr });
	});
});

export type RunDeps = {
	runHarness?: RunHarness;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	/** Posts to the run's thread as katy (katy:say); never called with no thread. */
	post?: (thread: string, text: string) => Promise<unknown>;
	/** The hero's seat operations (the runner finds the hero from job.json). */
	seat?: { waiting(what: string): void; resumed(): void; free(): void };
};

const sleepFor = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, ms)));

/**
 * The runner: launches the harness, and on a usage limit (a failed launch whose output says so) marks the run
 * `limited` until the reset, its seat waiting, sleeps, then resumes the same session, at most `tries` times. Then `done`
 * (exit 0, its report in report.md) or `failed`. The seat is freed when it ends, whatever happens.
 */
export async function runDelegate(dir: string, deps: RunDeps = {}): Promise<RunStatus> {
	const job = readJson<RunJob>(join(dir, "job.json"));
	if (!job) throw new KatyError(`${dir} has no job.json.`, 404, "no-run");
	const now = deps.now ?? Date.now;
	const run = deps.runHarness ?? runHarness;
	const sleep = deps.sleep ?? sleepFor;
	const adapter = adapterOf(job.harness);
	const post = async (text: string) => {
		if (!job.thread || !deps.post) return;
		await deps.post(job.thread, text).catch(() => undefined);
	};
	const log = join(dir, "log");
	let status = setStatus(dir, { state: "running", pid: process.pid }, now());
	await post(`Started: ${job.harness} (${job.model}) on ${job.feat.name} in ${job.tree}, seat ${job.seat}, run ${job.run}.`);
	try {
		for (let attempt = 0; ; attempt++) {
			const launch = attempt === 0 ? adapter.start(job) : adapter.resume(job);
			status = setStatus(dir, { state: "running", attempts: attempt + 1, limitedUntil: null }, now());
			const out = await run(launch, log);
			const own = adapter.report(out.stdout);
			if (own !== null && own.trim()) writeFileSync(job.reportFile, `${own.trim()}\n`);
			const reported = existsSync(job.reportFile) && readFileSync(job.reportFile, "utf8").trim().length > 0;
			// A limit only when the launch failed or reported nothing: a finished run may well mention limits in its work.
			const limit = out.code !== 0 || !reported ? detectLimit(`${out.stdout}\n${out.stderr}`, now()) : null;
			if (limit) {
				if (attempt >= job.tries) {
					status = setStatus(dir, { state: "failed", exitCode: out.code, limitLine: limit.line, error: `Still limited after ${job.tries} resume${job.tries === 1 ? "" : "s"}.` }, now());
					break;
				}
				const until = limit.until.toISOString();
				status = setStatus(dir, { state: "limited", exitCode: out.code, limitedUntil: until, limitLine: limit.line }, now());
				deps.seat?.waiting(`usage limit until ${until}`);
				await post(`Limited until ${until} (${limit.line}); it resumes then.`);
				await sleep(limit.until.getTime() - now());
				deps.seat?.resumed();
				continue;
			}
			status = setStatus(dir, out.code === 0 ? { state: "done", exitCode: 0, report: reported ? job.reportFile : null } : { state: "failed", exitCode: out.code, report: reported ? job.reportFile : null, error: `${job.harness} exited ${out.code}.` }, now());
			break;
		}
	} catch (error) {
		status = setStatus(dir, { state: "failed", error: (error as Error).message }, now());
	} finally {
		deps.seat?.free();
	}
	await post(status.state === "done" ? `Done, report ready: ${status.report ?? "(no report)"}.` : `Failed: ${status.error ?? "unknown"}${status.report ? `; report: ${status.report}` : ""}.`);
	return status;
}

/** The seat operations for a run, on the hero it came from. */
export function seatOps(hero: Hero, job: Pick<RunJob, "seat" | "run">): NonNullable<RunDeps["seat"]> {
	return {
		waiting: (what) => {
			try {
				markWaiting(hero, job.seat, what);
			} catch { /* the seat was freed meanwhile */ }
		},
		resumed: () => {
			try {
				dropWaits(hero, (w) => w.agent === job.seat);
			} catch { /* best effort */ }
		},
		free: () => {
			try {
				releaseSeat(hero, job.seat, job.run);
			} catch { /* katy:agents flags it dead */ }
		},
	};
}

