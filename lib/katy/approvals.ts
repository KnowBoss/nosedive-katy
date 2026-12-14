import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { runningApps } from "./apps.ts";
import { KatyError } from "./channel.ts";
import { slotHolder } from "./guard.ts";
import { parseDuration, setting } from "./takeover.ts";

/**
 * Approval cards (goal brij-approve-hook): a call the harness is about to prompt for, held for the pilot's Allow or Deny in
 * an app (brij) instead of the terminal. Katy keeps each card as a file of its own in `.nosedive/local/katy/approvals/`,
 * so a card outlives an app's restart, and the app reads them over its rpc (the `approvals` event). Only the app's own
 * named rpc decides one (`approval-decide`): never katy's session, a token or the hook itself, except a low-risk card's
 * opt-in auto-allow. Hard floors (`hardFloor`) are deterministic and never auto-allowed.
 */

export type Grade = "low" | "mid" | "high";
export type CardState = "pending" | "allow" | "deny" | "expired";
export type DocLink = { id: string; name: string | null; path: string | null };

export type ApprovalCard = {
	id: string;
	at: string;
	/** When the hook stops waiting and the harness's own prompt shows. */
	expiresAt: string;
	/** When a low-risk card allows itself (the pilot's `Auto-allow low after`), else null. */
	autoAt: string | null;
	event: string;
	tool: string;
	/** What runs: a Bash command, else the tool's input as JSON; secrets redacted. */
	command: string;
	/** The card's line after who asks: "run `git push origin main`". */
	summary: string;
	label: string;
	hint: string;
	grade: Grade | null;
	/** The hard floor it hits, in words, else null. */
	floor: string | null;
	/** Who asks, long ("ada-stone, a general-purpose subagent (a04ed4ad) of KATY ...") and short ("ada-stone"). */
	asker: string;
	askerShort: string;
	askerKind: string;
	agent: string | null;
	cwd: string;
	session: string | null;
	agentId: string | null;
	agentType: string | null;
	feat: DocLink | null;
	dive: (DocLink & { feat: string | null }) | null;
	state: CardState;
	decidedAt: string | null;
	/** Who decided: the pilot's user name, `auto-low`, or `timeout`. */
	by: string | null;
};

// ---- the pilot's settings, in their own `.nosedive/local/KATY.md`

export type ApproveConfig = {
	/** How long the hook waits for the pilot before the harness prompts. */
	waitMs: number;
	/** Grade each card with katy's own rules (`Risk grade: on`). */
	grade: boolean;
	/** An independent grader: a command reading the call's JSON on stdin and printing low, mid or high (`Risk grader`). */
	grader: string | null;
	/** Allow a card every grader graded low once this long passed with no answer (`Auto-allow low after`); null: never. */
	autoLowMs: number | null;
};

export const DEFAULT_WAIT_MS = 300_000;
/** The longest wait: inside Claude Code's 600 s hook timeout, with room to answer. */
export const MAX_WAIT_MS = 540_000;
export const MIN_WAIT_MS = 5_000;
/** The timeout `katy:hook install` gives the permission hook, in seconds (Claude Code's default for a command hook). */
export const HOOK_TIMEOUT_S = 600;

/**
 * The pilot's approval settings from KATY.md, each optional:
 *
 *     - **Approve wait**: 5m          how long a card waits (5 s to 9 min; default 5 min)
 *     - **Risk grade**: on            katy grades each card low, mid or high (default off)
 *     - **Risk grader**: <command>    an independent grader too (default none)
 *     - **Auto-allow low after**: 2m  a card every grader graded low allows itself (default off; never a floor)
 */
export function parseApproveConfig(text: string): ApproveConfig {
	const wait = setting(text, /approve wait/);
	const waitMs = wait === undefined ? DEFAULT_WAIT_MS : parseDuration(wait) ?? DEFAULT_WAIT_MS;
	const grade = /^(on|yes|true)\b/i.test(setting(text, /risk grade/) ?? "");
	const grader = setting(text, /risk grader/)?.replace(/^`|`$/g, "").trim() || null;
	const auto = setting(text, /auto[\s-]?allow low after/);
	const autoLowMs = auto === undefined ? null : parseDuration(auto) ?? null;
	return { waitMs: Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, waitMs)), grade: grade || Boolean(grader), grader, autoLowMs: grade || grader ? autoLowMs : null };
}

export function approveConfig(local: string): ApproveConfig {
	try {
		const file = join(local, "KATY.md");
		return parseApproveConfig(existsSync(file) ? readFileSync(file, "utf8") : "");
	} catch {
		return parseApproveConfig("");
	}
}

// ---- who can answer: an app the pilot runs, holding its katy:rpc

/**
 * The running app (its `serve.json`, pid alive) whose named katy:rpc holds its slot and said it shows approval cards
 * (`hello` with `approvals: true`, recorded in the slot), or null: no card would be seen, so the harness prompts at once.
 */
export function connectedApp(local: string, katyDir: string): string | null {
	for (const app of runningApps(local)) {
		try {
			const held = JSON.parse(readFileSync(join(katyDir, "rpc", `${app.name}.json`), "utf8")) as { pid?: unknown; appPid?: unknown; approvals?: unknown };
			if (held.approvals === true && slotHolder(held, -1) !== null) return app.name;
		} catch { /* no rpc for this app */ }
	}
	return null;
}

// ---- reading a shell command: its simple commands, as words

/** A word holding something the hook doesn't resolve: a variable, a command substitution, a backtick. */
export const UNRESOLVED = "\u0000";

/**
 * The simple commands in a shell line, each as its words with quotes removed: split on `;`, `&&`, `||`, `|`, `&`, newlines
 * and parentheses; a `$(...)` or backtick's script read as commands of its own (the word holding it marked unresolved), and
 * so is `sh -c`'s or `eval`'s; redirections dropped; leading assignments and wrappers (`sudo`, `env`, `time`, `nohup`,
 * `exec`, `command`, `xargs`, `timeout <n>`, `nice`) skipped. Over-splitting is safe: each part is checked on its own.
 */
export function simpleCommands(line: string, depth = 0): string[][] {
	const out: string[][] = [];
	let words: string[] = [];
	let word = "";
	let inWord = false;
	const endWord = () => {
		if (inWord) words.push(word);
		word = "";
		inWord = false;
	};
	const endCommand = () => {
		endWord();
		if (words.length) out.push(...expand(words, depth));
		words = [];
	};
	/** The script of a `$(` at `i` (just past it) to its matching `)`, and where it ends. */
	const sub = (i: number, close: string): [string, number] => {
		let level = 1;
		let j = i;
		let quote: string | null = null;
		for (; j < line.length; j++) {
			const c = line[j]!;
			if (quote) {
				if (c === "\\" && quote === '"') j++;
				else if (c === quote) quote = null;
				continue;
			}
			if (c === "\\") { j++; continue; }
			if ((c === "'" || c === '"') && close === ")") { quote = c; continue; }
			if (close === "`" && c === "`") return [line.slice(i, j), j];
			if (close === ")" && c === "(") level++;
			if (close === ")" && c === ")" && --level === 0) return [line.slice(i, j), j];
		}
		return [line.slice(i), line.length];
	};
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (c === "\\") {
			if (line[i + 1] === "\n") { i++; continue; }
			word += line[i + 1] ?? "";
			inWord = true;
			i++;
			continue;
		}
		if (c === "'") {
			const end = line.indexOf("'", i + 1);
			word += line.slice(i + 1, end < 0 ? line.length : end);
			inWord = true;
			i = end < 0 ? line.length : end;
			continue;
		}
		if (c === '"') {
			inWord = true;
			let j = i + 1;
			for (; j < line.length && line[j] !== '"'; j++) {
				const d = line[j]!;
				if (d === "\\" && /["\\$`\n]/.test(line[j + 1] ?? "")) { word += line[++j]; continue; }
				if (d === "$" && line[j + 1] === "(") {
					const [script, end] = sub(j + 2, ")");
					if (depth < 4) out.push(...simpleCommands(script, depth + 1));
					word += UNRESOLVED;
					j = end;
					continue;
				}
				if (d === "`") {
					const [script, end] = sub(j + 1, "`");
					if (depth < 4) out.push(...simpleCommands(script, depth + 1));
					word += UNRESOLVED;
					j = end;
					continue;
				}
				if (d === "$" && /[A-Za-z_{0-9@*#?!-]/.test(line[j + 1] ?? "")) word += UNRESOLVED;
				word += d;
			}
			i = j;
			continue;
		}
		if (c === "$" && line[i + 1] === "(") {
			const [script, end] = sub(i + 2, ")");
			if (depth < 4) out.push(...simpleCommands(script, depth + 1));
			word += UNRESOLVED;
			inWord = true;
			i = end;
			continue;
		}
		if (c === "`") {
			const [script, end] = sub(i + 1, "`");
			if (depth < 4) out.push(...simpleCommands(script, depth + 1));
			word += UNRESOLVED;
			inWord = true;
			i = end;
			continue;
		}
		if (c === "$" && /[A-Za-z_{0-9@*#?!-]/.test(line[i + 1] ?? "")) {
			word += UNRESOLVED + c;
			inWord = true;
			continue;
		}
		// `2>&1`, `>&2`, `&>`: a redirection, not a separator.
		if (c === "&" && (/[<>]$/.test(word) || line[i + 1] === ">")) {
			word += c;
			inWord = true;
			continue;
		}
		if (c === ";" || c === "&" || c === "|" || c === "\n" || c === "(" || c === ")") {
			endCommand();
			continue;
		}
		if (c === " " || c === "\t" || c === "\r") {
			endWord();
			continue;
		}
		word += c;
		inWord = true;
	}
	endCommand();
	return out;
}

const WRAPPERS = new Set(["sudo", "env", "time", "nohup", "exec", "command", "builtin", "xargs", "nice", "stdbuf", "doas", "!", "{", "}", "then", "do", "else", "if", "while", "until"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/** One simple command's words, redirections, assignments and wrappers dropped; `sh -c` and `eval` read as scripts. */
function expand(raw: string[], depth: number): string[][] {
	const words: string[] = [];
	for (let k = 0; k < raw.length; k++) {
		const w = raw[k]!;
		if (/^\d*(?:>>?|<<?<?|&>>?|>&|<&)$/.test(w)) { k++; continue; }
		if (/^\d*(?:>>?|<<?|&>>?|>&|<&)\S/.test(w)) continue;
		words.push(w);
	}
	let at = 0;
	for (;;) {
		const w = words[at];
		if (w === undefined) return [];
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { at++; continue; }
		if (WRAPPERS.has(w)) {
			at++;
			// A wrapper's own options (`sudo -u root`, `env -i`, `nice -n 5`), skipped with the value of the ones that take one.
			while (words[at]?.startsWith("-")) at += /^-[unCgp]$/.test(words[at]!) ? 2 : 1;
			continue;
		}
		if (w === "timeout") {
			at++;
			while (words[at]?.startsWith("-")) at++;
			at++;
			continue;
		}
		break;
	}
	const rest = words.slice(at);
	const name = (rest[0] ?? "").replace(/^.*\//, "");
	if (depth < 4 && SHELLS.has(name)) {
		const c = rest.findIndex((w, k) => k > 0 && /^-[a-z]*c[a-z]*$/.test(w));
		if (c > 0 && rest[c + 1] !== undefined) return simpleCommands(rest[c + 1]!, depth + 1);
	}
	if (depth < 4 && name === "eval") return simpleCommands(rest.slice(1).join(" "), depth + 1);
	return rest.length ? [rest] : [];
}

// ---- hard floors: what never auto-allows and always goes to the pilot

const gitOut = (dir: string, args: string[]): string | null => {
	const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true, timeout: 5000 });
	return r.status === 0 ? r.stdout.trim() : null;
};
const cfg = (dir: string, key: string) => gitOut(dir, ["config", "--get", key]) || null;
const cfgAll = (dir: string, key: string) => (gitOut(dir, ["config", "--get-all", key]) ?? "").split("\n").filter(Boolean);

/** A short-option cluster (`-fu`, `-dr`) that holds one of `letters`. */
const cluster = (w: string, letters: string) => /^-[A-Za-z]+$/.test(w) && [...w.slice(1)].some((c) => letters.includes(c));

/** The trunk's names for a push: main, master, trunk, and the remote's default branch (`refs/remotes/<remote>/HEAD`). */
function trunkNames(dir: string, remote: string): Set<string> {
	const names = new Set(["main", "master", "trunk"]);
	const head = /^[\w.-]+$/.test(remote) ? gitOut(dir, ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`]) : null;
	if (head?.startsWith(`${remote}/`)) names.add(head.slice(remote.length + 1));
	return names;
}

/** Why a `git push` (its words after `push`) is a floor, run in `dir`, or null. */
function pushFloor(args: string[], dir: string): string | null {
	const plain: string[] = [];
	for (let k = 0; k < args.length; k++) {
		const w = args[k]!;
		if (w === "--") { plain.push(...args.slice(k + 1)); break; }
		if (w === "-o" || w === "--push-option" || w === "--repo" || w === "--receive-pack" || w === "--exec") { k++; continue; }
		if (w === "--force" || cluster(w, "f")) return "a force push without a lease";
		if (w === "--delete" || cluster(w, "d")) return "deletes a remote branch or tag";
		if (w === "--prune") return "deletes remote branches (--prune)";
		if (w === "--mirror") return "a mirror push (it can overwrite and delete any ref)";
		if (w === "--all" || w === "--branches") return "pushes every branch, the trunk included";
		if (w.startsWith("-")) continue;
		plain.push(w);
	}
	if (plain.some((w) => w.includes(UNRESOLVED))) return "a push whose target the hook can't resolve (a variable or substitution)";
	const branch = gitOut(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	const remote = plain[0] ?? (branch ? cfg(dir, `branch.${branch}.pushRemote`) || cfg(dir, "remote.pushDefault") || cfg(dir, `branch.${branch}.remote`) : null) ?? "origin";
	const trunk = trunkNames(dir, remote);
	const isTrunk = (ref: string) => trunk.has(ref.replace(/^refs\/heads\//, ""));
	const specs = plain.slice(1);
	if (specs.length) {
		for (const spec of specs) {
			if (spec.startsWith("+")) return "a force push without a lease (+refspec)";
			const colon = spec.indexOf(":");
			const [src, dst] = colon >= 0 ? [spec.slice(0, colon), spec.slice(colon + 1)] : [spec, null];
			if (!src && dst !== null) return "deletes a remote branch or tag (:ref)";
			const target = dst ?? (src === "HEAD" || src === "@" ? branch : src);
			if (!target) return "a push from a detached HEAD the hook can't place";
			if (isTrunk(target)) return `pushes to the trunk (${target.replace(/^refs\/heads\//, "")})`;
		}
		return null;
	}
	if (!branch) return "a push from a detached HEAD the hook can't place";
	const mapped = cfgAll(dir, `remote.${remote}.push`);
	if (mapped.length) {
		const hit = mapped.map((s) => s.replace(/^\+/, "").split(":")).find(([s]) => s === `refs/heads/${branch}` || s === branch || s === "HEAD");
		if (!hit || hit.length !== 2) return `a push whose target the hook can't resolve (remote.${remote}.push)`;
		return isTrunk(hit[1]!) ? `pushes to the trunk (${hit[1]!.replace(/^refs\/heads\//, "")})` : null;
	}
	const mode = cfg(dir, "push.default") ?? "simple";
	if (mode === "matching") return "a matching push (every branch with a remote counterpart, the trunk included)";
	const merge = mode === "upstream" ? cfg(dir, `branch.${branch}.merge`) : null;
	const target = merge ?? branch;
	return isTrunk(target) ? `pushes to the trunk (${target.replace(/^refs\/heads\//, "")})` : null;
}

/** Azure CLI verbs that change a resource or a permission; reads (show, list, get, query, wait, exists) aren't. */
const AZ_WRITES = new Set(["create", "delete", "update", "set", "add", "remove", "assign", "unassign", "grant", "revoke", "purge", "deallocate", "stop", "start", "restart", "reset", "import", "deploy", "apply", "upgrade", "scale", "move", "rotate", "renew", "regenerate", "attach", "detach", "enable", "disable", "invoke", "run", "redeploy", "reimage", "resize", "swap", "restore", "recover", "approve", "reject", "lock", "unlock", "generalize", "capture", "convert", "failover", "put", "patch", "post", "rollback", "cancel", "clear", "replace"]);
/** Azure CLI groups that change nothing in Azure (the CLI's own config, login, the local account cache, tooling). */
const AZ_LOCAL = new Set(["account", "config", "login", "logout", "extension", "bicep", "cloud", "version", "find", "interactive", "configure", "init", "feedback", "survey", "upgrade", "self-test", "cache"]);

function azFloor(args: string[]): string | null {
	const path: string[] = [];
	for (const w of args) {
		if (w.startsWith("-")) break;
		path.push(w);
	}
	if (!path.length || AZ_LOCAL.has(path[0]!)) return null;
	if (path[0] === "rest") {
		const m = args.findIndex((w) => w === "--method" || w === "-m");
		const method = (m >= 0 ? args[m + 1] : "get")?.toLowerCase() ?? "get";
		return method === "get" || method === "head" ? null : `an Azure REST ${method.toUpperCase()} (az rest)`;
	}
	const verb = path[path.length - 1]!;
	return AZ_WRITES.has(verb) || path.some((w) => w.includes(UNRESOLVED)) ? `changes Azure resources or permissions (az ${path.join(" ").replaceAll(UNRESOLVED, "$")})` : null;
}

/** The temp dirs an `rm -rf` may clear without the pilot: the OS's, /tmp, /var/tmp and TMPDIR, as given and real. */
export function tempRoots(env: NodeJS.ProcessEnv = process.env): string[] {
	const roots = new Set<string>();
	for (const dir of [tmpdir(), "/tmp", "/var/tmp", env.TMPDIR, env.TEMP, env.TMP]) {
		if (!dir) continue;
		roots.add(resolve(dir));
		try {
			// Real too: macOS's /tmp is /private/tmp.
			roots.add(realpathSync(dir));
		} catch { /* not there */ }
	}
	return [...roots];
}

function rmFloor(args: string[], dir: string, env: NodeJS.ProcessEnv): string | null {
	let recursive = false;
	let force = false;
	const targets: string[] = [];
	let options = true;
	for (const w of args) {
		if (options && w === "--") { options = false; continue; }
		if (options && w.startsWith("--")) {
			if (w === "--recursive") recursive = true;
			if (w === "--force") force = true;
			continue;
		}
		if (options && /^-[A-Za-z]+$/.test(w)) {
			if (cluster(w, "rR")) recursive = true;
			if (cluster(w, "f")) force = true;
			continue;
		}
		targets.push(w);
	}
	if (!recursive || !force) return null;
	const home = env.HOME || homedir();
	const roots = tempRoots(env);
	for (const t of targets) {
		if (t.includes(UNRESOLVED) || /^~[^/]/.test(t)) return "rm -rf of a path the hook can't resolve (a variable or substitution)";
		const path = resolve(dir, t === "~" ? home : t.startsWith("~/") ? join(home, t.slice(2)) : t);
		if (!roots.some((root) => path.startsWith(root.endsWith(sep) ? root : root + sep))) return `rm -rf outside the temp dirs (${t})`;
	}
	return null;
}

/**
 * The hard floor a tool call hits, in words, or null: a push to the trunk (main, master, trunk, the remote's default
 * branch; `--all`, `--mirror`, a matching push, or a target the hook can't resolve), a force push without a lease
 * (`--force`, `-f`, `+refspec`; `--force-with-lease` alone is fine), deleting a branch or tag (`git branch -d/-D`,
 * `git tag -d`, `push --delete`, `:ref`, `--prune`, `update-ref -d`), an Azure write (`az <group> <write verb>`,
 * `az rest` but GET), and `rm -rf` of anything outside the temp dirs. Only Bash commands; read as `simpleCommands` does.
 */
export function hardFloor(tool: string, input: Record<string, unknown>, cwd: string, env: NodeJS.ProcessEnv = process.env): string | null {
	if (tool !== "Bash" || typeof input.command !== "string") return null;
	let dir = cwd;
	for (const words of simpleCommands(input.command)) {
		const name = words[0]!.replace(/^.*\//, "");
		if (name === "cd" && words[1] && !words[1].includes(UNRESOLVED)) {
			dir = resolve(dir, words[1] === "~" ? env.HOME || homedir() : words[1]);
			continue;
		}
		let why: string | null = null;
		if (name === "git") {
			let at = 1;
			let here = dir;
			for (; at < words.length && words[at]!.startsWith("-"); at++) {
				const w = words[at]!;
				if (w === "-C") here = resolve(here, words[++at] ?? ".");
				else if (w === "-c" || w === "--git-dir" || w === "--work-tree" || w === "--namespace") at++;
			}
			const sub = words[at];
			const args = words.slice(at + 1);
			if (here.includes(UNRESOLVED)) here = dir;
			if (sub === "push") why = pushFloor(args, isAbsolute(here) ? here : resolve(here));
			else if (sub === "branch" && args.some((w) => w === "--delete" || cluster(w, "dD"))) why = "deletes a branch";
			else if (sub === "tag" && args.some((w) => w === "--delete" || cluster(w, "d"))) why = "deletes a tag";
			else if (sub === "update-ref" && args.some((w) => w === "-d" || w === "--stdin")) why = "deletes or rewrites a ref (update-ref)";
		} else if (name === "az") why = azFloor(words.slice(1));
		else if (name === "rm") why = rmFloor(words.slice(1), dir, env);
		if (why) return why;
	}
	return null;
}

// ---- the risk grade: katy's own rules, and an independent grader on top

const READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "WebSearch", "TodoWrite", "TaskList", "TaskGet", "ToolSearch"]);
const LOW_COMMANDS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "rg", "egrep", "fgrep", "echo", "printf", "pwd", "which", "type", "file", "stat", "du", "df", "diff", "sort", "uniq", "cut", "tr", "jq", "true", "false", "date", "whoami", "id", "uname", "basename", "dirname", "realpath", "readlink", "test", "[", "less", "more", "tree", "column", "nl", "seq", "sleep", "cmp", "comm", "md5sum", "sha256sum", "hostname"]);
const GIT_READS = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "ls-tree", "blame", "describe", "shortlog", "reflog", "cat-file", "merge-base", "grep", "rev-list", "name-rev", "for-each-ref", "show-ref", "symbolic-ref", "check-ignore", "count-objects", "var", "help", "version", "whatchanged"]);
const HIGH_COMMANDS = new Set(["sudo", "doas", "dd", "mkfs", "shutdown", "reboot", "kill", "pkill", "killall", "chown", "chmod", "curl", "wget", "ssh", "scp", "rsync", "kubectl", "helm", "terraform", "docker", "podman"]);

function commandGrade(words: string[]): Grade {
	const name = words[0]!.replace(/^.*\//, "");
	const args = words.slice(1);
	if (LOW_COMMANDS.has(name)) return "low";
	if (name === "find") return args.some((w) => w === "-delete" || w.startsWith("-exec") || w.startsWith("-ok")) ? "mid" : "low";
	if (name === "sed") return args.some((w) => /^-[a-zA-Z]*i/.test(w) || w.startsWith("--in-place")) ? "mid" : "low";
	if (name === "git") {
		const sub = args.find((w) => !w.startsWith("-"));
		if (!sub || GIT_READS.has(sub)) return "low";
		if (sub === "branch" || sub === "tag" || sub === "remote" || sub === "stash" || sub === "worktree" || sub === "config") return args.length <= 2 || args.some((w) => w === "--list" || w === "-l" || w === "-v" || w === "-a" || w === "list" || w === "--get" || w === "show") ? "low" : "mid";
		if (sub === "fetch") return "low";
		if (sub === "push" || sub === "reset" || sub === "clean" || sub === "rebase" || sub === "filter-branch" || sub === "filter-repo") return "high";
		return "mid";
	}
	if (name === "gh") {
		const [group, verb] = args.filter((w) => !w.startsWith("-"));
		if (verb === "view" || verb === "list" || verb === "status" || verb === "checks" || verb === "diff") return "low";
		if (group === "api") return args.some((w) => /^(-X|--method)$/.test(w)) ? "high" : "low";
		if (verb === "merge" || verb === "delete" || group === "release" || group === "secret") return "high";
		return "mid";
	}
	if (name === "npm" || name === "pnpm" || name === "yarn") {
		const sub = args.find((w) => !w.startsWith("-"));
		if (sub === "publish" || sub === "unpublish" || sub === "deprecate") return "high";
		if (sub === "test" || sub === "ls" || sub === "view" || sub === "outdated" || (sub === "run" && /^(test|typecheck|lint|check)/.test(args[args.indexOf(sub) + 1] ?? ""))) return "low";
		return "mid";
	}
	if (name === "rm") return args.some((w) => cluster(w, "rR") || w === "--recursive") ? "high" : "mid";
	if (name === "az") return azFloor(args) ? "high" : "low";
	if (HIGH_COMMANDS.has(name)) return "high";
	return "mid";
}

const ORDER: Grade[] = ["low", "mid", "high"];
const maxGrade = (grades: Grade[]): Grade => ORDER[Math.max(0, ...grades.map((g) => ORDER.indexOf(g)))]!;

/** Katy's own grade for a call: high for a floor; a Bash command its riskiest simple command; reads low, edits mid. */
export function gradeCall(tool: string, input: Record<string, unknown>, floor: string | null): Grade {
	if (floor) return "high";
	if (READ_ONLY_TOOLS.has(tool)) return "low";
	if (tool === "Bash" && typeof input.command === "string") {
		const parts = simpleCommands(input.command);
		if (!parts.length) return "mid";
		return maxGrade(parts.map(commandGrade));
	}
	return "mid";
}

/** An independent grader's grade: `command` run with the call's JSON on stdin, its first low, mid or high; null on failure. */
export function runGrader(command: string, call: Record<string, unknown>, cwd: string): Grade | null {
	try {
		const r = spawnSync(command, { shell: true, input: JSON.stringify(call), encoding: "utf8", cwd, timeout: 30_000, windowsHide: true });
		const word = /\b(low|mid|medium|high)\b/i.exec(r.stdout ?? "")?.[1]?.toLowerCase();
		return word === "medium" ? "mid" : (word as Grade | undefined) ?? null;
	} catch {
		return null;
	}
}

// ---- the cards, one file each

export const approvalsDir = (katyDir: string) => join(katyDir, "approvals");
const cardFile = (katyDir: string, id: string) => join(approvalsDir(katyDir), `${id}.json`);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** How long a decided or expired card's file is kept (a late reader, an app's history), then swept. */
const KEEP_MS = 60 * 60_000;

function readCard(katyDir: string, id: string): ApprovalCard | null {
	try {
		return JSON.parse(readFileSync(cardFile(katyDir, id), "utf8")) as ApprovalCard;
	} catch {
		return null;
	}
}

function writeCard(katyDir: string, card: ApprovalCard) {
	mkdirSync(approvalsDir(katyDir), { recursive: true });
	const tmp = join(approvalsDir(katyDir), `.${card.id}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
	writeFileSync(tmp, `${JSON.stringify(card, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, cardFile(katyDir, card.id));
}

/** Runs `work` holding a card's lock (a directory, made atomically), so a decide and an expiry never both win. */
function withCard<T>(katyDir: string, id: string, work: () => T): T {
	const lock = join(approvalsDir(katyDir), `${id}.lock`);
	const until = Date.now() + 5000;
	mkdirSync(approvalsDir(katyDir), { recursive: true });
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch {
			// A lock older than 10 s is a dead process's.
			try {
				if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { recursive: true, force: true });
			} catch { /* gone */ }
			if (Date.now() > until) throw new KatyError("Another process holds this approval card's lock.", 409, "busy");
			const end = Date.now() + 20;
			while (Date.now() < end) { /* a short spin: the lock is held for one file write */ }
		}
	}
	try {
		return work();
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}

export type CardFields = Omit<ApprovalCard, "id" | "at" | "expiresAt" | "autoAt" | "state" | "decidedAt" | "by">;

/** Records a pending card that waits `waitMs` (and allows itself at `autoLowMs` when given and sooner); answers it. */
export function requestApproval(katyDir: string, fields: CardFields, opts: { waitMs: number; autoLowMs?: number | null; now?: number }): ApprovalCard {
	const now = opts.now ?? Date.now();
	const waitMs = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, opts.waitMs));
	const auto = opts.autoLowMs && opts.autoLowMs < waitMs && fields.grade === "low" && !fields.floor ? new Date(now + opts.autoLowMs).toISOString() : null;
	const autoNote = auto ? `Low risk: it allows itself after ${Math.round(opts.autoLowMs! / 1000) >= 120 ? `${Math.round(opts.autoLowMs! / 60_000)} min` : `${Math.round(opts.autoLowMs! / 1000)} s`} unless you answer.` : "";
	const hint = [fields.hint, autoNote].filter(Boolean).join(" ");
	const card: ApprovalCard = { id: randomUUID(), at: new Date(now).toISOString(), expiresAt: new Date(now + waitMs).toISOString(), autoAt: auto, ...fields, hint, state: "pending", decidedAt: null, by: null };
	writeCard(katyDir, card);
	sweep(katyDir, now);
	return card;
}

/** Drops card files decided or expired over an hour ago, and pending ones past their expiry by as long (a hook that died). */
function sweep(katyDir: string, now: number) {
	let names: string[];
	try {
		names = readdirSync(approvalsDir(katyDir));
	} catch {
		return;
	}
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		const card = readCard(katyDir, name.slice(0, -5));
		const end = card ? Date.parse(card.decidedAt ?? card.expiresAt) : 0;
		if (!card || now - end > KEEP_MS) rmSync(join(approvalsDir(katyDir), name), { force: true });
	}
}

/** The cards waiting on the pilot now, oldest first: pending and not past their expiry. */
export function pendingApprovals(katyDir: string, now = Date.now()): ApprovalCard[] {
	let names: string[];
	try {
		names = readdirSync(approvalsDir(katyDir));
	} catch {
		return [];
	}
	return names.filter((name) => name.endsWith(".json")).flatMap((name) => {
		const card = readCard(katyDir, name.slice(0, -5));
		return card && card.state === "pending" && Date.parse(card.expiresAt) > now ? [card] : [];
	}).sort((a, b) => a.at.localeCompare(b.at));
}

/**
 * Decides a pending card: `allow` or `deny`, by `by` (the pilot's user, `auto-low`). The same outcome again answers the
 * card as it is; another is refused `already`; a card past its expiry `expired`; none `missing`.
 */
export function decideApproval(katyDir: string, id: string, outcome: string, by: string | null, now = Date.now()): ApprovalCard {
	if (!ID.test(id)) throw new KatyError(`An approval is named by its id, not ${JSON.stringify(id)}.`, 400, "invalid");
	if (outcome !== "allow" && outcome !== "deny") throw new KatyError(`An approval is decided allow or deny, not ${JSON.stringify(outcome)}.`, 400, "invalid");
	return withCard(katyDir, id, () => {
		const card = readCard(katyDir, id);
		if (!card) throw new KatyError(`There is no approval card ${id}.`, 404, "missing");
		if (card.state === outcome) return card;
		if (card.state !== "pending") throw new KatyError(card.state === "expired" ? `Approval ${id} expired at ${card.decidedAt}: the harness asked in the terminal.` : `Approval ${id} was already decided ${card.state}.`, 409, card.state === "expired" ? "expired" : "already");
		if (Date.parse(card.expiresAt) <= now) throw new KatyError(`Approval ${id} expired at ${card.expiresAt}: the harness asks in the terminal.`, 409, "expired");
		const decided: ApprovalCard = { ...card, state: outcome, decidedAt: new Date(now).toISOString(), by };
		writeCard(katyDir, decided);
		return decided;
	});
}

/** Expires a card still pending (the hook gave up), answering it as it ends up: a decision that just came still counts. */
export function expireApproval(katyDir: string, id: string, now = Date.now()): ApprovalCard | null {
	return withCard(katyDir, id, () => {
		const card = readCard(katyDir, id);
		if (!card || card.state !== "pending") return card;
		const expired: ApprovalCard = { ...card, state: "expired", decidedAt: new Date(now).toISOString(), by: "timeout" };
		writeCard(katyDir, expired);
		return expired;
	});
}

/**
 * Waits for a card to be decided: polls its file every `pollMs`; at its `autoAt` (a low-risk card the pilot lets allow
 * itself) decides it allow by `auto-low`; at its expiry (or `timeoutMs`, if sooner) expires it. Answers the card as it
 * ended, null when its file is gone.
 */
export async function waitApproval(katyDir: string, id: string, opts: { timeoutMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Promise<ApprovalCard | null> {
	const now = opts.now ?? Date.now;
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
	const first = readCard(katyDir, id);
	if (!first) return null;
	const deadline = Math.min(Date.parse(first.expiresAt), opts.timeoutMs === undefined ? Infinity : now() + opts.timeoutMs);
	for (;;) {
		const card = readCard(katyDir, id);
		if (!card) return null;
		if (card.state !== "pending") return card;
		const t = now();
		if (card.autoAt && Date.parse(card.autoAt) <= t && t < Date.parse(card.expiresAt)) {
			try {
				return decideApproval(katyDir, id, "allow", "auto-low", t);
			} catch {
				continue;
			}
		}
		if (t >= deadline) return t >= Date.parse(card.expiresAt) ? expireApproval(katyDir, id, t) : card;
		await sleep(Math.max(1, Math.min(opts.pollMs ?? 250, deadline - t)));
	}
}
