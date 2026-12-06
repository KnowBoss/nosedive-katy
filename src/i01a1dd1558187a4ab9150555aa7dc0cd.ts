import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { i01a1335482437c9eb145885f65f12aa1 as matchUsage } from "nosedive-core";
import { toolName } from "./ia1126bbfe605526e9ea7455c4cef546b.ts";
import { stopTree } from "./ibfaa7c3817425a488f497fb2ee685667.ts";
import type { ListedAction } from "./ifa21dbf1b6885f5aa647d78de6e60b0e.ts";

/** What a run reports of its own output; a longer one is cut, and the result says so. */
export const MAX_OUTPUT_CHARS = 4000;
/** How long the command may run before it is stopped; OpenCode gives a tool call 30 seconds (the config's `execution` timeout). */
export const RUN_TIMEOUT_MS = 20000;
const GIT_TIMEOUT_MS = 15000;

/** A refusal: nothing was run, and the message says why and what to change. */
export class RunRefused extends Error {}
/** The command ran, or its push was tried, and it did not end well; the message is the whole report. */
export class RunFailed extends Error {}

export type RunTarget = { name: string; directory: string; heroId: string; hero: boolean };
export type RunDeps = {
	/** Fetches and fast-forwards the target's dock; returns what dock said, which is nothing when all went well, and throws when it cannot. */
	sync(): Promise<string[]>;
	/** What starts nosedive: this process's own program and script, as `katy mcp` was started. */
	program?: string[];
	timeoutMs?: number;
	env?: NodeJS.ProcessEnv;
};
export type RunReport = {
	repo: string;
	command: string;
	exitCode: number | null;
	timedOut: boolean;
	output: string;
	cut: boolean;
	commits: { hash: string; subject: string }[];
	dirty: string[];
	upstream: string;
	push: "none" | "pushed" | "rejected";
	pushMessage: string;
	/** Commits in the dock that its upstream does not have, after the push was tried. */
	unpushed: number;
	ok: boolean;
};

const refuse = (message: string) => new RunRefused(message);
const one = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a shell would read as more than text; outside quotes katy refuses it, since it runs no shell. */
const SHELL_SYNTAX = new Set(["|", "&", ";", "<", ">", "(", ")", "$", "`", "\\", "*", "?", "[", "]", "{", "}", "~", "!", "#"]);

/**
 * Splits a command line into arguments, as a person typed it after `nosedive`.
 *
 * Words are split on spaces; single quotes keep their text as it is; in double quotes only `\"` and `\\` are escapes. Nothing expands, so `$HOME` in quotes is the text `$HOME`. Shell syntax outside quotes, a line break and an unterminated quote are refused.
 *
 * @see kb/01a1dd15-5699-7837-a3f9-3c4cae403560.md
 */
export function parseCommandLine(text: string): string[] {
	if (/[\r\n]/.test(text)) throw refuse("a command is one line: it has a line break");
	if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw refuse("the command has a control character");
	const args: string[] = [];
	let current = "";
	let started = false;
	let quote: string | undefined;
	for (let at = 0; at < text.length; at += 1) {
		const char = text[at]!;
		if (quote === "'") {
			if (char === "'") quote = undefined;
			else current += char;
		} else if (quote === '"') {
			if (char === '"') quote = undefined;
			else if (char === "\\" && (text[at + 1] === '"' || text[at + 1] === "\\")) current += text[(at += 1)];
			else current += char;
		} else if (char === '"' || char === "'") {
			quote = char;
			started = true;
		} else if (/\s/.test(char)) {
			if (started) args.push(current);
			current = "";
			started = false;
		} else if (SHELL_SYNTAX.has(char)) {
			throw refuse(`${char} outside quotes is shell syntax, and katy runs no shell: put text that holds it in quotes, and give one command with no pipe, redirection, ; or &&`);
		} else {
			current += char;
			started = true;
		}
	}
	if (quote) throw refuse(`the command has an unterminated ${quote} quote: close it, or quote text that holds an apostrophe with double quotes`);
	if (started) args.push(current);
	if (args.length === 0) throw refuse("the command is empty");
	return args;
}

/** Arguments as one command line that `parseCommandLine` reads back as the same arguments: what the person approves is what runs. */
export function commandText(args: string[]): string {
	return args.map((arg) => (arg !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `"${arg.replace(/(["\\])/g, "\\$1")}"`)).join(" ");
}

/** A global option of the launcher, which would aim the command elsewhere; katy picks the repo itself. */
export function refuseGlobalOptions(args: string[]): void {
	const at = args.find((arg) => arg === "--at" || arg.startsWith("--at="));
	if (at) throw refuse(`${at} is not allowed: katy runs the command in the repo named by repo, and no option can aim it elsewhere`);
}

/**
 * Finds the usage a command line matches among those listed for a repo, with core's own matcher.
 *
 * A gate's usages start with `pass`, not with its action's name, so candidates are the listed usages that start with the command's first word.
 *
 * @see kb/01a1dd15-5699-7837-a3f9-3c4cae403560.md
 */
export function matchListed(args: string[], listed: ListedAction[], repo: string): { action: ListedAction; usage: string } {
	const verb = args[0]!;
	const candidates = new Map<string, ListedAction>();
	for (const action of listed) {
		for (const usage of action.usages) {
			const text = one(usage.text);
			if (text.split(" ")[0] === verb && !candidates.has(text)) candidates.set(text, action);
		}
	}
	if (candidates.size === 0) {
		const verbs = [...new Set(listed.flatMap((action) => action.usages.map((usage) => one(usage.text).split(" ")[0]!)))];
		const hint = verb === "nosedive" ? "give the command without the leading nosedive. " : "";
		throw refuse(`${hint}${verb} is not an action listed for repo ${repo}; call ${toolName("actions")} and run only what it lists (first words: ${verbs.join(", ")})`);
	}
	const texts = [...candidates.keys()];
	try {
		const { index } = matchUsage(texts, args);
		const usage = texts[index]!;
		return { action: candidates.get(usage)!, usage };
	} catch (error) {
		const more = /more than one usage/.test(error instanceof Error ? error.message : "");
		throw refuse(`the command ${more ? "matches more than one usage" : "matches no usage"} listed for ${verb} in repo ${repo}; copy one usage exactly and fill every placeholder:\n${texts.map((text) => `  ${text}`).join("\n")}`);
	}
}

/** A placeholder that names where input comes from, as core's `<source>` does: a YAML, JSON or text file, or `-` for stdin. */
const INPUT_PLACEHOLDER = /^(?:source|file|path|dir|directory|.+-(?:source|file|path|dir|directory))$/;
/** `--flag <value>`, and `--flag:<key> <value>` for a family of flags; core's usage syntax, as `matchUsage` reads it. */
const FLAG_VALUE = /(--[a-z0-9-]+)(:<[^<>\s]+>)?(?:=|\s+)<([^<>\s]+)>/g;
/** Flags whose values are sources though their placeholders do not say so: core's crud documents `--replace`'s two values as sources. */
const SOURCE_FLAGS: Record<string, string[]> = { crud: ["--replace"] };

/**
 * What a matched usage would make the command read from a file or stdin, as the usage names it.
 *
 * The rule is the usage text's, since core's usage metadata says no more: a placeholder named `source`, `file`, `path`, `dir` or `directory` (or ending `-` and one of those), whether bound to a flag the command uses or standing alone, plus the flags in `SOURCE_FLAGS`, plus a bare `-` argument. A placeholder that is a flag's key, as `--meta:<path>`, is a name and not a file.
 *
 * @see kb/01a1dd15-5699-7837-a3f9-3c4cae403560.md
 */
export function inputsRead(usage: string, args: string[]): string[] {
	const read: string[] = [];
	let rest = usage;
	for (const [whole, flag, family, placeholder] of usage.matchAll(FLAG_VALUE)) {
		rest = rest.replace(whole, " ");
		if (!INPUT_PLACEHOLDER.test(placeholder!)) continue;
		const used = family ? args.some((arg) => arg.startsWith(`${flag}:`) && arg.length > flag!.length + 1) : args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
		if (used) read.push(`${flag}${family ?? ""} <${placeholder}>`);
	}
	for (const [, placeholder] of rest.matchAll(/<([^<>\s]+)>/g)) if (INPUT_PLACEHOLDER.test(placeholder!)) read.push(`<${placeholder}>`);
	for (const flag of SOURCE_FLAGS[args[0]!] ?? []) if (args.includes(flag)) read.push(`${flag} <old> <new>`);
	if (args.includes("-")) read.push("- (stdin)");
	return [...new Set(read)];
}

/** An argument that names an existing file or directory outside the repo's kb, which no usage of katy's may read, whatever its placeholder is called. */
function outsideKbFile(args: string[], directory: string): string | undefined {
	const kb = resolve(directory, "kb");
	return args.slice(1).find((arg) => {
		if (arg === "" || arg.startsWith("-") || /[\r\n]/.test(arg)) return false;
		const path = resolve(directory, arg);
		const inside = relative(kb, path);
		return (inside.startsWith("..") || isAbsolute(inside)) && existsSync(path);
	});
}

/** Refuses a command that would read a file or stdin; katy runs only commands whose every value is on the command line. */
export function refuseInputs(usage: string, args: string[], directory: string): void {
	const read = inputsRead(usage, args);
	if (read.length > 0) {
		throw refuse(`the usage \`${usage}\` would read ${read.join(", ")} from a file or stdin, and katy runs no command that does: use a usage whose every value goes on the command line (${toolName("actions")} lists them)`);
	}
	const file = outsideKbFile(args, directory);
	if (file !== undefined) throw refuse(`${file} names an existing file or directory outside ${join(directory, "kb")}, and katy runs no command that reads one: leave it out`);
}

type Git = { ok: boolean; text: string };

function git(directory: string, args: string[]): Git {
	const run = spawnSync("git", args, { cwd: directory, encoding: "utf8", timeout: GIT_TIMEOUT_MS, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
	const text = (run.status === 0 ? run.stdout : run.stderr || run.stdout || run.error?.message || "").trimEnd();
	return { ok: run.status === 0, text };
}

const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);

/**
 * Refuses a repo katy must not write in: the hero's own checkout, a read-only dock, or a dock that is not on its dock branch.
 *
 * @see kb/01a1dd15-5699-7837-a3f9-3c4cae403560.md
 */
export function checkWritable(target: RunTarget): void {
	if (target.hero) {
		throw refuse(
			`repo ${target.name} is the hero katy runs in, a live checkout where a person works, and katy never writes there: it may hold uncommitted work and sit on any branch, and nothing keeps it level with its remote. `
				+ "Name a repo the hero lists, which katy docks and writes in; nothing was run",
		);
	}
	const head = git(target.directory, ["rev-parse", "--short", "HEAD"]);
	if (!head.ok) throw refuse(`repo ${target.name} at ${target.directory} is not a git checkout katy can read (${one(head.text)}); nothing was run`);
	const branch = git(target.directory, ["symbolic-ref", "-q", "--short", "HEAD"]);
	if (!branch.ok) {
		throw refuse(
			`repo ${target.name} is docked read-only (detached at ${head.text}), so katy cannot change it. Core docks for writing only a repo whose primary root is a hero; a base repo stays read-only until core docks it writable. Nothing was run`,
		);
	}
	const wanted = `${target.heroId}/dock`;
	if (branch.text !== wanted) throw refuse(`repo ${target.name} is on branch ${branch.text}, not its dock branch ${wanted}, so katy does not write in it; nothing was run`);
}

/** Refuses a dock with uncommitted or untracked files, naming them; nothing was run, and nothing changed. */
export function checkClean(target: RunTarget): void {
	const dirty = lines(git(target.directory, ["status", "--porcelain"]).text).map((line) => line.slice(3));
	if (dirty.length > 0) throw refuse(`repo ${target.name} has uncommitted or untracked files (${dirty.slice(0, 8).join(", ")}${dirty.length > 8 ? ", ..." : ""}), so katy runs nothing there until they are committed or removed`);
}

/** Refuses a dock that is ahead of, or has diverged from, its upstream, after the fast-forward; returns the upstream and the branch a push goes to. */
export function checkInSync(target: RunTarget): { upstream: string; remote: string; branch: string } {
	const upstream = git(target.directory, ["rev-parse", "--abbrev-ref", "@{upstream}"]);
	if (!upstream.ok) throw refuse(`repo ${target.name} has no upstream branch to stay level with (${one(upstream.text)}), so katy does not write in it`);
	const counts = git(target.directory, ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]);
	if (!counts.ok) throw refuse(`cannot compare repo ${target.name} with ${upstream.text}: ${one(counts.text)}`);
	const [ahead = 0, behind = 0] = counts.text.split(/\s+/).map(Number);
	if (ahead > 0 && behind > 0) throw refuse(`repo ${target.name} has diverged from ${upstream.text} (${ahead} commits here that origin lacks, ${behind} there that it lacks); katy changes nothing until someone resolves it`);
	if (ahead > 0) {
		const subjects = lines(git(target.directory, ["log", "--format=%h %s", "@{upstream}..HEAD"]).text);
		throw refuse(`repo ${target.name} is ${ahead} commit${ahead === 1 ? "" : "s"} ahead of ${upstream.text}, not pushed (${subjects.slice(0, 5).join("; ")}), so katy writes nothing on top of them; push or remove them first`);
	}
	if (behind > 0) throw refuse(`repo ${target.name} is ${behind} commit${behind === 1 ? "" : "s"} behind ${upstream.text} and could not be fast-forwarded, so katy changes nothing`);
	const [remote, ...branch] = upstream.text.split("/");
	if (!remote || branch.length === 0) throw refuse(`repo ${target.name} has an upstream ${upstream.text} whose remote and branch katy cannot identify, so katy does not write in it`);
	return { upstream: upstream.text, remote, branch: branch.join("/") };
}

/**
 * The one place the author of the commits a run makes is supplied: git environment variables for the child process.
 *
 * Empty for now, so commits are made as the tool does by default (the git identity of whoever runs katy). A later dive sets the logged-in user here as `GIT_AUTHOR_NAME` and `GIT_AUTHOR_EMAIL`, leaving katy the committer.
 *
 * @see kb/01a1dd15-5699-7837-a3f9-3c4cae403560.md
 */
export function commitAuthorEnvironment(): Record<string, string> {
	return {};
}

/** What the command runs with: this process's environment, but for what aims nosedive elsewhere than the directory it is started in, with the author's. */
export function runEnvironment(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const kept = Object.entries(base).filter(([name]) => name.toUpperCase() !== "NOSEDIVE_HERO" && name.toUpperCase() !== "NOSEDIVE_AT");
	return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: "0", ...commitAuthorEnvironment() };
}

/** `text` cut to the cap, and whether it was. */
export function capOutput(text: string, cap = MAX_OUTPUT_CHARS): { text: string; cut: boolean } {
	return text.length > cap ? { text: text.slice(0, cap), cut: true } : { text, cut: false };
}

/** Starts nosedive in the repo's directory with the arguments, no shell, no stdin, its output captured to the cap and the whole tree stopped at the timeout. */
async function runProgram(args: string[], directory: string, deps: RunDeps): Promise<{ exitCode: number | null; timedOut: boolean; output: string; cut: boolean }> {
	const [file, ...prefix] = deps.program ?? [process.execPath, process.argv[1]!];
	const timeoutMs = deps.timeoutMs ?? RUN_TIMEOUT_MS;
	let output = "";
	let timedOut = false;
	const child = spawn(file!, [...prefix, ...args], {
		cwd: directory,
		env: runEnvironment(deps.env),
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
		detached: process.platform !== "win32", // stopTree signals the child's process group on POSIX.
	});
	// A little past the cap is kept so the cut is known.
	for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output = output.length > MAX_OUTPUT_CHARS ? output : output + chunk.toString()));
	const timer = setTimeout(() => {
		timedOut = true;
		void stopTree(child, 2000);
	}, timeoutMs);
	const code = await new Promise<number | null>((resolveCode) => {
		child.once("error", (error) => {
			output += `could not start ${file}: ${error.message}`;
			resolveCode(null);
		});
		child.once("close", (exit) => resolveCode(exit));
	});
	clearTimeout(timer);
	const capped = capOutput(output.replace(/\s+$/, ""));
	return { exitCode: code, timedOut, output: capped.text, cut: capped.cut };
}

/**
 * Runs one nosedive command in a reached repo, once its command line matches a usage katy lists for that repo.
 *
 * Parses the line, refuses a global option, a usage that is not listed, one that reads a file or stdin, the hero's own checkout and a read-only dock. Then fetches and fast-forwards the dock, refuses a dirty, ahead or diverged one, runs nosedive there as a child process with a timeout, and pushes the commits a successful run made to the dock's upstream, never forced and never retried.
 *
 * @param input The command line as typed after `nosedive`, the usages listed for the repo, and the repo.
 * @param deps How to sync the dock, and what starts nosedive.
 * @returns What ran, how it ended, the commits it made and whether they were pushed; a refusal throws RunRefused.
 * @see kb/01a1dd15-5699-7837-a3f9-3c4cae403560.md
 */
export async function i01a1dd1558187a4ab9150555aa7dc0cd(input: { command: string; listed: ListedAction[]; target: RunTarget }, deps: RunDeps): Promise<RunReport> {
	const { target } = input;
	const args = parseCommandLine(input.command);
	refuseGlobalOptions(args);
	const { usage } = matchListed(args, input.listed, target.name);
	refuseInputs(usage, args, target.directory);
	checkWritable(target);
	let notes: string[];
	try {
		notes = await deps.sync();
	} catch (error) {
		throw refuse(`could not bring repo ${target.name} up to date, so nothing was run: ${one(error instanceof Error ? error.message : String(error))}`);
	}
	if (notes.length > 0) throw refuse(`could not bring repo ${target.name} up to date (fetch and fast-forward), so nothing was run: ${one(notes.join("; "))}`);
	checkClean(target);
	const { upstream, remote, branch } = checkInSync(target);

	const before = git(target.directory, ["rev-parse", "HEAD"]).text;
	const ran = await runProgram(args, target.directory, deps);
	const commits = lines(git(target.directory, ["log", "--reverse", "--format=%h%x09%s", `${before}..HEAD`]).text).map((line) => {
		const [hash = "", ...subject] = line.split("\t");
		return { hash, subject: subject.join("\t") };
	});
	const dirty = lines(git(target.directory, ["status", "--porcelain"]).text).map((line) => line.slice(3));
	const report: RunReport = { repo: target.name, command: `nosedive ${commandText(args)}`, ...ran, commits, dirty, upstream, push: "none", pushMessage: "", unpushed: 0, ok: false };
	const succeeded = ran.exitCode === 0 && !ran.timedOut;
	if (succeeded && commits.length > 0) {
		const pushed = git(target.directory, ["push", remote, `HEAD:refs/heads/${branch}`]);
		report.push = pushed.ok ? "pushed" : "rejected";
		report.pushMessage = capOutput(pushed.text, 800).text;
		report.unpushed = pushed.ok ? 0 : Number(git(target.directory, ["rev-list", "--count", "@{upstream}..HEAD"]).text) || commits.length;
	}
	report.ok = succeeded && report.push !== "rejected";
	return report;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** The result as plain text for the model and the person. */
export function runText(report: RunReport): string {
	const failed = report.exitCode !== 0 || report.timedOut;
	return [
		`ran in repo ${report.repo}: ${report.command}`,
		`exit code ${report.exitCode ?? "none"}${report.timedOut ? " (it ran past the timeout and was stopped)" : ""}`,
		"output:",
		report.output || "(none)",
		...(report.cut ? [`[output cut at ${MAX_OUTPUT_CHARS} characters]`] : []),
		`commits made ${report.commits.length}`,
		...report.commits.map((commit) => `- ${commit.hash} ${commit.subject}`),
		report.push === "pushed"
			? `pushed ${plural(report.commits.length, "commit")} to ${report.upstream}`
			: report.push === "rejected"
				? `the push to ${report.upstream} was rejected (${one(report.pushMessage)}); ${plural(report.unpushed, "commit")} left in the dock, not pushed; katy did not retry or force`
				: failed
					? `pushed nothing: the run failed${report.commits.length > 0 ? `; ${plural(report.commits.length, "commit")} made by the run left in the dock, not pushed` : ""}`
					: "pushed nothing: the run made no commit",
		...(report.dirty.length > 0 ? [`uncommitted changes left in the working tree: ${report.dirty.slice(0, 8).join(", ")}${report.dirty.length > 8 ? ", ..." : ""}`] : []),
		...(failed ? ["katy reset, cleaned and reverted nothing"] : []),
	].join("\n");
}
