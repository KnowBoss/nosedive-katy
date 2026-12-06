import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Args, Ctx } from "nosedive-core";
import { checkSettings, DEFAULT_SETTINGS, GUEST, opencodeEnv, settingsFromArgs, text, whole, writeOpencodeConfig, type ConfigSettings } from "./ia1126bbfe605526e9ea7455c4cef546b.ts";
import { buildIndex, indexedReachedRepos, refreshIndex, type RefreshSummary } from "./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts";
import { findReachedRepos } from "./id6650520aeb8502795ba88127efcdab1.ts";
import { checkCode, cleanAuth, endSession, userForSession } from "./iab0c6affda0159e09418d7c49bbebd4d.ts";
import { createInstances, type RunningInstance } from "./i01a1dfe288117e21887d89e1d35a9f0d.ts";
import { createFront } from "./i01a1dfe29b0b7d45b9727080c9c2a0b2.ts";

/** The OpenCode whose config schema and flags the config and `katy serve` are written to. */
export const PINNED_OPENCODE = "1.19.5";
export const DEFAULT_HOSTNAME = "127.0.0.1";
/** Not 0, so the address is the same on every run. */
export const DEFAULT_PORT = 4747;
export const DEFAULT_INTERVAL_SECONDS = 60;

export type ServeOptions = {
	settings: Partial<ConfigSettings>;
	hostname: string;
	port: number;
	intervalSeconds: number;
	allowOpencodeVersion: boolean;
};

const oneLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s*\r?\n\s*/g, "; ");

/**
 * Checks the model server answers and holds the model: `GET <endpoint>/models`, the OpenAI-compatible list.
 *
 * Every failure names what was tried and what to do about it.
 *
 * @see kb/01a1dce6-a5af-7fdc-a61c-7909cbf7da72.md
 */
export async function checkModel(settings: Pick<ConfigSettings, "endpoint" | "model">, timeoutMs = 5000): Promise<void> {
	const url = `${settings.endpoint.replace(/\/+$/, "")}/models`;
	let response: Response;
	try {
		response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
	} catch (error) {
		const why = error instanceof Error && error.cause instanceof Error ? error.cause.message : oneLine(error);
		throw new Error(`the model server does not answer: GET ${url} failed (${why}). Start it (for Ollama: \`ollama serve\`), or pass --endpoint for the one that is running.`);
	}
	if (response.status !== 200) {
		throw new Error(`GET ${url} answered ${response.status}, not 200, so ${settings.endpoint} is not an OpenAI-compatible server. Check that --endpoint is its base URL, which ends in /v1.`);
	}
	let listed: string[];
	try {
		const body = (await response.json()) as { data?: { id?: unknown }[] };
		if (!Array.isArray(body.data)) throw new Error("no data list");
		listed = body.data.flatMap((model) => (typeof model.id === "string" ? [model.id] : []));
	} catch {
		throw new Error(`GET ${url} answered 200 but not with an OpenAI-style model list ({"data": [{"id": ...}]}), so ${settings.endpoint} is not an OpenAI-compatible server.`);
	}
	if (!listed.includes(settings.model)) {
		throw new Error(
			`the model server at ${settings.endpoint} has no model ${JSON.stringify(settings.model)}; it lists: ${listed.join(", ") || "nothing"}. `
				+ `For Ollama, pull it (\`ollama pull ${settings.model}\`), or build katy's own from the cape's Modelfile (\`ollama create ${DEFAULT_SETTINGS.model} -f Modelfile\`), or pass --model for one it lists.`,
		);
	}
}

/** The first file on `pathList` that is `name` as a program: with `.exe` or `.cmd` on Windows, where npm installs a `.cmd`. */
export function findExecutable(name: string, pathList: string, platform: NodeJS.Platform = process.platform): string | undefined {
	const extensions = platform === "win32" ? [".exe", ".cmd"] : [""];
	for (const directory of pathList.split(delimiter).filter(Boolean)) {
		for (const extension of extensions) {
			const candidate = join(directory, `${name}${extension}`);
			if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
		}
	}
	return undefined;
}

/**
 * The program an npm `.cmd` shim runs, when the shim is the one npm writes: `"%dp0%\node_modules\<package>\bin\<name>.exe" %*`.
 *
 * Starting that program itself, not the shim, makes it serve's own child: Node ends its direct children with it on Windows, however it dies, but not what a shim's `cmd.exe` started.
 */
export function shimTarget(shim: string): string | undefined {
	const named = /"%dp0%\\([^"]+\.exe)"/i.exec(readFileSync(shim, "utf8"))?.[1];
	const target = named && join(dirname(shim), ...named.split("\\"));
	return target && existsSync(target) ? target : undefined;
}

/** How to start a program: a `.cmd` shim, which Windows cannot start directly, is resolved to what it runs, else goes through the command interpreter. */
function launcher(program: string, args: string[]): { file: string; args: string[]; verbatim: boolean } {
	if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(program)) {
		const target = shimTarget(program);
		if (target) return { file: target, args, verbatim: false };
		return { file: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", `""${program}" ${args.join(" ")}"`], verbatim: true };
	}
	return { file: program, args, verbatim: false };
}

/**
 * Finds `opencode` on the path and checks it is the pinned version.
 *
 * @returns The program to start.
 * @see kb/01a1dce6-a5af-7fdc-a61c-7909cbf7da72.md
 */
export function checkOpenCode(pathList: string, allowOtherVersion: boolean): string {
	const program = findExecutable("opencode", pathList);
	if (!program) throw new Error(`opencode is not on PATH; katy needs OpenCode ${PINNED_OPENCODE} (\`npm install -g opencode-ai@${PINNED_OPENCODE}\`)`);
	const { file, args, verbatim } = launcher(program, ["--version"]);
	const run = spawnSync(file, args, { encoding: "utf8", timeout: 30000, windowsHide: true, windowsVerbatimArguments: verbatim });
	if (run.error || run.status !== 0) throw new Error(`could not run \`${program} --version\`: ${run.error ? run.error.message : (run.stderr || `exit ${run.status}`).trim()}`);
	const version = run.stdout.trim();
	if (version !== PINNED_OPENCODE && !allowOtherVersion) {
		throw new Error(`${program} is OpenCode ${version || "of unknown version"}, but katy's config is written for ${PINNED_OPENCODE}: install it (\`npm install -g opencode-ai@${PINNED_OPENCODE}\`) or pass --allow-opencode-version`);
	}
	return program;
}

/** What OpenCode runs with: the caller's environment without any `OPENCODE_` variable of its own and without its `KATY_USER`, then exactly katy's, `PWD` at the directory it runs in, and `KATY_USER` for a user's instance. */
export function openCodeEnvironment(dir: string, cwd: string, base: NodeJS.ProcessEnv = process.env, user?: string): NodeJS.ProcessEnv {
	const inherited = Object.entries(base).filter(([name]) => !name.toUpperCase().startsWith("OPENCODE_") && name.toUpperCase() !== "KATY_USER");
	return { ...Object.fromEntries(inherited), ...opencodeEnv(dir), PWD: cwd, ...(user === undefined ? {} : { KATY_USER: user }) };
}

export type CycleReport = {
	/** True when the repos reached differ from the ones the index was built from, so it was rebuilt in place. */
	rebuilt: boolean;
	/** What the refresh found, when it was a refresh. */
	refresh?: RefreshSummary;
	/** The repos that could not be docked this time but are indexed, with why; the index keeps what it has of them. */
	kept: string[];
	/** What dock said about repos it could dock, such as a fetch that failed so the last one's checkout was used. */
	warnings: string[];
};

const byName = (left: { name: string; quid: string }, right: { name: string; quid: string }) =>
	(left.name < right.name ? -1 : left.name > right.name ? 1 : 0) || (left.quid < right.quid ? -1 : left.quid > right.quid ? 1 : 0);

/**
 * One timer cycle: docks every reached repo again, which fetches and fast-forwards it, then brings the index up to date.
 *
 * A repo that cannot be docked now (the network is down, its tree is dirty) keeps the docs the index has of it. The index is rebuilt only when the repos reached or their directories changed, which a refresh cannot see; otherwise it is refreshed, which reads only the files that changed.
 *
 * @see kb/01a1dce6-a5af-7fdc-a61c-7909cbf7da72.md
 */
export async function runCycle(ctx: Ctx): Promise<CycleReport> {
	const warnings: string[] = [];
	const found = await findReachedRepos(ctx, (note) => warnings.push(oneLine(note).replace(/^nosedive: /, "")));
	const held = indexedReachedRepos(ctx);
	const heldByQuid = new Map((held ?? []).map((repo) => [repo.quid, repo]));
	const lost = found.unreached.filter((repo) => heldByQuid.has(repo.quid));
	const reached = [found.reached[0]!, ...[...found.reached.slice(1), ...lost.map((repo) => heldByQuid.get(repo.quid)!)].sort(byName)];
	const kept = lost.map((repo) => `${repo.name} (${repo.reason})`);
	if (held && JSON.stringify(held) === JSON.stringify(reached)) return { rebuilt: false, refresh: await refreshIndex(ctx), kept, warnings };
	await buildIndex(ctx, { reached, unreached: found.unreached.filter((repo) => !heldByQuid.has(repo.quid)) });
	return { rebuilt: true, kept, warnings };
}

/** A cycle that logs its failure in one line and never throws: the server runs on what the index has. */
export async function loggedCycle(ctx: Ctx): Promise<void> {
	try {
		const report = await runCycle(ctx);
		const problems = [...report.warnings, ...report.kept.map((repo) => `${repo}, so what the index has of it is kept`)];
		if (problems.length) ctx.err(`katy: refresh incomplete: ${problems.join("; ")}`);
	} catch (error) {
		ctx.err(`katy: refresh failed, keeping what the index has: ${oneLine(error)}`);
	}
}

/**
 * Runs `run` again each interval after the last run ended, so two runs never overlap.
 *
 * `stop` ends the timer and waits for the run in progress.
 */
export function startCycles(run: () => Promise<void>, intervalMs: number): { stop(): Promise<void> } {
	let stopped = false;
	let timer: NodeJS.Timeout | undefined;
	let active: Promise<void> = Promise.resolve();
	const schedule = () => {
		if (!stopped) timer = setTimeout(tick, intervalMs);
	};
	const tick = () => {
		active = run().catch(() => undefined).then(schedule);
	};
	schedule();
	return {
		async stop() {
			stopped = true;
			clearTimeout(timer);
			await active;
		},
	};
}

/**
 * Stops a process and everything it started: the process group on POSIX, `taskkill /T` on Windows, where ending the parent leaves its children running.
 *
 * Anything still alive after the grace period is killed outright. A process that has already exited is left alone, as its id may be another process's by now.
 */
export async function stopTree(child: ChildProcess, graceMs = 5000): Promise<void> {
	if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
	const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
	if (process.platform === "win32") {
		spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
	} else {
		const kill = (signal: NodeJS.Signals) => {
			try {
				process.kill(-child.pid!, signal);
			} catch {
				// The group is gone.
			}
		};
		kill("SIGTERM");
		await Promise.race([gone, sleep(graceMs)]);
		kill("SIGKILL");
	}
	await gone;
}

/** What the guard runs: ends the child's tree once the parent is gone, which a parent killed outright cannot do itself. */
const GUARD = `
const [parent, child] = process.argv.slice(1).map(Number);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; } };
setInterval(() => {
	if (!alive(child)) process.exit(0);
	if (alive(parent)) return;
	if (process.platform === "win32") require("node:child_process").spawnSync("taskkill", ["/pid", String(child), "/T", "/F"], { windowsHide: true });
	else try { process.kill(-child, "SIGKILL"); } catch {}
	process.exit(0);
}, 500);
`;

/**
 * Ends a child's process tree if its parent dies without stopping it.
 *
 * Stopping serve with Ctrl+C or a signal stops OpenCode itself; this covers `taskkill /F`, SIGKILL and a crash, which give serve no chance to. A small process of its own, detached so that it outlives its parent, watches the parent's id twice a second. On Windows, a child of serve that is not behind a shim is ended with serve anyway (see `shimTarget`); this covers the rest. `release` ends it once the child has been stopped.
 *
 * @see kb/01a1dce6-a5af-7fdc-a61c-7909cbf7da72.md
 */
export function guardTree(parentPid: number, childPid: number): { release(): void } {
	const guard = spawn(process.execPath, ["-e", GUARD, String(parentPid), String(childPid)], { stdio: "ignore", windowsHide: true, detached: true });
	guard.unref();
	return { release: () => void guard.kill() };
}

const isLoopback = (host: string) => host === "localhost" || host === "::1" || /^127\./.test(host);
/** The host a client connects to: a wildcard bind answers on loopback. */
const clientHost = (host: string) => (host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host);
const authority = (host: string, port: number) => `${host.includes(":") ? `[${host}]` : host}:${port}`;

/** Waits until `url` answers with any HTTP status, the child exits, or the stop. */
async function waitUntilUp(url: string, exited: () => string | undefined, stop: AbortSignal, deadline: number): Promise<void> {
	while (Date.now() < deadline && !stop.aborted) {
		const gone = exited();
		if (gone) throw new Error(`opencode ${gone} before it answered at ${url}`);
		try {
			await fetch(url, { signal: AbortSignal.timeout(2000) });
			return;
		} catch {
			await sleep(150);
		}
	}
	if (!stop.aborted) throw new Error(`opencode did not answer at ${url} in time`);
}

/** What OpenCode prints once it listens, with the port the OS gave it. */
const LISTENING = /listening on http:\/\/[^\s:]+:(\d+)/;
const QUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Starts the OpenCode for a key, `guest` or a user's quid, and waits until it answers.
 *
 * It listens on 127.0.0.1 on a port the OS picks (`--port 0`; OpenCode prints which), so no instance can be reached from another machine and none collides with another. It has its own directory, config, XDG homes and working directory under `<opencode dir>/<key>/`, so no history or state is shared with another instance; a user's has `KATY_USER` in its environment, which the MCP server and the run tool inherit. It is a child of this process with a guard that ends its tree if this process is killed outright.
 *
 * @see kb/01a1dce6-a5af-7fdc-a61c-7909cbf7da72.md
 */
export async function startOpenCode(ctx: Ctx, program: string, settings: Partial<ConfigSettings>, key: string, upTimeoutMs = 60000, stop: AbortSignal = new AbortController().signal): Promise<RunningInstance> {
	if (key !== GUEST && !QUID.test(key)) throw new Error(`${JSON.stringify(key)} is neither the guest nor a user's quid`);
	const { dir } = writeOpencodeConfig(ctx, settings, key);
	// A directory that is no repo, so OpenCode finds no project in it.
	const cwd = join(dir, "cwd");
	mkdirSync(cwd, { recursive: true });
	const { file, args, verbatim } = launcher(program, ["serve", "--hostname", "127.0.0.1", "--port", "0"]);
	const child = spawn(file, args, {
		cwd,
		env: openCodeEnvironment(dir, cwd, process.env, key === GUEST ? undefined : key),
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
		windowsVerbatimArguments: verbatim,
		detached: process.platform !== "win32",
	});
	let tail = "";
	let output = "";
	for (const stream of [child.stdout, child.stderr]) {
		stream.on("data", (chunk: Buffer) => {
			tail = (tail + chunk.toString()).slice(-1500);
			if (!LISTENING.test(output)) output += chunk.toString();
		});
	}
	let ended: string | undefined;
	const exited = new Promise<void>((resolve) => {
		child.once("error", (error) => {
			ended = `could not be started: ${error.message}`;
			resolve();
		});
		child.once("exit", (code, signal) => {
			ended = signal ? `was ended by ${signal}` : `exited with code ${code}`;
			resolve();
		});
	});
	const exitedEarly = () => (ended === undefined ? undefined : `${ended}${tail.trim() ? ` (${oneLine(tail.trim()).slice(-300)})` : ""}`);
	const guard = child.pid === undefined ? undefined : guardTree(process.pid, child.pid);
	const stopThis = async () => {
		await stopTree(child);
		guard?.release();
	};
	try {
		const deadline = Date.now() + upTimeoutMs;
		let port: number | undefined;
		while (port === undefined) {
			const gone = exitedEarly();
			if (gone) throw new Error(`opencode ${gone} before it answered`);
			if (Date.now() >= deadline || stop.aborted) throw new Error(`opencode did not say where it listens within ${Math.round(upTimeoutMs / 1000)} seconds`);
			const found = LISTENING.exec(output);
			if (found) port = Number(found[1]);
			else await sleep(100);
		}
		await waitUntilUp(`http://127.0.0.1:${port}/global/health`, exitedEarly, stop, deadline);
		return { port, stop: stopThis, exited: exited.then(() => guard?.release()) };
	} catch (error) {
		await stopThis();
		throw error;
	}
}

export type ServeHooks = {
	upTimeoutMs?: number;
	/** What the instance manager and the idle sweep see as now, and how often the sweep runs; tests set them. */
	now?: () => number;
	idleMs?: number;
	sweepMs?: number;
};

/**
 * Serves OpenCode's web UI over katy's index until `stop` is aborted.
 *
 * Checks the model endpoint and the OpenCode version, builds the index, starts the guest OpenCode, then listens itself: browsers are proxied to the guest, or, once signed in and asked "continuing as", to their own OpenCode, started on demand and stopped when idle. Each interval it refreshes the index and clears out expired codes and sessions. Stopping stops the timers, the listener and every OpenCode's whole process tree. Nothing is listened on when a check fails or the guest does not start.
 *
 * @throws When a check fails, the guest OpenCode cannot start, or the address cannot be listened on.
 * @see kb/01a1dce6-a5af-7fdc-a61c-7909cbf7da72.md
 */
export async function serve(ctx: Ctx, options: ServeOptions, stop: AbortSignal, hooks: ServeHooks = {}): Promise<void> {
	const settings = checkSettings({ ...DEFAULT_SETTINGS, ...options.settings });
	await checkModel(settings);
	const program = checkOpenCode(process.env.PATH ?? "", options.allowOpencodeVersion);
	await buildIndex(ctx, await findReachedRepos(ctx));
	const log = (line: string) => ctx.err(line);

	const instances = createInstances((key) => startOpenCode(ctx, program, options.settings, key, hooks.upTimeoutMs ?? 60000, stop), {
		log,
		keepAlive: (key) => key === GUEST,
		now: hooks.now,
		idleMs: hooks.idleMs,
	});
	const front = createFront({
		auth: {
			check: (email, code) => checkCode(ctx, email, code),
			user: (token) => userForSession(ctx, token),
			end: (token) => void endSession(ctx, token),
		},
		instances,
		log,
		now: hooks.now,
	});
	let cycles: { stop(): Promise<void> } | undefined;
	let sweeping: NodeJS.Timeout | undefined;
	try {
		await instances.port(GUEST);
		if (stop.aborted) return;
		await new Promise<void>((resolve, reject) => {
			front.server.once("error", reject);
			front.server.listen(options.port, options.hostname, resolve);
		});
		ctx.out(`katy serving OpenCode at http://${authority(options.hostname, options.port)}`);
		if (!isLoopback(options.hostname)) ctx.err(`katy: warning: ${options.hostname} is not loopback: anyone who can reach it is a guest, and can read everything katy reaches`);
		cycles = startCycles(async () => {
			await loggedCycle(ctx);
			try {
				cleanAuth(ctx);
			} catch (error) {
				log(`katy: clearing expired codes and sessions failed: ${oneLine(error)}`);
			}
		}, options.intervalSeconds * 1000);
		sweeping = setInterval(() => {
			front.sweep();
			instances.sweep().catch(() => undefined);
		}, hooks.sweepMs ?? 5000);
		await new Promise<void>((resolve) => (stop.aborted ? resolve() : stop.addEventListener("abort", () => resolve(), { once: true })));
	} finally {
		clearInterval(sweeping);
		if (front.server.listening) {
			front.server.closeAllConnections();
			await new Promise<void>((resolve) => front.server.close(() => resolve()));
		}
		await instances.stopAll();
		await cycles?.stop();
	}
}

/** The options of `katy serve` from its arguments, checked. */
export function serveOptionsFromArgs(args: Args): ServeOptions {
	const port = whole("port", args.port, "between 1 and 65535") ?? DEFAULT_PORT;
	if (port < 1 || port > 65535) throw new Error("--port takes a whole number between 1 and 65535");
	const intervalSeconds = whole("interval", args.interval, "of seconds, at least 1") ?? DEFAULT_INTERVAL_SECONDS;
	if (intervalSeconds < 1) throw new Error("--interval takes a whole number of seconds, at least 1");
	return {
		settings: settingsFromArgs(args),
		hostname: text("hostname", args.hostname) ?? DEFAULT_HOSTNAME,
		port,
		intervalSeconds,
		allowOpencodeVersion: args.allowOpencodeVersion === true,
	};
}

/**
 * Starts OpenCode's web UI over katy's index, behind katy's own sign-in
 *
 * Checks the model endpoint is allowed and answers with the model, and that `opencode` is the pinned version; builds the index; starts the guest `opencode serve` (the same web UI as `opencode web` without opening a browser, reading only its own config, which has no run tool); then listens itself on the hostname and port and prints that address. Browsers that have not signed in reach the guest; a signed-in one is asked "continuing as" and reaches its own user's OpenCode, started on demand and stopped when idle. While it runs it docks the reached repos again, which fetches and fast-forwards them, refreshes the index and clears expired codes and sessions every `--interval` seconds (60 by default). An interrupt or termination stops the timers, the listener and every OpenCode's whole process tree and ends with code 0; the guest OpenCode exiting before it answers is a failure.
 *
 * @param args What the usage matched: the settings of `katy config`, then the optional <host>, <port> and <seconds>.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 * @see kb/01a1dce6-a5af-7fdc-a61c-7909cbf7da72.md
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 */
export async function ibfaa7c3817425a488f497fb2ee685667(args: Args, ctx: Ctx): Promise<void> {
	const options = serveOptionsFromArgs(args);
	const controller = new AbortController();
	const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"];
	const onSignal = () => controller.abort();
	for (const signal of signals) process.once(signal, onSignal);
	try {
		await serve(ctx, options, controller.signal);
	} finally {
		for (const signal of signals) process.off(signal, onSignal);
	}
}
