import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign as edSign, verify as edVerify } from "node:crypto";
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
	/** What made the card: the harness's hook (`hook`: who asks comes from its JSON) or a plain command (`command`: unverified). */
	via: "hook" | "command";
	/** The app's public key (PEM) the card was made for: its decision is signed by the matching private key, held in the app's rpc only. */
	appKey: string | null;
	/** What the decision binds to: a hash of the tool, cwd, command and floor. */
	digest: string;
	/** The signed decision: only an app's named rpc (its private key) makes one; the waiting hook verifies it. */
	decision: { outcome: "allow" | "deny"; by: string | null; at: string; sig: string } | null;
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
/** The longest wait: inside Claude Code's 600 s hook timeout, with room for a cold npx start and a grader (30 s). */
export const MAX_WAIT_MS = 500_000;
export const MIN_WAIT_MS = 5_000;
/** The timeout `katy:hook install` gives the permission hook, in seconds (Claude Code's default for a command hook). */
export const HOOK_TIMEOUT_S = 600;

/**
 * The pilot's approval settings from KATY.md, each optional:
 *
 *     - **Approve wait**: 5m          how long a card waits (5 s to 8 min; default 5 min)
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

// ---- who can answer: the app's own named rpc, proven by a signature

/** The private half of an app rpc's decision key: kept in that process's memory only; the public half is in its slot. */
export type Signer = { publicKey: string; sign: (message: string) => string };

/** A fresh Ed25519 key for one named rpc: it signs the decisions its app makes, and only the public key is ever written down. */
export function newSigner(): Signer {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(), sign: (message) => edSign(null, Buffer.from(message), privateKey).toString("base64") };
}

/** What a decision signs: the card, the outcome, the expiry and what the call was (so a card changed after is refused). */
export const decisionMessage = (id: string, outcome: string, expiresAt: string, digest: string) => `katy-approval\n${id}\n${outcome}\n${expiresAt}\n${digest}`;

/** The hash a decision binds to: the call's tool, directory, command and hard floor. */
export const callDigest = (tool: string, cwd: string, command: string, floor: string | null) => createHash("sha256").update([tool, cwd, command, floor ?? ""].join("\u0000")).digest("hex");

/** Whether `sig` is `pub`'s signature of `message`. */
export function verifySig(pub: string, message: string, sig: string): boolean {
	try {
		return edVerify(null, Buffer.from(message), createPublicKey(pub), Buffer.from(sig, "base64"));
	} catch {
		return false;
	}
}

/**
 * The app that may decide approval cards now, with its public key, or null. It must be running (its `serve.json`, pid
 * alive), its named katy:rpc must hold its slot, that rpc's app pid (`KATY_APP_PID`) must be the pid `serve.json` names,
 * and the app must have said (`hello` with `approvals: true`) that a page is open to show cards. `app` narrows it to one.
 * This is a check of a process's claims, not of its identity: a process with the pilot's file access can write these
 * files too (see the README, "Approvals").
 */
export function qualifiedApp(local: string, katyDir: string, app?: string): { app: string; pub: string } | null {
	for (const running of runningApps(local)) {
		if (app !== undefined && running.name !== app) continue;
		try {
			const held = JSON.parse(readFileSync(join(katyDir, "rpc", `${running.name}.json`), "utf8")) as { pid?: unknown; appPid?: unknown; approvals?: unknown; approvalsKey?: unknown };
			if (held.approvals !== true || typeof held.approvalsKey !== "string" || slotHolder(held, -1) === null) continue;
			if (typeof held.appPid !== "number" || held.appPid !== running.pid) continue;
			return { app: running.name, pub: held.approvalsKey };
		} catch { /* no rpc for this app */ }
	}
	return null;
}

/** The name of the app that may decide cards now, or null: no card would be seen, so the harness prompts at once. */
export function connectedApp(local: string, katyDir: string): string | null {
	return qualifiedApp(local, katyDir)?.app ?? null;
}

// ---- reading a shell command: its simple commands, as words

/** A word holding something the hook doesn't resolve: a variable, a command substitution, a backtick. */
export const UNRESOLVED = "\u0000";
/** The name of a command the reader could not read through (a wrapper it doesn't know the options of). */
export const WRAPPED = "\u0001wrapped";
/** The name of a shell run on a script or on stdin, which can't be read. */
export const SHELL_SCRIPT = "\u0001shell";
/** Simple commands that redirect output or set a variable first: their effects reach past their own name. */
const MUTATES = new WeakSet<string[]>();
export const mutates = (words: string[]) => MUTATES.has(words);

/**
 * The simple commands in a shell line, each as its words with quotes removed: split on `;`, `&&`, `||`, `|`, `&`, newlines
 * and parentheses; a `$(...)` or backtick's script read as commands of its own (the word holding it marked unresolved), and
 * so is `sh -c`'s, `env -S`'s or `eval`'s; redirections and leading assignments dropped (the command is marked, see
 * `mutates`); wrappers (`sudo`, `env`, `time`, `nohup`, `exec`, `command`, `xargs`, `timeout`, `nice`, `stdbuf`) read through
 * by their own options, and one with an option the reader doesn't know becomes a `WRAPPED` command; a shell run with no
 * `-c` (a script, or stdin as in `echo ... | sh`) a `SHELL_SCRIPT` one. Over-splitting is safe: each part is checked on its own.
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

/** Wrappers: their options that take a value (`valued`), and how many positional words they take before the command. */
const WRAPPERS: Record<string, { valued: string[]; positional?: number }> = {
	sudo: { valued: ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U", "-r", "-t"] }, doas: { valued: ["-u", "-C"] },
	env: { valued: ["-u", "-C", "-S"] }, nice: { valued: ["-n"] }, nohup: { valued: [] }, time: { valued: ["-f", "-o"] },
	exec: { valued: ["-a"] }, command: { valued: [] }, builtin: { valued: [] }, stdbuf: { valued: ["-i", "-o", "-e"] },
	timeout: { valued: ["-s", "-k"], positional: 1 }, xargs: { valued: ["-I", "-L", "-n", "-P", "-s", "-d", "-E", "-a"] },
	"!": { valued: [] }, "{": { valued: [] }, "}": { valued: [] }, then: { valued: [] }, do: { valued: [] }, else: { valued: [] }, if: { valued: [] }, while: { valued: [] }, until: { valued: [] },
};
const LONG_FLAGS = new Set(["--foreground", "--preserve-status", "--verbose", "--null", "--no-run-if-empty", "--open-tty", "--interactive", "--ignore-environment", "--login", "--background", "--help", "--version", "--show-limits", "--exit"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "ash", "csh", "tcsh"]);

/** One simple command's words, redirections, assignments and wrappers read through; `sh -c` and `eval` read as scripts. */
function expand(raw: string[], depth: number): string[][] {
	const words: string[] = [];
	let marked = false;
	for (let k = 0; k < raw.length; k++) {
		const w = raw[k]!;
		if (/^\d*(?:>>?|<<?<?|&>>?|>&|<&)$/.test(w)) { marked = true; k++; continue; }
		if (/^\d*(?:>>?|<<?|&>>?|>&|<&)\S/.test(w)) { marked = true; continue; }
		words.push(w);
	}
	const done = (cmd: string[][]): string[][] => {
		if (marked) for (const each of cmd) MUTATES.add(each);
		return cmd;
	};
	const rest: string[][] = [];
	let at = 0;
	let replace: string | null = null;
	let appended = false;
	for (;;) {
		const w = words[at];
		if (w === undefined) return done(rest);
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { marked = true; at++; continue; }
		const wrapper = Object.hasOwn(WRAPPERS, w.replace(/^.*\//, "")) ? WRAPPERS[w.replace(/^.*\//, "")] : undefined;
		if (!wrapper) break;
		const name = w.replace(/^.*\//, "");
		at++;
		let unsure = false;
		for (; words[at]?.startsWith("-") && words[at] !== "-"; at++) {
			const o = words[at]!;
			if (o === "--") { at++; break; }
			if (name === "env" && (o === "-S" || o === "--split-string" || o.startsWith("-S") && o.length > 2 || o.startsWith("--split-string="))) {
				const value = o.length > 2 && !o.startsWith("--") ? o.slice(2) : o.includes("=") ? o.slice(o.indexOf("=") + 1) : words[++at] ?? "";
				return done([...(depth < 4 ? simpleCommands(`${value} ${words.slice(at + 1).join(" ")}`, depth + 1) : [])]);
			}
			if (wrapper.valued.includes(o)) {
				if (name === "xargs" && o === "-I") replace = words[at + 1] ?? null;
				at++;
				continue;
			}
			if (o.startsWith("--")) {
				if (o.includes("=") || LONG_FLAGS.has(o)) continue;
				unsure = true;
				continue;
			}
			// A short option with its value attached (`-P4`, `-n5`) or a cluster of flags (`-0t`).
			if (name === "xargs" && o.startsWith("-I")) replace = o.slice(2);
		}
		for (let n = 0; n < (wrapper.positional ?? 0); n++) at++;
		if (name === "xargs") appended = true;
		if (unsure) return done([[WRAPPED, ...words.slice(at)]]);
	}
	let cmd = words.slice(at);
	if (appended) cmd = [...cmd.map((w) => (replace && w.includes(replace) ? UNRESOLVED + w : w)), UNRESOLVED];
	const name = (cmd[0] ?? "").replace(/^.*\//, "");
	if (SHELLS.has(name) || name === "source" || name === ".") {
		const c = cmd.findIndex((w, k) => k > 0 && /^-[a-z]*c[a-z]*$/.test(w));
		if (SHELLS.has(name) && c > 0 && cmd[c + 1] !== undefined) return done(depth < 4 ? simpleCommands(cmd[c + 1]!, depth + 1) : [[WRAPPED, ...cmd]]);
		return done([[SHELL_SCRIPT, ...cmd]]);
	}
	if (name === "eval") return done(depth < 4 ? simpleCommands(cmd.slice(1).join(" "), depth + 1) : [[WRAPPED, ...cmd]]);
	return done(cmd.length ? [cmd] : []);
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
			if (/[*?[]/.test(spec)) return "a push with a glob refspec (it can match the trunk)";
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
		if (mapped.some((m) => /[*?[]/.test(m))) return `a push through a glob refspec in remote.${remote}.push`;
		const hit = mapped.map((m) => m.replace(/^\+/, "").split(":")).find(([m]) => m === `refs/heads/${branch}` || m === branch || m === "HEAD");
		if (!hit || hit.length !== 2) return `a push whose target the hook can't resolve (remote.${remote}.push)`;
		return isTrunk(hit[1]!) ? `pushes to the trunk (${hit[1]!.replace(/^refs\/heads\//, "")})` : null;
	}
	const mode = cfg(dir, "push.default") ?? "simple";
	if (mode === "matching") return "a matching push (every branch with a remote counterpart, the trunk included)";
	const merge = mode === "upstream" ? cfg(dir, `branch.${branch}.merge`) : null;
	const target = merge ?? branch;
	return isTrunk(target) ? `pushes to the trunk (${target.replace(/^refs\/heads\//, "")})` : null;
}

/** Azure CLI groups that change nothing in Azure (the CLI's own config, login, the local account cache, tooling). */
const AZ_LOCAL = new Set(["account", "config", "login", "logout", "extension", "bicep", "cloud", "version", "find", "interactive", "configure", "feedback", "survey", "cache", "completion"]);
/** The verbs that only read: anything else (create, update, delete, up, build, invoke, open-port, upload, ...) is a floor. */
const AZ_READS = /^(show|list|get|exists|query|wait)(-[a-z0-9-]+)?$/;
/** Azure CLI global options that take a value, and ones that don't: the only ones allowed before the command. */
const AZ_GLOBAL_VALUED = new Set(["-o", "--output", "--query", "--subscription", "--query-examples"]);
const AZ_GLOBAL_FLAGS = new Set(["--only-show-errors", "--debug", "--verbose", "--help", "-h", "--version"]);

/** Why an `az` command is a floor: any verb that isn't a read, `az rest` with a method but GET, a global option it doesn't know. */
function azFloor(args: string[]): string | null {
	const path: string[] = [];
	for (let k = 0; k < args.length; k++) {
		const w = args[k]!;
		if (w.startsWith("-")) {
			if (path.length) break;
			const bare = w.includes("=") ? w.slice(0, w.indexOf("=")) : w;
			if (AZ_GLOBAL_VALUED.has(bare)) { if (!w.includes("=")) k++; continue; }
			if (AZ_GLOBAL_FLAGS.has(bare)) continue;
			return `az with an option the hook doesn't know before its command (${w})`;
		}
		path.push(w);
	}
	if (!path.length) return null;
	if (path.some((w) => w.includes(UNRESOLVED))) return "az with a command the hook can't resolve (a variable or substitution)";
	if (AZ_LOCAL.has(path[0]!)) return null;
	if (path[0] === "rest") {
		const at = args.findIndex((w) => w === "--method" || w === "-m" || w.startsWith("--method=") || (w.startsWith("-m") && w.length > 2 && !w.startsWith("--")));
		const given = at < 0 ? "get" : args[at]!.includes("=") ? args[at]!.slice(args[at]!.indexOf("=") + 1) : args[at]!.length > 2 && !args[at]!.startsWith("--") ? args[at]!.slice(2) : args[at + 1] ?? "";
		const method = given.toLowerCase();
		return method === "get" || method === "head" ? null : `an Azure REST ${method.toUpperCase() || "call with no method"} (az rest)`;
	}
	return AZ_READS.test(path[path.length - 1]!) ? null : `changes Azure resources or permissions, or isn't a read the hook knows (az ${path.join(" ")})`;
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

const WRAPPED_RISKY = new Set(["git", "az", "rm", "eval", "source", ...SHELLS]);

/** A git command's floor: the subcommand through git's aliases (`git -c alias.p=push p ...`, `[alias]` in the config). */
function gitFloor(words: string[], dir: string): string | null {
	let at = 1;
	let here = dir;
	const aliases = new Map<string, string>();
	for (const line of (gitOut(here, ["config", "--get-regexp", "^alias\\."]) ?? "").split("\n")) {
		const m = /^alias\.(\S+)\s+(.*)$/.exec(line);
		if (m) aliases.set(m[1]!.toLowerCase(), m[2]!);
	}
	for (; at < words.length && words[at]!.startsWith("-"); at++) {
		const w = words[at]!;
		if (w === "-C") here = resolve(here, words[++at] ?? ".");
		else if (w === "-c") {
			const m = /^alias\.([^=]+)=(.*)$/i.exec(words[++at] ?? "");
			if (m) aliases.set(m[1]!.toLowerCase(), m[2]!);
		} else if (w === "--git-dir" || w === "--work-tree" || w === "--namespace") at++;
	}
	let sub = words[at];
	let args = words.slice(at + 1);
	if (here.includes(UNRESOLVED)) here = dir;
	for (let hops = 0; sub && aliases.has(sub.toLowerCase()) && hops < 5; hops++) {
		const value = aliases.get(sub.toLowerCase())!.trim();
		if (value.startsWith("!")) return "a git alias that runs a shell command";
		const parts = value.split(/\s+/).filter(Boolean);
		if (parts.some((w) => w.includes(UNRESOLVED))) return "a git alias the hook can't resolve";
		sub = parts[0];
		args = [...parts.slice(1), ...args];
	}
	if (sub === "push") return pushFloor(args, isAbsolute(here) ? here : resolve(here));
	if (sub === "branch" && args.some((w) => w === "--delete" || cluster(w, "dD"))) return "deletes a branch";
	if (sub === "tag" && args.some((w) => w === "--delete" || cluster(w, "d"))) return "deletes a tag";
	if (sub === "update-ref" && args.some((w) => w === "-d" || w === "--stdin")) return "deletes or rewrites a ref (update-ref)";
	return null;
}

/**
 * The hard floor a tool call hits, in words, or null: a push to the trunk (main, master, trunk, the remote's default
 * branch; `--all`, `--mirror`, a matching push, a glob refspec or a target the hook can't resolve), a force push without a
 * lease (`--force`, `-f`, `+refspec`; `--force-with-lease` alone is fine), deleting a branch or tag (`git branch -d/-D`,
 * `git tag -d`, `push --delete`, `:ref`, `--prune`, `update-ref -d`), any git alias that could be one of those, an Azure
 * command that isn't a read (fail closed: an allow-list of read verbs), `rm -rf` of anything outside the temp dirs, and
 * what can't be read: a command name with a variable in it, a shell run on a script or on stdin (`... | sh`, `sh x.sh`), a
 * wrapper with options the reader doesn't know around git, az, rm or a shell. Only Bash commands.
 */
export function hardFloor(tool: string, input: Record<string, unknown>, cwd: string, env: NodeJS.ProcessEnv = process.env): string | null {
	if (tool !== "Bash" || typeof input.command !== "string") return null;
	let dir = cwd;
	for (const words of simpleCommands(input.command)) {
		const first = words[0]!;
		if (first === SHELL_SCRIPT) return "a shell run on a script or on stdin (the hook can't read what it runs)";
		if (first === WRAPPED) {
			if (words.slice(1).some((w) => WRAPPED_RISKY.has(w.replace(/^.*\//, "")) || w.includes(UNRESOLVED))) return "a wrapped command the hook can't read through";
			continue;
		}
		if (first.includes(UNRESOLVED)) return "a command whose name the hook can't resolve (a variable or substitution)";
		const name = first.replace(/^.*\//, "");
		if (name === "cd" && words[1] && !words[1].includes(UNRESOLVED)) {
			dir = resolve(dir, words[1] === "~" ? env.HOME || homedir() : words[1]);
			continue;
		}
		const why = name === "git" ? gitFloor(words, dir) : name === "az" ? azFloor(words.slice(1)) : name === "rm" ? rmFloor(words.slice(1), dir, env) : null;
		if (why) return why;
	}
	return null;
}

// ---- the risk grade: katy's own rules, and an independent grader on top

const READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "WebSearch", "TodoWrite", "TaskList", "TaskGet", "ToolSearch"]);
const LOW_COMMANDS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "rg", "egrep", "fgrep", "echo", "printf", "pwd", "which", "type", "file", "stat", "du", "df", "diff", "cut", "tr", "jq", "true", "false", "whoami", "id", "uname", "basename", "dirname", "realpath", "readlink", "test", "[", "less", "more", "tree", "column", "nl", "seq", "sleep", "cmp", "comm", "md5sum", "sha256sum"]);
const GIT_READS = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "ls-tree", "blame", "describe", "shortlog", "cat-file", "merge-base", "grep", "rev-list", "name-rev", "for-each-ref", "show-ref", "symbolic-ref", "check-ignore", "count-objects", "var", "help", "version", "whatchanged", "fetch"]);
const HIGH_COMMANDS = new Set(["sudo", "doas", "dd", "mkfs", "shutdown", "reboot", "kill", "pkill", "killall", "chown", "chmod", "curl", "wget", "ssh", "scp", "rsync", "kubectl", "helm", "terraform", "docker", "podman"]);

/** `git <sub> <args>` is a read only for a short list of forms; everything else writes (a stash, a reflog expiry, a new branch). */
function gitGrade(args: string[]): Grade {
	const sub = args.find((w) => !w.startsWith("-"));
	if (!sub || GIT_READS.has(sub)) return "low";
	const after = args.slice(args.indexOf(sub) + 1);
	const flags = after.filter((w) => w.startsWith("-"));
	const positional = after.filter((w) => !w.startsWith("-"));
	if (sub === "branch" || sub === "tag") return !positional.length && flags.every((w) => /^(--list|-l|-v|-vv|-a|-r|--all|--remotes|--contains|--merged|--no-merged|--show-current)$/.test(w)) ? "low" : "mid";
	if (sub === "remote") return (!positional.length && flags.every((w) => w === "-v")) || positional[0] === "show" || positional[0] === "get-url" ? "low" : "mid";
	if (sub === "config") return flags.some((w) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(w)) ? "low" : "mid";
	if (sub === "worktree") return positional[0] === "list" ? "low" : "mid";
	if (sub === "stash") return positional[0] === "list" || positional[0] === "show" ? "low" : "mid";
	if (sub === "reflog") return positional[0] === undefined || positional[0] === "show" ? "low" : "mid";
	if (sub === "push" || sub === "reset" || sub === "clean" || sub === "rebase" || sub === "filter-branch" || sub === "filter-repo") return "high";
	return "mid";
}

function commandGrade(words: string[]): Grade {
	if (words[0]!.startsWith("\u0001") || words[0]!.includes(UNRESOLVED)) return "high";
	const name = words[0]!.replace(/^.*\//, "");
	const args = words.slice(1);
	const base = ((): Grade => {
		if (LOW_COMMANDS.has(name)) return "low";
		if (name === "sort") return args.some((w) => w === "-o" || w.startsWith("--output") || /^-[a-zA-Z]*o/.test(w)) ? "mid" : "low";
		if (name === "uniq") return args.filter((w) => !w.startsWith("-")).length > 1 ? "mid" : "low";
		if (name === "find") return args.some((w) => w === "-delete" || w.startsWith("-exec") || w.startsWith("-ok") || w.startsWith("-fprint") || w === "-fls") ? "mid" : "low";
		if (name === "sed") {
			const script = args.filter((w) => !w.startsWith("-"))[0] ?? "";
			const plain = !args.some((w) => /^-[a-zA-Z]*[ifz]/.test(w) || w.startsWith("--in-place") || w.startsWith("--file") || w === "--follow-symlinks") && (/^[\d,$]*p$/.test(script) || /^s(.).*?\1.*?\1[gIip0-9]*$/s.test(script));
			return plain ? "low" : "mid";
		}
		if (name === "git") return gitGrade(args);
		if (name === "gh") {
			const [group, verb] = args.filter((w) => !w.startsWith("-"));
			if (verb === "view" || verb === "list" || verb === "status" || verb === "checks" || verb === "diff") return "low";
			if (group === "api") return args.some((w) => /^(-X|--method|-f|-F|--field|--raw-field|--input)/.test(w)) ? "high" : "low";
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
	})();
	// A redirection or a leading assignment writes something past the command's own name: mid at least.
	return mutates(words) && base === "low" ? "mid" : base;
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

/**
 * An independent grader's grade: `command` run with the call's JSON on stdin; its whole output must be one of low, mid,
 * medium or high (so "low confidence, high risk" is no grade at all); null on any failure or any other output.
 */
export function runGrader(command: string, call: Record<string, unknown>, cwd: string): Grade | null {
	try {
		const r = spawnSync(command, { shell: true, input: JSON.stringify(call), encoding: "utf8", cwd, timeout: 30_000, windowsHide: true });
		const word = /^\s*(low|mid|medium|high)\s*[.!]?\s*$/i.exec(r.stdout ?? "")?.[1]?.toLowerCase();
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
/** Most cards waiting at once: past it a request is refused, so a loop can't flood the pilot's page. */
export const MAX_PENDING = 20;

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

export type CardFields = Omit<ApprovalCard, "id" | "at" | "expiresAt" | "autoAt" | "state" | "decidedAt" | "by" | "decision" | "digest" | "appKey" | "via"> & { via?: ApprovalCard["via"]; appKey?: string | null };

/**
 * Records a pending card that waits `waitMs` (and allows itself at `autoLowMs` when given and sooner); answers it. Refused
 * `too-many` (429) with `MAX_PENDING` cards waiting.
 */
export function requestApproval(katyDir: string, fields: CardFields, opts: { waitMs: number; autoLowMs?: number | null; now?: number }): ApprovalCard {
	const now = opts.now ?? Date.now();
	if (pendingApprovals(katyDir, now).length >= MAX_PENDING) throw new KatyError(`${MAX_PENDING} approval cards are waiting already: answer or let some expire first.`, 429, "too-many");
	const waitMs = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, opts.waitMs));
	const auto = opts.autoLowMs && opts.autoLowMs < waitMs && fields.grade === "low" && !fields.floor ? new Date(now + opts.autoLowMs).toISOString() : null;
	const autoNote = auto ? `Low risk: it allows itself after ${Math.round(opts.autoLowMs! / 1000) >= 120 ? `${Math.round(opts.autoLowMs! / 60_000)} min` : `${Math.round(opts.autoLowMs! / 1000)} s`} unless you answer.` : "";
	const hint = [fields.hint, autoNote].filter(Boolean).join(" ");
	const card: ApprovalCard = { id: randomUUID(), at: new Date(now).toISOString(), expiresAt: new Date(now + waitMs).toISOString(), autoAt: auto, ...fields, via: fields.via ?? "hook", appKey: fields.appKey ?? null, digest: callDigest(fields.tool, fields.cwd, fields.command, fields.floor), hint, state: "pending", decidedAt: null, by: null, decision: null };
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
 * Decides a pending card: `allow` or `deny`, by `by` (the pilot's user), signed with `signer`, the private key of the app's
 * rpc, so the waiting hook can tell the app's decision from a card file edited by anyone else. The same outcome again
 * answers the card as it is; another is refused `already`; a card past its expiry `expired`; none `missing`.
 */
export function decideApproval(katyDir: string, id: string, outcome: string, by: string | null, signer: Pick<Signer, "sign">, now = Date.now()): ApprovalCard {
	if (!ID.test(id)) throw new KatyError(`An approval is named by its id, not ${JSON.stringify(id)}.`, 400, "invalid");
	if (outcome !== "allow" && outcome !== "deny") throw new KatyError(`An approval is decided allow or deny, not ${JSON.stringify(outcome)}.`, 400, "invalid");
	return withCard(katyDir, id, () => {
		const card = readCard(katyDir, id);
		if (!card) throw new KatyError(`There is no approval card ${id}.`, 404, "missing");
		if (card.state === outcome && card.decision) return card;
		if (card.state !== "pending") throw new KatyError(card.state === "expired" ? `Approval ${id} expired at ${card.decidedAt}: the harness asked in the terminal.` : `Approval ${id} was already decided ${card.state}.`, 409, card.state === "expired" ? "expired" : "already");
		if (Date.parse(card.expiresAt) <= now) throw new KatyError(`Approval ${id} expired at ${card.expiresAt}: the harness asks in the terminal.`, 409, "expired");
		const at = new Date(now).toISOString();
		const sig = signer.sign(decisionMessage(card.id, outcome, card.expiresAt, card.digest));
		const decided: ApprovalCard = { ...card, state: outcome, decidedAt: at, by, decision: { outcome, by, at, sig } };
		writeCard(katyDir, decided);
		return decided;
	});
}

/** Expires a card still pending (the hook gave up, or the harness answered first), answering it as it ends up. */
export function expireApproval(katyDir: string, id: string, now = Date.now(), by = "timeout"): ApprovalCard | null {
	return withCard(katyDir, id, () => {
		const card = readCard(katyDir, id);
		if (!card || card.state !== "pending") return card;
		const expired: ApprovalCard = { ...card, state: "expired", decidedAt: new Date(now).toISOString(), by };
		writeCard(katyDir, expired);
		return expired;
	});
}

/**
 * A card's decision when it is the app's: allow or deny with a signature of `pub` over this card and call (`digest`), else
 * null. A card file that only says `state: "allow"` (edited by anything but the app's rpc) is no decision.
 */
export function decisionOf(card: ApprovalCard, pub: string | null, digest: string): "allow" | "deny" | null {
	const d = card.decision;
	if (!pub || !d || (d.outcome !== "allow" && d.outcome !== "deny") || card.state !== d.outcome || card.digest !== digest) return null;
	return verifySig(pub, decisionMessage(card.id, d.outcome, card.expiresAt, digest), d.sig) ? d.outcome : null;
}

/**
 * Waits for a card to be decided: polls its file every `pollMs`, and takes only a decision signed with the app's key
 * (`expect.pub`, the key the hook saw in the app's slot when it made the card; else the card's own `appKey`) over this
 * call (`expect.digest`; else the card's). At its `autoAt` (a low-risk card the pilot lets allow itself) the hook itself
 * allows it, in this process (`by: auto-low`; the card is closed, nothing in the file says allow); at its expiry (or
 * `timeoutMs`, if sooner) it expires the card. Answers the card as it ended, with the verified `state`; null when its file is gone.
 */
export async function waitApproval(katyDir: string, id: string, opts: { timeoutMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void>; expect?: { pub: string | null; digest: string } } = {}): Promise<ApprovalCard | null> {
	const now = opts.now ?? Date.now;
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
	const first = readCard(katyDir, id);
	if (!first) return null;
	const pub = opts.expect ? opts.expect.pub : first.appKey;
	const digest = opts.expect?.digest ?? first.digest;
	const deadline = Math.min(Date.parse(first.expiresAt), opts.timeoutMs === undefined ? Infinity : now() + opts.timeoutMs);
	for (;;) {
		const card = readCard(katyDir, id);
		if (!card) return null;
		const decided = decisionOf(card, pub, digest);
		if (decided) return { ...card, state: decided };
		if (card.state === "expired") return card;
		const t = now();
		if (card.autoAt && card.state === "pending" && !card.floor && card.grade === "low" && Date.parse(card.autoAt) <= t && t < Date.parse(card.expiresAt)) {
			const closed = withCard(katyDir, id, () => {
				const fresh = readCard(katyDir, id);
				if (!fresh || fresh.state !== "pending") return null;
				const next: ApprovalCard = { ...fresh, state: "expired", decidedAt: new Date(t).toISOString(), by: "auto-low" };
				writeCard(katyDir, next);
				return next;
			});
			if (closed) return { ...closed, state: "allow" };
			continue;
		}
		if (t >= deadline) {
			if (t < Date.parse(card.expiresAt)) return { ...card, state: "pending" };
			const ended = expireApproval(katyDir, id, t);
			// A decision that landed just in time still counts, once verified; anything else the file says is no answer.
			const late = ended ? decisionOf(ended, pub, digest) : null;
			return ended && late ? { ...ended, state: late } : ended ? { ...ended, state: "expired" } : null;
		}
		await sleep(Math.max(1, Math.min(opts.pollMs ?? 250, deadline - t)));
	}
}
