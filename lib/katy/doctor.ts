import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { repoDocs } from "./assess.ts";
import { autoModeDrift } from "./automode.ts";
import { rekindFix } from "./canonical-kind.ts";
import { modeOf, readEfforts, rekindReason } from "./efforts.ts";
import { checkLength, renderEffort } from "./ensure.ts";
import { DEFAULT_NOSEDIVE, HOOK_STEPS, isKatyHook, isShellSpecificKatyHook } from "./hooks.ts";
import type { Hero } from "./hero.ts";
import { docLink, originUrl, parseOrigin } from "./pr.ts";
import { PILOT_SCHEMA_DIGEST } from "./pilot-kind.ts";
import { barePilotDocs } from "./pilots.ts";
import { pilotOf } from "./team.ts";
import { harnessKey } from "./tested-setups.ts";

/**
 * `katy:doctor`: a read-only preflight of the pilot's own machine for katy: the user-local setup katy needs to run
 * properly. Each item is `ok`, `missing`, `outdated` or `unknown` (see DoctorStatus), with the exact
 * command (or edit) that fixes it; the doctor never changes anything itself. Onboard carries its result, and the
 * playbook has katy tell the pilot what fails right after the tested-setup ask.
 *
 * It never assumes a host: the gh and az checks come from the hero's own repos (not every hero has
 * its repos on az or gh); any other host gets a `git ls-remote` reachability check only.
 */
/**
 * `ok`: as katy needs it. `missing`: the check answered no (not installed, not logged in, not set). `outdated`: there,
 * but not what the hero commits now. `unknown`: katy can't tell, because the check didn't answer (timed out, skipped,
 * another harness) or a file it reads can't be used (it doesn't parse, can't be read, or is a dangling symlink); its
 * `fix`, when there is one, names what to repair by hand first. Every status but `ok` counts as failing.
 */
export type DoctorStatus = "ok" | "missing" | "outdated" | "unknown";
export type DoctorItem = { id: string; what: string; status: DoctorStatus; detail: string; fix?: string };
/** Something to fix in the hero rather than on the machine: said, but never failing. */
export type DoctorWarning = { id: string; what: string; detail: string; fix?: string };
export type Doctor = { ok: boolean; failing: string[]; items: DoctorItem[]; warnings?: DoctorWarning[] };

/** How the doctor runs a read-only command: tests pass their own. `code` is the exit code, or ENOENT/TIMEOUT. */
export type DoctorRun = (cmd: string, args: string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }) => Promise<{ code: number | string; stdout: string; stderr: string }>;

/**
 * Each check's budget, so a dead proxy or host costs seconds, not minutes; the checks run side by side, so the doctor
 * takes at most about CORE_TIMEOUT_MS: a remote check (gh, az, git ls-remote) 10 s, a local git read 5 s, npx 20 s (it
 * may fetch nosedive's dist-tag).
 */
export const REACH_TIMEOUT_MS = 10_000;
export const LOCAL_TIMEOUT_MS = 5_000;
export const CORE_TIMEOUT_MS = 20_000;

/** The process groups of checks still running: killed when katy's own process ends or is signalled, so none outlives it. */
const live = new Set<number>();
let reaping = false;
function killGroup(pid: number) {
	try {
		process.kill(-pid, "SIGKILL");
	} catch { /* gone */ }
}
function reapOnExit() {
	if (reaping || process.platform === "win32") return;
	reaping = true;
	process.on("exit", () => { for (const pid of live) killGroup(pid); });
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
		const handler = () => {
			for (const pid of live) killGroup(pid);
			process.removeListener(signal, handler);
			// Nobody else handles it: die of it, as without this handler.
			if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
		};
		process.on(signal, handler);
	}
}

/** Windows runs npx, az and gh as .cmd shims, which need a shell; their args here are fixed words, never input. */
const WINDOWS_SHIMS = new Set(["npx", "az"]);

/** A value for a POSIX shell line: kept bare when it holds only safe characters, else single-quoted. */
function shellQuote(value: string): string {
	return /^[\w./:@=-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Runs a read-only command with no stdin, in its own process group: on timeout the whole group is killed (git's ssh or
 * https helper with it), so nothing is left behind. 60 s unless `timeoutMs` says less.
 */
export const runReadOnly: DoctorRun = (cmd, args, options = {}) =>
	new Promise((done) => {
		let stdout = "";
		let stderr = "";
		let timedOut = false;
		let child: ReturnType<typeof spawn>;
		const windows = process.platform === "win32";
		const shim = windows && WINDOWS_SHIMS.has(cmd);
		try {
			child = spawn(shim ? `${cmd}.cmd` : cmd, args, { cwd: options.cwd ?? tmpdir(), detached: !windows, shell: shim, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GH_PROMPT_DISABLED: "1", AZURE_CORE_ONLY_SHOW_ERRORS: "1", ...options.env } });
		} catch {
			return done({ code: "ENOENT", stdout, stderr });
		}
		const pid = child.pid;
		if (pid && !windows) {
			reapOnExit();
			live.add(pid);
		}
		const kill = () => {
			try {
				if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
				else child.kill("SIGKILL");
			} catch { /* gone */ }
		};
		const timer = setTimeout(() => { timedOut = true; kill(); }, options.timeoutMs ?? 60_000);
		child.stdout?.on("data", (chunk) => { if (stdout.length < 1 << 22) stdout += chunk; });
		child.stderr?.on("data", (chunk) => { if (stderr.length < 1 << 22) stderr += chunk; });
		child.on("error", (error: NodeJS.ErrnoException) => {
			clearTimeout(timer);
			if (pid) live.delete(pid);
			done({ code: error.code === "ENOENT" ? "ENOENT" : 1, stdout, stderr });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			// The group may hold a helper still (an ssh git started): end it too.
			if (!timedOut) kill();
			if (pid) live.delete(pid);
			done({ code: timedOut ? "TIMEOUT" : code ?? 1, stdout, stderr });
		});
	});

/** A remote URL fit to print: any user info (`user:token@`) in a URL with a scheme is dropped. */
export function shownUrl(url: string): string {
	// The last `@` before the path ends the user info, so a raw `@` in a password goes too; an scp-style `user:pass@host:`
	// loses its user info, a plain `git@host:` keeps it (no secret there).
	return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, "$1").replace(/^(?![a-z][a-z0-9+.-]*:\/\/)[^/]*:[^/]*@(?=[^/:@]+:)/i, "");
}

export type DoctorOptions = {
	/** The harness the session named (`--harness`): katy's hooks and the user settings are Claude Code's. */
	harness?: string;
	run?: DoctorRun;
	/** The pilot's home (`~`), for the skill and the user settings. */
	home?: string;
	/** Node's version, `24.1.0`. */
	node?: string;
	/** Where `PATH` is read from, to find a global `nosedive`. */
	env?: NodeJS.ProcessEnv;
};

/** Node katy needs: the same major its CI runs. */
export const NODE_MAJOR = 24;

/** A check that didn't run to an answer (timed out, or skipped) is unknown; one that answered no is missing. */
const soft = (code: number | string): DoctorStatus => (code === "TIMEOUT" || code === "SKIPPED" ? "unknown" : "missing");

/** With `KATY_DOCTOR_RUN=off` (katy's own tests), nothing is spawned: those checks come back unknown. */
const skipped: DoctorRun = async () => ({ code: "SKIPPED", stdout: "", stderr: "" });

const item = (id: string, what: string, status: DoctorStatus, detail: string, fix?: string): DoctorItem => ({ id, what, status, detail, ...(fix && status !== "ok" ? { fix } : {}) });

function nodeCheck(version: string): DoctorItem {
	const major = Number(/^v?(\d+)/.exec(version)?.[1]);
	if (!Number.isFinite(major)) return item("node", "Node.js", "unknown", `can't read Node's version (${version})`, `node --version`);
	return major >= NODE_MAJOR
		? item("node", "Node.js", "ok", `Node ${version.replace(/^v/, "")}`)
		: item("node", "Node.js", "missing", `Node ${version.replace(/^v/, "")} is older than ${NODE_MAJOR}`, `nvm install ${NODE_MAJOR} && nvm use ${NODE_MAJOR}`);
}

/** A `nosedive` on the PATH, if any: a file, not a dir. */
function onPath(name: string, env: NodeJS.ProcessEnv): string | null {
	for (const dir of (env.PATH ?? "").split(delimiter)) {
		if (!dir) continue;
		for (const file of process.platform === "win32" ? [`${name}.cmd`, `${name}.exe`, name] : [name]) {
			const path = join(dir, file);
			try {
				if (statSync(path).isFile()) return path;
			} catch { /* not here */ }
		}
	}
	return null;
}

/** Core's help starts `Usage: nosedive [--at <target>] <action>`; legacy nosedive's, `Usage: nosedive <command>`. */
const CORE_HELP = /Usage: nosedive \[--at /;
const LEGACY_HELP = /Usage: nosedive <command>/;

async function coreCheck(run: DoctorRun, env: NodeJS.ProcessEnv): Promise<DoctorItem> {
	const what = "nosedive core, run as `npx -y nosedive@dev`";
	const [cmd, ...args] = DEFAULT_NOSEDIVE.split(" ");
	const got = await run(cmd!, [...args, "--help"], { timeoutMs: CORE_TIMEOUT_MS });
	const text = `${got.stdout}\n${got.stderr}`;
	const global = onPath("nosedive", env);
	const legacy = global ? LEGACY_HELP.test(`${(await run(global, ["--help"], { timeoutMs: REACH_TIMEOUT_MS })).stdout}`) : false;
	const note = legacy ? `; a legacy \`nosedive\` is on your PATH (${global}): always run \`${DEFAULT_NOSEDIVE}\`` : "";
	if (CORE_HELP.test(text)) return item("nosedive", what, "ok", `\`${DEFAULT_NOSEDIVE}\` runs nosedive core${note}`);
	if (got.code === "ENOENT") return item("nosedive", what, "missing", "npx isn't on your PATH", `nvm install ${NODE_MAJOR}`);
	if (LEGACY_HELP.test(text)) return item("nosedive", what, "missing", `\`${DEFAULT_NOSEDIVE}\` runs legacy nosedive`, "npm cache clean --force && npx -y nosedive@dev --help");
	return item("nosedive", what, "unknown", `\`${DEFAULT_NOSEDIVE} --help\` didn't answer as core (exit ${got.code})${note}`, `${DEFAULT_NOSEDIVE} --help`);
}

/** Where `npx skills add` puts a skill, per agent, in the pilot's home (`-g`, some agents only there) or the hero (without `-g`). */
const SKILL_DIRS = [".claude/skills", ".agents/skills", ".codex/skills", ".config/opencode/skills", ".opencode/skills", ".gemini/skills", ".github/skills", ".copilot/skills", ".config/agents/skills", ".cursor/skills", ".gemini/config/skills"];

/** katy's skills install per user (`-g`): a project-scope copy leaves untracked files in the hero. */
export const SKILLS_ADD = "npx skills add -g KnowBoss/nosedive-katy";

function skillCheck(hero: Hero, home: string): DoctorItem {
	const what = "the become-katy skill";
	const copies = (base: string) => SKILL_DIRS.map((dir) => join(base, dir, "become-katy", "SKILL.md")).filter((path) => existsSync(path));
	const real = (path: string) => {
		try {
			return realpathSync(path);
		} catch {
			return path;
		}
	};
	// The hero may sit at the home folder through a symlink (or be it): its copies are then the per-user ones.
	const inHero = real(hero.dir) === real(home) ? [] : copies(hero.dir);
	const found = [...copies(home), ...inHero];
	if (!found.length) return item("skill", what, "missing", "no become-katy skill in your home or the hero", SKILLS_ADD);
	if (inHero.length) {
		const detail = `installed in the hero, where it leaves untracked files (${inHero.join(", ")}; an empty skills-lock.json stays after the remove): install it per user instead`;
		return item("skill", what, "missing", detail, `cd ${shellQuote(hero.dir)} && npx skills remove -y become-katy braindump && ${SKILLS_ADD}`);
	}
	// A copy from before `--model` has its session onboard without saying its model: katy then asks it to, every start.
	const stale = found.filter((path) => {
		try {
			return !readFileSync(path, "utf8").includes("--model");
		} catch {
			return false;
		}
	});
	return stale.length
		? item("skill", what, "missing", `installed but out of date (it doesn't pass --model): ${stale.join(", ")}`, SKILLS_ADD)
		: item("skill", what, "ok", `installed at ${found[0]}`);
}

/** Every katy:hook step install writes (compaction, chat, the roster, approvals, katy-only): one missing says reinstall. */
const hookKinds = () => Object.values(HOOK_STEPS).flat();

function readJson(path: string): { value: unknown; error?: string } | null {
	if (!existsSync(path)) return null;
	try {
		return { value: JSON.parse(readFileSync(path, "utf8")) };
	} catch (error) {
		return { value: null, error: (error as Error).message };
	}
}

function hooksCheck(hero: Hero): DoctorItem {
	const what = "katy's hooks in the hero's .claude/settings.json";
	const fix = `NOSEDIVE_HERO=${shellQuote(hero.dir)} ${DEFAULT_NOSEDIVE} katy:hook install`;
	const file = join(hero.dir, ".claude", "settings.json");
	const read = readJson(file);
	if (!read) return item("hooks", what, "missing", `${file} doesn't exist`, fix);
	if (read.error) return item("hooks", what, "unknown", `${file} isn't valid JSON`, `fix ${file} by hand, then ${fix}`);
	const text = JSON.stringify((read.value as { hooks?: unknown })?.hooks ?? {});
	const absent = hookKinds().filter((kind) => !isKatyHook(text, kind));
	if (absent.length) return item("hooks", what, "missing", `no \`katy:hook\` entry for ${absent.join(", ")}${/bridge --save-state|bridge --onboard/.test(text) ? " (the hero's bridge hooks do the compaction part: katy:hook install names them, so drop one pair, never run both)" : ""}`, fix);
	const commands = Object.values((read.value as { hooks?: Record<string, { hooks?: { command?: unknown }[] }[]> })?.hooks ?? {}).flat().flatMap((each) => each?.hooks ?? []).map((hook) => hook?.command).filter((command): command is string => typeof command === "string");
	if (commands.some(isShellSpecificKatyHook)) return item("hooks", what, "outdated", "`katy:hook` entries in an older, shell-specific form (an env prefix, a redirect, `|| true`): a harness that runs them under another shell, or without CLAUDE_PROJECT_DIR, fails them", fix);
	return item("hooks", what, "ok", `\`katy:hook\` entries for ${hookKinds().join(", ")}`);
}

/**
 * The user-local settings a hero declares it needs: a fenced block tagged `json katy-user-settings` in its README.md or
 * KATY.md (the first found). It holds what the harness's user settings file must contain (Claude Code's
 * `~/.claude/settings.json`), so katy checks the hero's own list, never one hard-coded for a team.
 */
export function declaredUserSettings(heroDir: string): { file: string; value: unknown; error?: string } | null {
	for (const name of ["README.md", "KATY.md"]) {
		const path = join(heroDir, name);
		if (!existsSync(path)) continue;
		const block = /^([ \t]*)(`{3,}|~{3,})[ \t]*json[ \t]+katy-user-settings[ \t]*\r?\n([\s\S]*?)^\1\2[ \t]*$/m.exec(readFileSync(path, "utf8"));
		if (!block) continue;
		try {
			return { file: name, value: JSON.parse(block[3]!) };
		} catch (error) {
			return { file: name, value: null, error: (error as Error).message };
		}
	}
	return null;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b) || (typeof a === "string" && typeof b === "string" && a.trim() === b.trim());

/** What of `declared` is not in `actual`, as dot paths: every key, every list entry (anywhere in the list), every value. */
export function missingSettings(declared: unknown, actual: unknown, path = ""): string[] {
	if (Array.isArray(declared)) {
		if (!Array.isArray(actual)) return [path || "(root)"];
		return declared.flatMap((entry, i) => actual.some((have) => missingSettings(entry, have).length === 0 || same(entry, have)) ? [] : [`${path}[${i}]`]);
	}
	if (declared && typeof declared === "object") {
		if (!actual || typeof actual !== "object" || Array.isArray(actual)) return [path || "(root)"];
		return Object.entries(declared as Record<string, unknown>).flatMap(([key, value]) => missingSettings(value, (actual as Record<string, unknown>)[key], path ? `${path}.${key}` : key));
	}
	return same(declared, actual) ? [] : [path || "(root)"];
}

function userSettingsCheck(hero: Hero, harness: string, home: string): DoctorItem {
	const what = "the user-local settings this hero declares";
	const declared = declaredUserSettings(hero.dir);
	if (!declared) return item("user-settings", what, "ok", "the hero declares none (a ```json katy-user-settings block in its README.md or KATY.md)");
	if (declared.error) return item("user-settings", what, "unknown", `the katy-user-settings block in the hero's ${declared.file} isn't valid JSON: ${declared.error}`, `fix the block in ${join(hero.dir, declared.file)}`);
	if (harness && harness !== "claude-code") return item("user-settings", what, "unknown", `the hero's ${declared.file} declares Claude Code user settings; katy can't check ${harness}'s`);
	const file = join(home, ".claude", "settings.json");
	const fix = `add the \`json katy-user-settings\` block in ${join(hero.dir, declared.file)} to ${file} (merge it into what's there)`;
	const read = readJson(file);
	if (!read) return item("user-settings", what, "missing", `${file} doesn't exist`, fix);
	if (read.error) return item("user-settings", what, "unknown", `${file} isn't valid JSON`, `fix ${file} by hand, then ${fix}`);
	const gaps = missingSettings(declared.value, read.value);
	return gaps.length
		? item("user-settings", what, "missing", `${file} lacks ${gaps.join(", ")} of the hero's ${declared.file} block`, fix)
		: item("user-settings", what, "ok", `${file} holds the hero's ${declared.file} block`);
}

/** Read only: the user's Claude Code settings against the hero's committed `.claude/automode.json`; says only about `autoMode`. */
function autoModeCheck(hero: Hero, env: NodeJS.ProcessEnv, home: string): DoctorItem {
	const what = "autoMode drift: the hero's .claude/automode.json in the user's Claude Code settings";
	const drift = autoModeDrift(hero.dir, env, home);
	const fix = `NOSEDIVE_HERO=${shellQuote(hero.dir)} ${DEFAULT_NOSEDIVE} katy:hook install --automode`;
	if (drift.status === "ok") return item("automode", what, "ok", drift.detail);
	if (drift.status === "unknown") return item("automode", what, "unknown", drift.detail, `fix what it names by hand, then ${fix}`);
	return item("automode", what, drift.status, drift.detail, `${fix} (then restart Claude Code)`);
}

/** The host of a git remote URL: `ssh://u@host/…`, `https://host/…`, `u@host:path`; null for a local path. */
export function remoteHost(url: string): string | null {
	const scheme = /^[a-z][a-z0-9+.-]*:\/\/(?:[^/]*@)?([^/:@]+)/i.exec(url);
	if (scheme) return /^file$/i.test(url.split(":")[0]!) ? null : scheme[1]!.toLowerCase();
	const scp = /^(?:[^/]*@)?([^/:@]+):(?!\/\/)/.exec(url);
	return scp && !/^[a-z]$/i.test(scp[1]!) ? scp[1]!.toLowerCase() : null;
}

export type HostKind = "github" | "azure" | "other";
export function hostKind(host: string): HostKind {
	if (host === "github.com" || host.endsWith(".github.com")) return "github";
	if (host === "dev.azure.com" || host.endsWith(".dev.azure.com") || host === "visualstudio.com" || host.endsWith(".visualstudio.com")) return "azure";
	return "other";
}

/** The hero's own origin and its repo docs' origins (`.nosedive/repos/*`), each once. */
async function heroRemotes(hero: Hero, run: DoctorRun): Promise<string[]> {
	const own = await run("git", ["-C", hero.dir, "remote", "get-url", "origin"], { timeoutMs: LOCAL_TIMEOUT_MS });
	const urls = [own.code === 0 ? own.stdout.trim() : "", ...repoDocs(hero.dir).map((doc) => doc.origin ?? "")].filter(Boolean);
	return [...new Set(urls)];
}

async function ghCheck(run: DoctorRun): Promise<DoctorItem> {
	const what = "gh, logged in to github.com (the hero reaches GitHub repos)";
	const got = await run("gh", ["auth", "status", "--hostname", "github.com"], { timeoutMs: REACH_TIMEOUT_MS });
	if (got.code === 0) return item("gh", what, "ok", "gh is logged in to github.com");
	if (got.code === "ENOENT") return item("gh", what, "missing", "gh isn't installed", "install gh (https://cli.github.com), then gh auth login");
	return item("gh", what, soft(got.code), "gh isn't logged in to github.com", "gh auth login");
}

async function azChecks(run: DoctorRun): Promise<DoctorItem[]> {
	const login = "az, logged in (the hero reaches Azure DevOps repos)";
	// Side by side, each bounded: the pair costs one budget, not two.
	const [account, ext] = await Promise.all([
		run("az", ["account", "show", "--output", "none"], { timeoutMs: REACH_TIMEOUT_MS }),
		run("az", ["extension", "show", "--name", "azure-devops", "--output", "none"], { timeoutMs: REACH_TIMEOUT_MS }),
	]);
	if (account.code === "ENOENT") return [item("az", login, "missing", "the Azure CLI isn't installed", "install the Azure CLI (https://aka.ms/installazurecli), then az login && az extension add -n azure-devops")];
	return [
		account.code === 0 ? item("az", login, "ok", "az is logged in") : item("az", login, soft(account.code), "az isn't logged in", "az login"),
		ext.code === 0 ? item("az-devops", "az's azure-devops extension", "ok", "installed") : item("az-devops", "az's azure-devops extension", soft(ext.code), "not installed", "az extension add -n azure-devops"),
	];
}

/**
 * The ssh command for a check that must never prompt: the pilot's own (GIT_SSH_COMMAND, or core.sshCommand as the hero's
 * checkout reads it, includeIf and repo-local config included) with BatchMode added, else plain ssh in batch mode.
 */
async function batchSsh(run: DoctorRun, heroDir: string, env: NodeJS.ProcessEnv): Promise<{ args: string[]; env: NodeJS.ProcessEnv }> {
	const batch = "-o BatchMode=yes -o ConnectTimeout=10";
	// -o is OpenSSH's: plink and the like (or a GIT_SSH_VARIANT naming one) get the pilot's command as it is.
	const openssh = (command: string) => !/plink|putty/i.test(command) && !/^(plink|putty|tortoiseplink)$/i.test(env.GIT_SSH_VARIANT ?? "");
	if (env.GIT_SSH_COMMAND) return openssh(env.GIT_SSH_COMMAND) ? { args: [], env: { GIT_SSH_COMMAND: `${env.GIT_SSH_COMMAND} ${batch}` } } : { args: [], env: {} };
	const own = await run("git", ["config", "--get", "core.sshCommand"], { cwd: heroDir, timeoutMs: LOCAL_TIMEOUT_MS });
	const configured = own.code === 0 && own.stdout.trim() ? own.stdout.trim() : "";
	// GIT_SSH (a program, often plink) is the pilot's when no sshCommand is set: setting one would override it.
	if (!configured && env.GIT_SSH) return { args: [], env: {} };
	const base = configured || "ssh";
	return openssh(base) ? { args: ["-c", `core.sshCommand=${base} ${batch}`], env: {} } : { args: [], env: {} };
}

async function reachCheck(run: DoctorRun, heroDir: string, env: NodeJS.ProcessEnv, host: string, url: string): Promise<DoctorItem> {
	const what = `git access to ${host} (no CLI needed)`;
	const shown = shownUrl(url);
	// Never a prompt (no terminal, credential-manager or ssh prompt), never a stall: https gives up after 10 s of no data.
	const ssh = await batchSsh(run, heroDir, env);
	const got = await run("git", [...ssh.args, "-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=10", "ls-remote", "--quiet", "--", url, "HEAD"], { cwd: heroDir, env: { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...ssh.env }, timeoutMs: REACH_TIMEOUT_MS });
	return got.code === 0
		? item(`git:${host}`, what, "ok", `\`git ls-remote\` reaches ${shown}; no CLI needed`)
		: item(`git:${host}`, what, "unknown", `\`git ls-remote\` can't reach ${shown} (unknown host to katy: no CLI to check; exit ${got.code})`, `git ls-remote ${shellQuote(shown)} HEAD`);
}

/** The host checks the hero's repos call for: gh for GitHub, az for Azure DevOps, a reachability check for any other host. */
async function hostChecks(hero: Hero, run: DoctorRun, env: NodeJS.ProcessEnv): Promise<DoctorItem[]> {
	const urls = await heroRemotes(hero, run);
	const kinds = new Set<HostKind>();
	const others = new Map<string, string>();
	for (const url of urls) {
		const host = remoteHost(url);
		if (!host) continue;
		const kind = hostKind(host);
		kinds.add(kind);
		if (kind === "other" && !others.has(host)) others.set(host, url);
	}
	const checks: Promise<DoctorItem | DoctorItem[]>[] = [];
	if (kinds.has("github")) checks.push(ghCheck(run));
	if (kinds.has("azure")) checks.push(azChecks(run));
	for (const [host, url] of others) checks.push(reachCheck(run, hero.dir, env, host, url));
	return (await Promise.all(checks)).flat();
}

/**
 * The current effort's PR description, rendered from its root in the checkout (what `katy:pr --ensure` would write once
 * it is pushed): a warning when it is over the host's cap, since `--ensure` then refuses. Its scopes' PR states are asked
 * of gh or az within the doctor's budget; any not told count as unknown. Nothing without an effort, or an origin on
 * GitHub or Azure DevOps.
 */
async function effortPrCheck(hero: Hero, run: DoctorRun, env: NodeJS.ProcessEnv): Promise<DoctorWarning[]> {
	try {
		const pilot = await pilotOf(hero, env).catch(() => "");
		const mode = await modeOf({ main: hero.dir, pilot });
		if (mode.mode !== "effort") return [];
		const origin = parseOrigin(await originUrl(hero.dir));
		const file = join(hero.dir, mode.effort.path);
		if (!origin || !existsSync(file)) return [];
		const body = await renderEffort({
			main: hero.dir,
			rev: "HEAD",
			root: mode.effort.path,
			doc: readFileSync(file, "utf8"),
			link: docLink(origin, mode.effort.branch),
			run: (cmd, args, opts) => run(cmd, args, { timeoutMs: opts?.timeoutMs ?? REACH_TIMEOUT_MS }),
			ms: REACH_TIMEOUT_MS,
			deadline: CORE_TIMEOUT_MS,
		});
		const c = checkLength(body, origin.host);
		if (!c.cut) return [];
		return [{ id: "effort-pr", what: `${mode.effort.name}'s PR description`, detail: `its root, ${mode.effort.path}, renders to ${c.length} characters, over the ${c.cap}-character cap: katy:pr --ensure describes the PR with a summary of it, linking the full root`, fix: `summarise ${mode.effort.path} (cut ${c.cut} characters) so the PR shows it whole` }];
	} catch {
		return [];
	}
}

/**
 * Each effort root katy reads that keeps a deprecated meta form: `pilot` (now `lead`), `branch` (now `hero-branch`)
 * or a bare `hero-pr` number (now the PR's URL); each keeping the old iteration form (`iteration`, `hero-pr`,
 * `past-prs`, now `current-iteration` and `iterations`); and each whose kind needs re-kinding to the canonical form (`bare`,
 * `stale` or `literal`: see rekindReason), fixed by core's crud. Read still, so a warning, never failing.
 */
async function effortMetaCheck(hero: Hero, env: NodeJS.ProcessEnv): Promise<DoctorWarning[]> {
	try {
		const pilot = await pilotOf(hero, env).catch(() => "");
		const efforts = await readEfforts({ main: hero.dir, pilot });
		const rekind = efforts.flatMap((e) => {
			const why = rekindReason(e.form);
			return why ? [{ id: `effort-kind:${e.name}`, what: `${e.name}'s root`, detail: `${e.path} is of ${why.detail}: re-kind it to katy's canonical form (the bare kind effort and katy's scope)`, fix: rekindFix(e.id || e.path, "effort") }] : [];
		});
		// The old iteration form (katy#324), as meta.pilot became meta.lead: read still, through a fallback a later katy drops.
		const iterations = efforts.flatMap((e) =>
			e.legacyIterations.length
				? [{
					id: `effort-iterations:${e.name}`,
					what: `${e.name}'s root`,
					detail: `${e.path} keeps meta.${e.legacyIterations.join(", meta.")}, deprecated: an effort root keeps meta.current-iteration and one meta.iterations entry per iteration now (a later katy drops the fallback); a root that keeps meta.iterations too reads those alone, so an old key there is an older katy's write it ignores: take this katy on every machine that writes the root`,
					fix: e.deprecated.includes("hero-pr") ? `katy:pr --attach ${e.heroPr} --effort ${e.name} records its PR's URL and rewrites it; or the next close does` : `katy:effort --migrate ${e.name} or the next close rewrites it`,
				}]
				: [],
		);
		return efforts
			.filter((e) => e.deprecated.length)
			.map((e) => {
				const pr = e.deprecated.includes("branch") || e.deprecated.includes("hero-pr");
				const fix = [e.deprecated.includes("pilot") ? `rename meta.pilot to meta.lead in ${e.path} (a handover, katy:effort --assign, renames it too)` : "", pr ? `katy:pr --attach <number> --effort ${e.name} (or katy:pr --ensure on it) rewrites branch and hero-pr; or edit ${e.path}` : ""];
				return {
					id: `effort-meta:${e.name}`,
					what: `${e.name}'s root`,
					detail: [e.deprecated.includes("pilot") ? "meta.pilot is deprecated: it is meta.lead now" : "", e.deprecated.includes("branch") ? "meta.branch is deprecated: it is meta.hero-branch now" : "", e.deprecated.includes("hero-pr") ? "meta.hero-pr holds a bare number, deprecated: it is the PR's URL now" : ""].filter(Boolean).join("; "),
					fix: fix.filter(Boolean).join("; "),
				};
			})
			.concat(iterations, rekind);
	} catch {
		return [];
	}
}

/**
 * Each pilot doc katy reads but warns of (katy-rpc 1.28.14): a hero's own bare `kind: pilot`, with no canonical katy
 * scope (deprecated: katy declares the pilot kind now), or one whose katy scope pins a stale schema. A warning, never
 * failing; one crud command fixes both.
 */
function pilotKindCheck(hero: Hero): DoctorWarning[] {
	return barePilotDocs(hero.dir).map((doc) => ({
		id: `pilot-kind:${doc.name ?? doc.id ?? doc.path}`,
		what: `${doc.name ?? doc.path}'s pilot doc`,
		detail: doc.issue === "bare"
			? `${doc.path} is of the hero's own kind pilot, which is deprecated: katy declares the pilot kind now (a later katy drops the fallback)`
			: `${doc.path} pins katy's pilot schema ${doc.pinned}, not the current ${PILOT_SCHEMA_DIGEST}`,
		fix: `nosedive crud ${doc.id ?? doc.path} --kind katy:pilot`,
	}));
}

/** Runs every check (read-only), in parallel where they spawn. */
export async function doctor(hero: Hero, options: DoctorOptions = {}): Promise<Doctor> {
	const env = options.env ?? process.env;
	const run = options.run ?? (env.KATY_DOCTOR_RUN === "off" ? skipped : runReadOnly);
	const home = options.home ?? env.HOME ?? homedir();
	const harness = harnessKey(options.harness);
	const [core, hosts, prWarnings, metaWarnings] = await Promise.all([coreCheck(run, env), hostChecks(hero, run, env), effortPrCheck(hero, run, env), effortMetaCheck(hero, env)]);
	const warnings = [...prWarnings, ...metaWarnings, ...pilotKindCheck(hero)];
	const items = [
		nodeCheck(options.node ?? process.versions.node),
		core,
		skillCheck(hero, home),
		...(!harness || harness === "claude-code" ? [hooksCheck(hero)] : []),
		userSettingsCheck(hero, harness, home),
		...(!harness || harness === "claude-code" ? [autoModeCheck(hero, env, home)] : []),
		...hosts,
	];
	const failing = items.filter((each) => each.status !== "ok").map((each) => each.id);
	return { ok: failing.length === 0, failing, items, ...(warnings.length ? { warnings } : {}) };
}
