import { type ChildProcess, fork } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { KatyError } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { findHero } from "./hero.ts";

// katy:perf: times katy's read commands on a hero the way its rpc runs them (runCommand, in-process), each in a fresh
// node process of its own, so "cold" is truly cold (no module or cache warmed by another command). It never connects to
// a running katy:rpc, never takes an app's slot and runs only reads, so it is safe beside a live brij.
//
// The worker is this very module, forked with KATY_PERF_WORKER set (see the end of this file): nosedive bundles a cape
// into one file, so a worker in a file of its own would not be there to fork.

/** The commands katy:perf may time: reads only, so a run never writes the pilot's conversation or pushes anything. */
export const PERF_READS = ["status", "agents", "efforts", "thread", "find-work-categories", "brain-list"] as const;
/** The command and params each of PERF_READS runs, where it isn't the command of that name with none (`brain-list`: `brain --list`). */
export const perfCall = (read: string): [command: string, params: Record<string, unknown>] => (read === "brain-list" ? ["brain", { list: true }] : [read, {}]);
/** What katy:perf times with no `--commands`: what brij and /katy ask for on every load or change. */
export const PERF_DEFAULT = ["status", "agents", "efforts"] as const;
/** Warm runs per command with no `--warm`. */
export const PERF_WARM = 3;
/** katy:perf's usage, as its action doc lists it: not one of COMMANDS (the rpc never serves it). */
export const PERF_USAGE = "perf [--commands <names>] [--warm <n>]";

/** Child processes started, by program (`git`, `gh`, `node`, ...), and git's by subcommand (`rev-parse`, `show`, ...). */
export type SpawnCounts = { total: number; programs: Record<string, number>; git: Record<string, number> };

/** One timed call: wall time, the longest event-loop stall in it, and the child processes it started. */
export type Sample = { ms: number; stallMs: number; spawns: SpawnCounts; ok: boolean; error?: string; code?: string };

/** A command's timings: its first call in a fresh process (cold), then `runs` more in the same process (warm). */
export type PerfResult = {
	command: string;
	cold: Sample;
	/** Median wall time and the longest stall over the warm runs; spawns are the last run's (the steady state). Null with --warm 0. */
	warm: (Sample & { runs: number }) | null;
};

const CHILD_PROCESS_CALLS = ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"] as const;

/** The program a child_process call starts, by its base name (`/usr/bin/git` and `git.exe` are both `git`). */
export function programOf(call: string, args: unknown[]): string {
	if (call === "fork") return "node";
	const first = typeof args[0] === "string" ? args[0] : args[0] instanceof URL ? fileURLToPath(args[0]) : "";
	// exec and execSync take a shell command line: its first word.
	const file = call === "exec" || call === "execSync" ? (first.trim().split(/\s+/)[0] ?? "") : first;
	return basename(file.replace(/^["']|["']$/g, "")).replace(/\.(exe|cmd|bat)$/i, "") || "(unknown)";
}

/** The subcommand of a git argument list: the first word that is not a global option (`-C <dir>`, `-c <k=v>`, `--no-pager`). */
export function gitSubcommand(args: readonly string[]): string {
	const takesValue = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"]);
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (takesValue.has(arg)) {
			i++;
			continue;
		}
		if (!arg.startsWith("-")) return arg;
	}
	return "(none)";
}

/** The argument list of a child_process call, as strings (a shell line split on spaces). */
function argvOf(call: string, args: unknown[]): string[] {
	if (call === "exec" || call === "execSync") return typeof args[0] === "string" ? args[0].trim().split(/\s+/).slice(1) : [];
	return Array.isArray(args[1]) ? args[1].map(String) : [];
}

/**
 * Counts every child process this process starts, by wrapping node:child_process's spawn, spawnSync, exec, execSync,
 * execFile, execFileSync and fork in place (and `syncBuiltinESMExports`, so ES modules' named imports see the wrapper
 * too). node's own exec and execFile start their child through the module's private spawn, so each call counts once.
 * `stop` puts the originals back.
 */
export function trackSpawns(): { counts(): SpawnCounts; reset(): void; stop(): void } {
	const cp = createRequire(import.meta.url)("node:child_process") as Record<string, (...args: unknown[]) => unknown>;
	let counts: SpawnCounts = { total: 0, programs: {}, git: {} };
	const originals = new Map<string, (...args: unknown[]) => unknown>();
	for (const call of CHILD_PROCESS_CALLS) {
		const original = cp[call]!;
		originals.set(call, original);
		cp[call] = function (this: unknown, ...args: unknown[]) {
			const program = programOf(call, args);
			counts.total++;
			counts.programs[program] = (counts.programs[program] ?? 0) + 1;
			if (program === "git") {
				const sub = gitSubcommand(argvOf(call, args));
				counts.git[sub] = (counts.git[sub] ?? 0) + 1;
			}
			return original.apply(this, args);
		};
	}
	syncBuiltinESMExports();
	return {
		counts: () => ({ total: counts.total, programs: { ...counts.programs }, git: { ...counts.git } }),
		reset: () => {
			counts = { total: 0, programs: {}, git: {} };
		},
		stop: () => {
			for (const [call, original] of originals) cp[call] = original;
			syncBuiltinESMExports();
		},
	};
}

const round = (ms: number) => Math.round(ms * 10) / 10;

/**
 * Times one call of `fn`: its wall time, the longest event-loop stall while it ran (a 1 ms tick's widest gap, so a
 * spawnSync or a long synchronous fold shows), and the child processes `tracker` saw it start.
 */
export async function measure(fn: () => Promise<unknown>, tracker: { counts(): SpawnCounts; reset(): void }): Promise<Sample> {
	tracker.reset();
	// A 1 ms tick: the widest gap between two ticks, less the tick, is the longest the loop could run nothing else.
	let last = performance.now();
	let widest = 0;
	const tick = setInterval(() => {
		const now = performance.now();
		widest = Math.max(widest, now - last);
		last = now;
	}, 1);
	const started = performance.now();
	let failed: { error: string; code: string } | null = null;
	try {
		await fn();
	} catch (error) {
		failed = { error: error instanceof Error ? error.message : String(error), code: typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : "error" };
	}
	const ms = performance.now() - started;
	// A call that blocked the loop to its end: let the late tick fire, so its gap is seen.
	await new Promise((resolve) => setTimeout(resolve, 2));
	clearInterval(tick);
	return { ms: round(ms), stallMs: round(Math.max(0, widest - 1)), spawns: tracker.counts(), ok: !failed, ...(failed ?? {}) };
}

/** The warm runs as one sample: median wall time, the longest stall, the last run's spawns (the steady state). */
export function warmOf(runs: Sample[]): (Sample & { runs: number }) | null {
	if (!runs.length) return null;
	const sorted = runs.map((run) => run.ms).sort((a, b) => a - b);
	const mid = sorted.length >> 1;
	const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
	const last = runs[runs.length - 1]!;
	const failed = runs.find((run) => !run.ok);
	return { runs: runs.length, ms: round(median), stallMs: Math.max(...runs.map((run) => run.stallMs)), spawns: last.spawns, ok: !failed, ...(failed ? { error: failed.error, code: failed.code } : {}) };
}

/** `--commands`: a comma- or space-separated list of PERF_READS (default PERF_DEFAULT); anything else is refused. */
export function perfCommands(value: unknown): string[] {
	const raw = Array.isArray(value) ? value.map(String).join(",") : typeof value === "string" ? value : "";
	const names = [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
	if (!names.length) return [...PERF_DEFAULT];
	const bad = names.filter((name) => !(PERF_READS as readonly string[]).includes(name));
	if (bad.length) throw new KatyError(`katy:perf times reads only: ${PERF_READS.join(", ")}; not ${bad.join(", ")}.`, 400, "invalid");
	return names;
}

/** `--warm`: 0 to 20 warm runs per command (default PERF_WARM). */
export function perfWarm(value: unknown): number {
	if (value === undefined || value === "" || value === true) return PERF_WARM;
	const n = Number(value);
	if (!Number.isInteger(n) || n < 0 || n > 20) throw new KatyError("--warm takes 0 to 20.", 400, "invalid");
	return n;
}

/**
 * `KATY_PERF_CONCURRENT`: how many calls of a command each sample runs at once, 1 to 8 (default 1), as overlapping rpc
 * requests (an app's load asking status twice, brij and /katy together) run them. A sample's time is the whole batch's,
 * its spawns all of theirs.
 */
export function perfConcurrent(env: NodeJS.ProcessEnv): number {
	const value = env.KATY_PERF_CONCURRENT;
	if (value === undefined || value === "") return 1;
	const n = Number(value);
	if (!Number.isInteger(n) || n < 1 || n > 8) throw new KatyError("KATY_PERF_CONCURRENT takes 1 to 8.", 400, "invalid");
	return n;
}

/**
 * `n` calls of `fn` at once, as one sample: every call settles before it ends, a failed one too, so none spills into
 * the next sample's time or spawns; then the first failure, if any, is thrown.
 */
export async function atOnceAll(n: number, fn: () => Promise<unknown>): Promise<unknown> {
	if (n <= 1) return fn();
	const settled = await Promise.allSettled(Array.from({ length: n }, () => fn()));
	const failed = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
	if (failed) throw failed.reason;
	return settled.map((s) => (s as PromiseFulfilledResult<unknown>).value);
}

/** Whether this process was started as katy:perf's worker (read before the worker branch at the end clears the marker). */
const startedAsWorker = process.env.KATY_PERF_WORKER === "1";

/** A worker never starts another worker: whatever re-enters perfReport or timeInWorker in one is refused. */
function refuseInWorker() {
	if (startedAsWorker) throw new KatyError("katy:perf's worker may not start another worker (this process was started with KATY_PERF_WORKER=1).", 500, "perf-nested");
}

/** node flags that run code of their own instead of the script, each taking the next argument as its value unless given with `=`. */
const EVAL_FLAGS = new Set(["-e", "--eval", "-p", "--print", "-pe", "-ep", "--input-type"]);
/** node flags with no value that would keep the worker from running its script: a REPL or a syntax check. */
const NO_SCRIPT_FLAGS = new Set(["-i", "--interactive", "-c", "--check"]);

/**
 * The node flags a worker is forked with: its parent's, less those that would run something other than the worker:
 * `-e`/`--eval`, `-p`/`--print` and `--input-type` (each with its value), `-i` and `-c`, and a test runner's `--test*`
 * with any value (node --test must not make the worker a test file). A parent started with `node -e <code>` would otherwise fork a
 * worker that runs <code> again, and so forks again, in a chain.
 */
export function workerExecArgv(execArgv: readonly string[]): string[] {
	const kept: string[] = [];
	for (let i = 0; i < execArgv.length; i++) {
		const arg = execArgv[i]!;
		if (EVAL_FLAGS.has(arg)) {
			i++;
			continue;
		}
		const name = arg.split("=")[0]!;
		if ((name !== arg && EVAL_FLAGS.has(name)) || NO_SCRIPT_FLAGS.has(arg)) continue;
		if (arg.startsWith("--test")) {
			// In execArgv a bare word is always the previous flag's value (`--test-name-pattern x`): it goes too, else node
			// would take it for the worker's script.
			if (name === arg && execArgv[i + 1] !== undefined && !execArgv[i + 1]!.startsWith("-")) i++;
			continue;
		}
		kept.push(arg);
	}
	return kept;
}

/** How long one command's worker may take, cold and warm runs together, before it is killed (KATY_PERF_TIMEOUT_MS overrides). */
const workerTimeout = (env: NodeJS.ProcessEnv) => Number(env.KATY_PERF_TIMEOUT_MS) > 0 ? Number(env.KATY_PERF_TIMEOUT_MS) : 300_000;

/** Kills a worker and everything it started: its process group on POSIX (it leads one, being forked detached), else just it. */
function killTree(child: ChildProcess) {
	try {
		if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
		else child.kill("SIGKILL");
	} catch {
		/* gone */
	}
}

/**
 * Times `command` in a fresh node process in `heroDir` (this module, forked as a worker): its first call there (cold),
 * then `warm` more. The worker's environment names no katy session or app token (KATY_SESSION, KATY_TOKEN,
 * KATY_APP_PID), so it reads as an unnamed rpc does and can never act as katy or an app. On POSIX the worker leads a
 * process group of its own, so a timeout kills it and every git or other child it started: none outlives the run.
 * `script` is the worker to fork (this module; a test may give its own). Each sample runs `KATY_PERF_CONCURRENT` calls at
 * once (perfConcurrent).
 */
export function timeInWorker(heroDir: string, command: string, warm: number, env: NodeJS.ProcessEnv = process.env, script = fileURLToPath(import.meta.url)): Promise<{ cold: Sample; warm: Sample[] }> {
	const { KATY_SESSION: _s, KATY_TOKEN: _t, KATY_APP_PID: _a, ...rest } = env;
	let concurrent: number;
	try {
		refuseInWorker();
		concurrent = perfConcurrent(env);
	} catch (error) {
		return Promise.reject(error);
	}
	return new Promise((resolve, reject) => {
		const child = fork(script, [command, String(warm), String(concurrent)], {
			cwd: heroDir,
			env: { ...rest, NOSEDIVE_HERO: heroDir, KATY_PERF_WORKER: "1" },
			execArgv: workerExecArgv(process.execArgv),
			stdio: ["ignore", "ignore", "pipe", "ipc"],
			detached: process.platform !== "win32",
		});
		let stderr = "";
		let answer: { cold: Sample; warm: Sample[] } | null = null;
		let timedOut = 0;
		child.stderr?.on("data", (chunk) => (stderr += chunk));
		child.on("message", (message) => (answer = message as { cold: Sample; warm: Sample[] }));
		const ms = workerTimeout(env);
		const timer = setTimeout(() => {
			timedOut = ms;
			killTree(child);
		}, ms);
		child.on("error", (error) => {
			clearTimeout(timer);
			killTree(child);
			reject(error);
		});
		child.on("exit", (code, signal) => {
			clearTimeout(timer);
			if (answer) return resolve(answer);
			if (timedOut) return reject(new KatyError(`katy:perf's worker for ${command} timed out after ${timedOut} ms; it and its children were killed.`, 504, "perf-timeout"));
			// node's crash report ends with its version: the error line is the one naming an Error.
			const said = stderr.split("\n").map((line) => line.trim()).filter((line) => line && !/^Node\.js v/.test(line));
			const why = said.find((line) => /^\w*Error\b/.test(line)) ?? said.pop();
			reject(new KatyError(`katy:perf's worker for ${command} ended (${signal ?? `exit ${code}`}) with no timings${why ? `: ${why}` : ""}.`, 500, "perf-failed"));
		});
	});
}

/** The progress line katy:perf writes on stderr as it starts timing a command. */
export const perfProgress = (command: string, index: number, count: number, warm: number, concurrent = 1) => `katy:perf: timing ${command} (${index + 1}/${count}): cold${warm ? ` + ${warm} warm` : ""}${concurrent > 1 ? `, ${concurrent} at once` : ""}`;

/**
 * katy:perf's answer: each command's timings, in the order asked, timed one after another (never side by side).
 * `progress` hears one line per command as it starts (the CLI writes it on stderr).
 */
export async function perfReport(cwd: string, params: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env, progress: (line: string) => void = () => undefined) {
	refuseInWorker();
	const commands = perfCommands(params.commands);
	const warm = perfWarm(params.warm);
	const concurrent = perfConcurrent(env);
	const hero = findHero(cwd, env);
	const results: PerfResult[] = [];
	for (const [index, command] of commands.entries()) {
		progress(perfProgress(command, index, commands.length, warm, concurrent));
		const timed = await timeInWorker(hero.dir, command, warm, env);
		results.push({ command, cold: timed.cold, warm: warmOf(timed.warm) });
	}
	return { node: process.version, platform: process.platform, warmRuns: warm, concurrent, results };
}

/** The top git subcommands of a sample, most first: `show 12, rev-parse 4`. */
const topGit = (git: Record<string, number>, n = 2) => Object.entries(git).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([sub, count]) => `${sub} ${count}`).join(", ");

/** A short table of a report, one row per command, for a terminal. */
export function perfTable(results: PerfResult[]): string {
	const rows = [["command", "cold ms", "warm ms", "stall ms cold/warm", "spawns cold/warm", "top git (cold)"]];
	for (const r of results) {
		const fail = !r.cold.ok || (r.warm && !r.warm.ok) ? ` (failed: ${r.cold.code ?? r.warm?.code})` : "";
		rows.push([
			r.command + fail,
			String(r.cold.ms),
			r.warm ? String(r.warm.ms) : "-",
			r.warm ? `${r.cold.stallMs}/${r.warm.stallMs}` : String(r.cold.stallMs),
			r.warm ? `${r.cold.spawns.total}/${r.warm.spawns.total}` : String(r.cold.spawns.total),
			topGit(r.cold.spawns.git) || "-",
		]);
	}
	const widths = rows[0]!.map((_, col) => Math.max(...rows.map((row) => row[col]!.length)));
	return rows.map((row) => row.map((cell, col) => (col === 0 || col === row.length - 1 ? cell.padEnd(widths[col]!) : cell.padStart(widths[col]!))).join("  ").trimEnd()).join("\n");
}

/**
 * The worker's side (`<this file> <command> <warm> <at once>`, forked by timeInWorker with KATY_PERF_WORKER): counts this process's
 * child processes, times `command` as an unnamed rpc runs it, once cold and `warm` times more, and sends the samples to
 * its parent. katy's modules are loaded before the clock starts, so cold means caches cold, not module parsing.
 */
async function perfWorker(): Promise<void> {
	const [command = "", warmArg = "0", atOnce = "1"] = process.argv.slice(2);
	// The parent checks too; the worker re-checks, so it runs only a read even when started some other way.
	if (!(PERF_READS as readonly string[]).includes(command)) throw new KatyError(`katy:perf times reads only: ${PERF_READS.join(", ")}; not ${command || "(none)"}.`, 400, "invalid");
	// A parent gone (killed, Ctrl-C) must not leave this worker or its children running on: end the whole group.
	process.on("disconnect", () => {
		try {
			if (process.platform !== "win32") process.kill(-process.pid, "SIGKILL");
		} catch {
			/* not a group leader */
		}
		process.exit(1);
	});
	const tracker = trackSpawns();
	const [name, params] = perfCall(command);
	const one = () => runCommand(name, params, { cwd: process.cwd(), writer: { rpc: {} } });
	// Overlapping calls, as an rpc answering requests at once runs them.
	const n = Math.max(1, Number(atOnce) || 1);
	const run = () => atOnceAll(n, one);
	const cold = await measure(run, tracker);
	const warm: Sample[] = [];
	for (let i = 0; i < Number(warmArg); i++) warm.push(await measure(run, tracker));
	tracker.stop();
	// Whatever a command left running (a watcher, a timer) must not keep the worker alive.
	process.send!({ cold, warm }, () => process.exit(0));
}

// Only in a worker katy:perf forked (an IPC channel and the marker); the marker goes, so nothing it starts is one too.
if (process.env.KATY_PERF_WORKER === "1" && typeof process.send === "function") {
	delete process.env.KATY_PERF_WORKER;
	void perfWorker().catch((error: unknown) => {
		process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
		process.exit(1);
	});
}
