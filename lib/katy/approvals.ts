import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign as edSign, verify as edVerify } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runningApps } from "./apps.ts";
import { KatyError } from "./channel.ts";
import { slotHolder } from "./guard.ts";
import { parseDuration, setting } from "./takeover.ts";

/**
 * Approval cards (goal brij-approve-hook): a prompt Claude Code is already about to raise, routed to the pilot's brij page
 * as a card, so they can answer it there as well as in the terminal (the terminal's dialog shows alongside). Katy keeps
 * each card as a file of its own in `.nosedive/local/katy/approvals/`, and brij reads them over its rpc (the `approvals`
 * event). Only brij's own named rpc decides one (`approval-decide`), signing the decision; the waiting hook checks that
 * signature against the card it made. A prompt raised by an `ask` rule is carded like any other.
 *
 * This is a prompt router, a convenience: it is not a security boundary against anything that runs as the pilot (such a
 * process can write these files, run its own katy:rpc as brij, or drive brij's page, and so answer a prompt, an `ask`
 * rule's included). The hard limits are Claude Code's `deny` rules and the server-side branch protection on the trunk.
 */

export type Grade = "low" | "mid" | "high";
export type Recommendation = "approve" | "deny" | "ask";
export const RECOMMENDATIONS: readonly Recommendation[] = ["approve", "deny", "ask"];
/** The longest reason or rule a recommendation carries: one line on the card. */
export const MAX_REASON = 200;
export type CardState = "pending" | "allow" | "deny" | "expired";
export type DocLink = { id: string; name: string | null; path: string | null };

/** The one app that may show and decide cards: brij, the only app that opts in (`hello` with `approvals: true`). */
export const APPROVER = "brij";

export type ApprovalCard = {
	id: string;
	at: string;
	/** When the hook stops waiting; from then the harness's own prompt, open alongside the card all along, is the only place to answer. */
	expiresAt: string;
	event: string;
	tool: string;
	/** What runs: a Bash command, else the tool's input as JSON; secrets redacted. */
	command: string;
	/** The card's line after who asks: "run `git push origin main`". */
	summary: string;
	label: string;
	hint: string;
	/** An advisory label for the pilot: a grade never allows a card (auto-allow is deferred to a later change). */
	grade: Grade | null;
	/** The pilot's own `ask` rule this call looks like (informational: it shows on the card), else null. */
	askRule: string | null;
	/**
	 * katy-rpc 1.26.48: katy's recommendation for the pilot (`approval-recommend`, from katy's own session, which knows what
	 * it asked each agent to do): approve, deny or ask, with a one-line `reason` and, when katy names it, the `ask` rule
	 * that really applies (`rule`), at `recommendedAt`. Advisory only, like the grade: it never allows or denies a card.
	 * All null until katy recommends; a card from an older katy has none of them.
	 */
	recommendation?: Recommendation | null;
	reason?: string | null;
	rule?: string | null;
	recommendedAt?: string | null;
	/**
	 * katy-rpc 1.26.48: who recommended, as far as katy can tell. `katy` only when katy's own session (no subagent) ran
	 * `approval-recommend` from the CLI and katy's `katy-only` hook saw that call name this card first; `unverified`
	 * otherwise (a subagent, a script, `katy:rpc`'s stdin, a harness without the hook). There is no real authentication
	 * between the pilot's own processes, so this is a label, not a proof: only the pilot's Approve or Deny decides a card.
	 * Null until recommended; absent on a card from an older katy.
	 */
	recommendedBy?: "katy" | "unverified" | null;
	/** The writer behind `recommendedBy`: `cli` or `rpc`, katy's claimed session, and the subagent's id when the hook saw one. */
	recommender?: { via: "cli" | "rpc"; session: string | null; agentId: string | null } | null;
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
	/** Who decided: the pilot's user name, or why it ended (`timeout`, `harness`, `stale`, `page-closed`, `app-gone`). */
	by: string | null;
	/** What made the card: the harness's hook (`hook`: who asks comes from its JSON) or a plain command (`command`: unverified). */
	via: "hook" | "command";
	/** brij's rpc public key (PEM) the card was made for: its decision is signed by the matching private key, held in that rpc only. */
	appKey: string | null;
	/** What the decision binds to: a hash of the tool, cwd and command the card shows. */
	digest: string;
	/** The signed decision: only brij's named rpc (its private key) makes one; the waiting hook verifies it. */
	decision: { outcome: "allow" | "deny"; by: string | null; at: string; sig: string } | null;
};

// ---- the pilot's settings, in their own `.nosedive/local/KATY.md`

export type ApproveConfig = {
	/** How long the hook waits for the pilot's answer on brij; the terminal's dialog shows meanwhile. */
	waitMs: number;
	/** Grade each card with katy's own rules (`Risk grade: on`). */
	grade: boolean;
	/** An independent grader: a command reading the call's JSON on stdin and printing low, mid or high (`Risk grader`). */
	grader: string | null;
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
 *     - **Approve wait**: 5m          how long a card waits (5 s to 500 s; default 5 min)
 *     - **Risk grade**: on            katy grades each card low, mid or high (default off)
 *     - **Risk grader**: <command>    an independent grader too (default none)
 *
 * Grades are advisory labels only: no setting lets a grade allow a card (auto-allow is deferred to a later change).
 */
export function parseApproveConfig(text: string): ApproveConfig {
	const wait = setting(text, /approve wait/);
	const waitMs = wait === undefined ? DEFAULT_WAIT_MS : parseDuration(wait) ?? DEFAULT_WAIT_MS;
	const grade = /^(on|yes|true)\b/i.test(setting(text, /risk grade/) ?? "");
	const grader = setting(text, /risk grader/)?.replace(/^`|`$/g, "").trim() || null;
	return { waitMs: Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, waitMs)), grade: grade || Boolean(grader), grader };
}

/** The wait KATY.md's `Approve wait` line gives, clamped, else null (no line, or one katy can't read as a duration). */
export function katyMdApproveWait(local: string): number | null {
	try {
		const file = join(local, "KATY.md");
		const wait = existsSync(file) ? setting(readFileSync(file, "utf8"), /approve wait/) : undefined;
		const ms = wait === undefined ? null : parseDuration(wait) ?? null;
		return ms === null ? null : clampWait(ms);
	} catch {
		return null;
	}
}

/** A wait within MIN_WAIT_MS and MAX_WAIT_MS. */
export const clampWait = (ms: number) => Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, ms));

export function approveConfig(local: string): ApproveConfig {
	try {
		const file = join(local, "KATY.md");
		return parseApproveConfig(existsSync(file) ? readFileSync(file, "utf8") : "");
	} catch {
		return parseApproveConfig("");
	}
}

// ---- who can answer: brij's own named rpc, proven by a signature

/** The private half of an app rpc's decision key: kept in that process's memory only; the public half is in its slot. */
export type Signer = { publicKey: string; sign: (message: string) => string };

/** A fresh Ed25519 key for one named rpc: it signs the decisions its app makes, and only the public key is ever written down. */
export function newSigner(): Signer {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return { publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(), sign: (message) => edSign(null, Buffer.from(message), privateKey).toString("base64") };
}

/** What a decision signs: the card, the outcome, the expiry and what the call was. */
export const decisionMessage = (id: string, outcome: string, expiresAt: string, digest: string) => `katy-approval\n${id}\n${outcome}\n${expiresAt}\n${digest}`;

/** The hash a decision binds to: the call's tool, directory and command, as the card shows them. */
export const callDigest = (tool: string, cwd: string, command: string) => createHash("sha256").update([tool, cwd, command].join("\u0000")).digest("hex");

/** A public key's short id: what `approval-request` answers and `approval-wait` checks a card's key against. */
export const keyId = (pub: string) => createHash("sha256").update(pub).digest("hex");

/** Whether `sig` is `pub`'s signature of `message`. */
export function verifySig(pub: string, message: string, sig: string): boolean {
	try {
		return edVerify(null, Buffer.from(message), createPublicKey(pub), Buffer.from(sig, "base64"));
	} catch {
		return false;
	}
}

/**
 * brij, when it may decide approval cards now, with its rpc's public key, else null. Only the app named `brij` (`APPROVER`)
 * ever qualifies, whatever other apps run: it must be running (its `serve.json`, pid alive), its named katy:rpc must hold
 * its slot, that rpc's app pid (`KATY_APP_PID`) must be the pid `serve.json` names, and brij must have said (`hello` with
 * `approvals: true`) that a page is open to show cards. These are a process's claims, not its identity: katy doesn't check
 * that the pid in `serve.json` is the one listening on its port, and anything with the pilot's file access can write
 * these files (README, "Approvals").
 */
export function qualifiedApp(local: string, katyDir: string): { app: string; pub: string } | null {
	const running = runningApps(local).find((app) => app.name === APPROVER);
	if (!running) return null;
	try {
		const held = JSON.parse(readFileSync(join(katyDir, "rpc", `${APPROVER}.json`), "utf8")) as { pid?: unknown; appPid?: unknown; approvals?: unknown; approvalsKey?: unknown };
		if (held.approvals !== true || typeof held.approvalsKey !== "string" || slotHolder(held, -1) === null) return null;
		if (typeof held.appPid !== "number" || held.appPid !== running.pid) return null;
		return { app: APPROVER, pub: held.approvalsKey };
	} catch {
		return null;
	}
}

// ---- the pilot's own ask rules: shown on a card

type Settings = { permissions?: { ask?: unknown } };

/** The `ask` rules in the pilot's Claude Code settings: the project's (`.claude/settings.json`, `settings.local.json`) and the user's. */
export function askRules(projectDir: string, env: NodeJS.ProcessEnv = process.env): string[] {
	const user = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");
	const rules: string[] = [];
	for (const file of [join(projectDir, ".claude", "settings.json"), join(projectDir, ".claude", "settings.local.json"), join(user, "settings.json")]) {
		try {
			const ask = (JSON.parse(readFileSync(file, "utf8")) as Settings).permissions?.ask;
			if (Array.isArray(ask)) for (const rule of ask) if (typeof rule === "string" && rule.trim()) rules.push(rule.trim());
		} catch { /* no such file, or not JSON */ }
	}
	return [...new Set(rules)];
}

/**
 * What Claude Code strips before it matches a Bash rule, as its permissions docs list them: `timeout`, `time`, `nice`,
 * `nohup`, `stdbuf`, the builtins `command` (not `command -v`) and `builtin`, zsh's `noglob` (not `nocorrect`), and
 * `xargs`; plus the shell's keywords that start a command.
 */
const BASH_WRAPPERS = new Set(["timeout", "time", "nice", "nohup", "stdbuf", "command", "builtin", "noglob", "xargs"]);
const BASH_KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "(", "exec"]);
/** A wrapper's flags that take the next word as their value (`timeout -s KILL 30`, `stdbuf -o L`). */
const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
	timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
	nice: new Set(["-n", "--adjustment"]),
	stdbuf: new Set(["-i", "-o", "-e"]),
};
/** One shell word: unquoted runs and quoted strings, side by side (an unclosed quote runs to the end). */
const BASH_WORD = /(?:[^\s"']|"[^"]*"?|'[^']*'?)+/g;
/** A redirection's operator at the start of a word (`>`, `2>>`, `&>`, `<<<`, `>&`, `<>`, `>|`): its target follows, joined or as the next word. */
const BASH_REDIRECT = /^(?:\d+|&)?(?:<<<|<<-?|<>|<&|>>|>&|>\||[<>])/;

/** A piece's command, past its leading keywords, wrappers, redirections and assignments; and the assignments it passed, in order. */
function commandStart(words: string[]): { start: number; assigns: string[] } {
	const assigns: string[] = [];
	let i = 0;
	while (i < words.length) {
		const word = words[i]!;
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) { assigns.push(word); i += 1; continue; }
		// A leading redirection (`> /tmp/o git push`, `2>/dev/null git push`) and its target: bash runs the command after it.
		const redirect = BASH_REDIRECT.exec(word);
		if (redirect) { i += redirect[0].length === word.length ? 2 : 1; continue; }
		if (BASH_KEYWORDS.has(word)) { i += 1; continue; }
		if (!BASH_WRAPPERS.has(word) || (word === "command" && words[i + 1] === "-v")) break;
		const valued = WRAPPER_VALUE_FLAGS[word];
		i += 1;
		// A wrapper's own flags and values (`-n 5`, `-oL`, `-s KILL`, a duration) before the command it runs.
		while (i < words.length && /^(-.*|\d[\d.]*[smhd]?)$/.test(words[i]!)) i += valued?.has(words[i]!) ? 2 : 1;
	}
	return { start: Math.min(i, words.length), assigns };
}

/**
 * The subcommands Claude Code matches a Bash rule against, read loosely: backslash-newlines removed (as bash removes
 * them, so `--forc\<newline>e` is `--force`; whitespace around one still separates words), split on its separators
 * (`&&`, `||`, `;`, `|`, `|&`, `&` but not a redirection's `&>`, `>&`, `<&` or `>|`, newlines) and on substitutions and
 * subshells (`$(`, `` ` ``, `(`, `)`), even inside quotes (more pieces only err towards a match), into quoted words,
 * spaces collapsed, each with its leading assignments (`A=b`), keywords (`do`, `then`), redirections (`> out`) and
 * wrappers (`timeout 30`, `nice -n 5`) dropped, and again with its assignments kept (so `*NODE_OPTIONS=*` can match);
 * each both as written and with quotes and backslashes removed.
 */
function bashSubcommands(command: string): string[] {
	const out = new Set<string>();
	// An escaped backslash (`\\`) stays as written, so the newline after it still separates.
	const joined = command.replace(/\\(?:\\|\r?\n)/g, (escape) => escape === "\\\\" ? escape : "");
	for (const piece of joined.split(/&&|\|\||\|&|(?<![<>])&(?!>)|(?<!>)\||[;\n\r`()]|\$\(/)) {
		const written = piece.match(BASH_WORD);
		if (!written) continue;
		for (const words of [written, written.map((w) => w.replace(/["'\\]/g, ""))]) {
			const { start, assigns } = commandStart(words);
			if (start < words.length) out.add(words.slice(start).join(" "));
			if (assigns.length > 0) out.add([...assigns, ...words.slice(start)].join(" "));
		}
	}
	return [...out];
}

/** Whether `text` matches a glob whose only wildcard is `*` (any text), in linear time: no regex, so no backtracking. */
function globMatch(parts: string[], text: string): boolean {
	if (parts.length === 1) return text === parts[0];
	const first = parts[0]!;
	const last = parts[parts.length - 1]!;
	if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false;
	const end = text.length - last.length;
	let at = first.length;
	// The middle parts in order, each at its leftmost place: taking the leftmost never loses a match.
	for (const part of parts.slice(1, -1)) {
		const found = text.indexOf(part, at);
		if (found < 0 || found + part.length > end) return false;
		at = found + part.length;
	}
	return true;
}

/**
 * Claude Code's Bash rule pattern as a matcher over one whole subcommand: `*` any text (spaces too), everything else as
 * written; a trailing `:*` reads as ` *`, and a trailing ` *` that is the pattern's only `*` also matches the bare command.
 * This approximates Claude Code's own matcher, to label a card; it never decides what prompts.
 */
function bashPattern(spec: string): (sub: string) => boolean {
	let matcher = BASH_PATTERNS.get(spec);
	if (!matcher) {
		if (BASH_PATTERNS.size >= 1000) BASH_PATTERNS.clear();
		matcher = compileBashPattern(spec);
		BASH_PATTERNS.set(spec, matcher);
	}
	return matcher;
}

/** Each rule's compiled pattern, by its specifier: the same few rules are read on every call. */
const BASH_PATTERNS = new Map<string, (sub: string) => boolean>();

function compileBashPattern(spec: string): (sub: string) => boolean {
	const pattern = spec.replace(/\s+/g, " ").trim().replace(/:\*$/, " *");
	if (pattern.endsWith(" *") && pattern.indexOf("*") === pattern.length - 1) {
		const bare = pattern.slice(0, -2);
		return (sub) => sub === bare || sub.startsWith(`${bare} `);
	}
	const parts = pattern.split("*");
	return (sub) => globMatch(parts, sub);
}

/**
 * The first `ask` rule a call looks like, else null. A rule for the call's tool with no specifier, or any specifier on a
 * tool other than Bash, matches (loose, so it errs towards "matches"). A Bash rule matches as Claude Code's does: its
 * pattern against each whole subcommand (`bashSubcommands`), from the first word, `*` any text; so `Bash(kill * -*)`
 * matches `kill 1 -9` and `cd x && kill 1 -9`, never `git show x:skills/kill-it`. An MCP rule naming a server
 * (`mcp__srv`) matches its tools. Claude Code's own matching decides what prompts; this only labels a card.
 */
export function askRuleFor(tool: string, input: Record<string, unknown>, rules: string[]): string | null {
	let subs: string[] | null = null;
	for (const rule of rules) {
		// No lazy name and `\s*` side by side: that pair is quadratic on a long run of spaces.
		const m = /^([^()]+)(?:\((.*)\))?$/s.exec(rule);
		if (!m) continue;
		const name = m[1]!.trim();
		const spec = m[2];
		if (name !== tool && !(name.startsWith("mcp__") && !name.slice(5).includes("__") && tool.startsWith(`${name}__`))) continue;
		if (spec === undefined || spec.trim() === "" || spec.trim() === "*" || tool !== "Bash") return rule;
		subs ??= bashSubcommands(typeof input.command === "string" ? input.command : "");
		if (subs.some(bashPattern(spec))) return rule;
	}
	return null;
}

// ---- the risk grade: katy's own rules, and an independent grader on top

const READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "WebSearch", "TodoWrite", "TaskList", "TaskGet", "ToolSearch"]);
const LOW_COMMANDS = new Set(["ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "echo", "printf", "pwd", "which", "type", "stat", "du", "df", "diff", "cut", "tr", "jq", "true", "false", "whoami", "id", "uname", "basename", "dirname", "realpath", "readlink", "test", "more", "column", "nl", "seq", "sleep", "cmp", "comm", "md5sum", "sha256sum"]);
const HIGH_COMMANDS = new Set(["sudo", "doas", "dd", "mkfs", "shutdown", "reboot", "kill", "pkill", "killall", "chown", "chmod", "curl", "wget", "ssh", "scp", "rsync", "kubectl", "helm", "terraform", "docker", "podman", "az"]);
/** Anything the shell reads past one plain command: separators, pipes, redirections, substitutions, quotes, escapes, globs, variables, comments. */
const SHELL_SYNTAX = /[;&|<>`$(){}\\'"*?[\]~!#\n\r]/;

/** `--name` or `--name=value` for one of `names`. */
const longFlags = (names: string) => new RegExp(`^--(${names})(=.*)?$`);
/**
 * The flags each git read is low with: an allow-list, so a flag katy doesn't know (one that writes a file, runs a pager,
 * a diff or textconv driver, or another upload-pack) leaves the call mid. A flag's value in the next word reads as a
 * positional, which these reads take freely (revisions, paths, patterns), except `fetch`.
 */
const GIT_LOG_FLAGS = [
	/^-([pusznMCBDRabwWlctm]|\d+|n\d*|U\d+|[SGL].+)$/,
	longFlags("oneline|graph|decorate|no-decorate|all|branches|tags|remotes|stat|shortstat|numstat|name-only|name-status|summary|compact-summary|dirstat|patch|no-patch|raw|format|pretty|abbrev-commit|no-abbrev-commit|abbrev|date|relative-date|since|after|until|before|author|committer|grep|invert-grep|all-match|regexp-ignore-case|extended-regexp|fixed-strings|perl-regexp|max-count|skip|merges|no-merges|first-parent|reverse|follow|source|left-right|cherry-pick|cherry-mark|cherry|boundary|ancestry-path|topo-order|date-order|author-date-order|full-history|simplify-merges|color|no-color|color-words|color-moved|word-diff|word-diff-regex|ignore-all-space|ignore-space-change|ignore-blank-lines|ignore-space-at-eol|unified|function-context|diff-filter|find-renames|find-copies|no-renames|relative|no-relative|cached|staged|merge-base|exit-code|quiet|check|no-ext-diff|no-textconv|full-index|binary|minimal|patience|histogram|diff-algorithm|no-prefix|notes|no-notes|use-mailmap|parents|children|walk-reflogs|cc|numbered|email|group|no-index"),
];
const GIT_GREP_FLAGS = [
	/^-([iIvwnlLcEFGPhHoqazpW]+|[ABCm]\d+|\d+|e|f)$/,
	longFlags("cached|untracked|no-index|exclude-standard|no-exclude-standard|recurse-submodules|text|ignore-case|word-regexp|invert-match|line-number|column|files-with-matches|name-only|files-without-match|count|null|heading|break|show-function|function-context|context|after-context|before-context|extended-regexp|basic-regexp|fixed-strings|perl-regexp|max-depth|threads|all-match|and|or|not|quiet|color|no-color|full-name|only-matching|max-count"),
];
const GIT_FETCH_FLAGS = [/^-[ptPnvq]+$/, longFlags("all|prune|prune-tags|tags|no-tags|dry-run|verbose|quiet|depth|deepen|unshallow|shallow-since|shallow-exclude|multiple|jobs|progress|no-progress|no-recurse-submodules")];
const GIT_OTHER_FLAGS = [
	/^-[a-zA-Z]+$/,
	longFlags("short|long|porcelain|branch|show-stash|ahead-behind|no-ahead-behind|untracked-files|ignored|ignore-submodules|verbose|abbrev-ref|show-toplevel|show-prefix|show-cdup|git-dir|git-common-dir|absolute-git-dir|is-inside-work-tree|is-inside-git-dir|is-bare-repository|verify|quiet|symbolic|symbolic-full-name|abbrev|tags|all|always|dirty|exact-match|contains|match|exclude|first-parent|others|cached|modified|deleted|killed|unmerged|exclude-standard|stage|full-name|full-tree|name-only|recursive|is-ancestor|independent|octopus|fork-point|format|sort|count|points-at|merged|no-merged|heads|max-count|since|until|reverse|objects|left-right|date|root|show-email|line-porcelain|incremental|batch|batch-check|human-readable|null"),
];
/** The git reads, each with its allowed flags (null: none at all). */
const GIT_READS = new Map<string, RegExp[] | null>([
	...["log", "diff", "show", "shortlog", "whatchanged"].map((sub) => [sub, GIT_LOG_FLAGS] as const),
	["grep", GIT_GREP_FLAGS],
	["fetch", GIT_FETCH_FLAGS],
	...["status", "rev-parse", "ls-files", "ls-tree", "blame", "describe", "cat-file", "merge-base", "rev-list", "name-rev", "for-each-ref", "show-ref", "symbolic-ref", "check-ignore", "count-objects", "var"].map((sub) => [sub, GIT_OTHER_FLAGS] as const),
	["help", null],
	["version", null],
]);
/** `tree`'s flags that only print (not `-o` to a file, nor `-R`/`-H`, which write HTML into each directory). */
const TREE_FLAGS = [/^-[adlfxiqNQpugshDFvtcUrnCJXPIL]+$/, longFlags("gitignore|noreport|dirsfirst|filesfirst|si|du|inodes|device|charset|prune|matchdirs|ignore-case|sort|filelimit|version|help")];
const allowed = (flags: string[], allow: RegExp[] | null) => flags.every((w) => w === "--" || (allow ?? []).some((re) => re.test(w)));

/** `git <sub> <args>` is a read only for a short list of forms; everything else writes (a stash, a reflog expiry, a new branch). */
function gitGrade(args: string[]): Grade {
	const sub = args[0];
	if (!sub || sub.startsWith("-")) return "mid";
	const after = args.slice(1);
	if (GIT_READS.has(sub)) {
		if (!allowed(after.filter((w) => w.startsWith("-")), GIT_READS.get(sub)!)) return "mid";
		// fetch: a remote's name or a path, never a URL, a transport (`ext::`) or a refspec that writes a branch.
		if (sub === "fetch" && !after.every((w) => w.startsWith("-") || /^[A-Za-z0-9._/-]+$/.test(w))) return "mid";
		return "low";
	}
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

/**
 * Katy's own grade for a call: read-only tools low; a Bash command low only when it is one plain command (no shell syntax
 * at all: no `;`, `|`, `&`, redirection, substitution, quote, escape, glob or variable) whose name and arguments katy knows
 * only read; high for a short list of commands that reach past the machine or change it wholesale; everything else mid.
 * Katy doesn't read shell syntax: anything with it is never low.
 */
export function gradeCall(tool: string, input: Record<string, unknown>): Grade {
	if (READ_ONLY_TOOLS.has(tool)) return "low";
	if (tool !== "Bash" || typeof input.command !== "string") return "mid";
	const words = input.command.trim().split(/\s+/).filter(Boolean);
	const name = words[0];
	if (!name) return "mid";
	if (HIGH_COMMANDS.has(name)) return "high";
	if (SHELL_SYNTAX.test(input.command) || name.includes("=") || name.includes("/")) return "mid";
	const args = words.slice(1);
	if (LOW_COMMANDS.has(name)) return "low";
	if (name === "sort") return args.some((w) => w === "-o" || w.startsWith("--output") || /^-[a-zA-Z]*o/.test(w) || w.startsWith("--compress-program")) ? "mid" : "low";
	if (name === "tree") return allowed(args.filter((w) => w.startsWith("-")), TREE_FLAGS) ? "low" : "mid";
	// rg runs a preprocessor (`--pre`) or a hostname command; file compiles a magic file (`-C`).
	if (name === "rg") return args.some((w) => /^--(pre|hostname-bin)(=|$)/.test(w)) ? "mid" : "low";
	if (name === "file") return args.some((w) => /^-[a-zA-Z]*C/.test(w) || w === "--compile") ? "mid" : "low";
	if (name === "uniq") return args.filter((w) => !w.startsWith("-")).length > 1 ? "mid" : "low";
	if (name === "find") return args.some((w) => w === "-delete" || w.startsWith("-exec") || w.startsWith("-ok") || w.startsWith("-fprint") || w === "-fls") ? "mid" : "low";
	if (name === "git") return gitGrade(args);
	if (name === "gh") {
		const [group, verb] = args.filter((w) => !w.startsWith("-"));
		if (group === "api") return args.some((w) => /^(-X|--method|-f|-F|--field|--raw-field|--input)/.test(w)) ? "high" : "low";
		if (verb === "merge" || verb === "delete" || group === "release" || group === "secret") return "high";
		if (verb === "view" || verb === "list" || verb === "status" || verb === "checks" || verb === "diff") return "low";
		return "mid";
	}
	if (name === "rm") return args.some((w) => /^-[a-zA-Z]*[rR]/.test(w) || w === "--recursive") ? "high" : "mid";
	if ((name === "npm" || name === "pnpm" || name === "yarn") && args.some((w) => w === "publish" || w === "unpublish" || w === "deprecate")) return "high";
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

export type CardFields = Omit<ApprovalCard, "id" | "at" | "expiresAt" | "state" | "decidedAt" | "by" | "decision" | "digest" | "appKey" | "via"> & { via?: ApprovalCard["via"]; appKey?: string | null };

/**
 * Records a pending card that waits `waitMs`; answers it, as made (the hook keeps this copy, never the file's). It never
 * allows itself, whatever its grade: only the pilot's decision does. Refused `too-many` (429) with `MAX_PENDING` cards
 * waiting.
 */
export function requestApproval(katyDir: string, fields: CardFields, opts: { waitMs: number; now?: number }): ApprovalCard {
	const now = opts.now ?? Date.now();
	if (pendingApprovals(katyDir, now).length >= MAX_PENDING) throw new KatyError(`${MAX_PENDING} approval cards are waiting already: answer or let some expire first.`, 429, "too-many");
	const waitMs = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, opts.waitMs));
	const via = fields.via ?? "hook";
	const card: ApprovalCard = { id: randomUUID(), at: new Date(now).toISOString(), expiresAt: new Date(now + waitMs).toISOString(), ...fields, recommendation: null, reason: null, rule: null, recommendedAt: null, recommendedBy: null, recommender: null, via, appKey: fields.appKey ?? null, digest: callDigest(fields.tool, fields.cwd, fields.command), state: "pending", decidedAt: null, by: null, decision: null };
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

/** How long a roster agent's card waits before the agent counts as blocked (katy-rpc 1.26.57): in Tidy, its slot is filled. */
export const BLOCKED_AFTER_MS = 120_000;

/**
 * The roster agents blocked on an approval card: each name whose oldest pending card has waited over BLOCKED_AFTER_MS,
 * with that card's id and since when. The card stays for the pilot; in Tidy katy fills a free slot meanwhile.
 */
export function blockedAgents(katyDir: string, now = Date.now()): Map<string, { card: string; since: string }> {
	const out = new Map<string, { card: string; since: string }>();
	for (const card of pendingApprovals(katyDir, now)) {
		if (card.agent && now - Date.parse(card.at) > BLOCKED_AFTER_MS && !out.has(card.agent)) out.set(card.agent, { card: card.id, since: card.at });
	}
	return out;
}

/**
 * Decides a pending card: `allow` or `deny`, by `by` (the pilot's user), signed with `signer`, the private key of brij's
 * rpc. The card's digest is computed again from the tool, cwd and command it shows first: a card changed after katy made
 * it is refused `changed`, nothing signed. The same outcome again answers the card as it is; another is refused
 * `already`; a card past its expiry `expired`; none `missing`.
 */
export function decideApproval(katyDir: string, id: string, outcome: string, by: string | null, signer: Pick<Signer, "sign">, now = Date.now()): ApprovalCard {
	if (!ID.test(id)) throw new KatyError(`An approval is named by its id, not ${JSON.stringify(id)}.`, 400, "invalid");
	if (outcome !== "allow" && outcome !== "deny") throw new KatyError(`An approval is decided allow or deny, not ${JSON.stringify(outcome)}.`, 400, "invalid");
	return withCard(katyDir, id, () => {
		const card = readCard(katyDir, id);
		if (!card) throw new KatyError(`There is no approval card ${id}.`, 404, "missing");
		if (card.state === outcome && card.decision) return card;
		// katy-rpc 1.28.19: a hook's card that ran out of time never goes back to the terminal: its hook denies, and the ask
		// waits as an Allow/Deny Decide (lib/katy/approval-retry.ts). A command's card, or one the harness ended, still does.
		const ranOut = `Your choice wasn't applied: approval ${id} ran out of time at ${card.expiresAt}, so its agent was told to stop and Katy kept the ask as an Allow or Deny Decide in brij: answer it there.`;
		const kept = card.via === "hook";
		if (card.state !== "pending") throw new KatyError(card.state === "expired" ? (kept && card.by === "timeout" ? ranOut : `Approval ${id} ended (${card.by ?? "expired"}) at ${card.decidedAt}: answer it in the terminal.`) : `Approval ${id} was already decided ${card.state}.`, 409, card.state === "expired" ? "expired" : "already");
		if (Date.parse(card.expiresAt) <= now) throw new KatyError(kept ? ranOut : `Approval ${id} expired at ${card.expiresAt}: the harness asks in the terminal.`, 409, "expired");
		if (typeof card.tool !== "string" || typeof card.cwd !== "string" || typeof card.command !== "string" || callDigest(card.tool, card.cwd, card.command) !== card.digest) {
			throw new KatyError(`Approval ${id} doesn't show the call it was made for (changed after katy made it): nothing was signed; answer it in the terminal.`, 409, "changed");
		}
		const at = new Date(now).toISOString();
		const sig = signer.sign(decisionMessage(card.id, outcome, card.expiresAt, card.digest));
		const decided: ApprovalCard = { ...card, state: outcome, decidedAt: at, by, decision: { outcome, by, at, sig } };
		writeCard(katyDir, decided);
		return decided;
	});
}

/** One line of a recommendation: control, bidi and line-separator characters as spaces, spaces collapsed. */
const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * How long a mark from katy's `katy-only` hook (`markRecommend`) vouches for the `approval-recommend` call it saw: the
 * call runs right after its PreToolUse hook, so a short window.
 */
export const MARK_MS = 120_000;
export type RecommendMark = { session: string; agentId: string | null; at: number };
const marksDir = (katyDir: string) => join(approvalsDir(katyDir), "marks");

/**
 * katy's `katy-only` hook saw a Bash call to `approval-recommend` naming these cards, from `session`, by a subagent
 * (`agentId`) or by the session itself (null): one small file per card and call, which that card's recommendation reads
 * and drops (`recommendApproval`). Marks past `MARK_MS` are swept. A text match, as the hook is: it vouches only for an
 * honest call, never against a process that means to get around it.
 */
export function markRecommend(katyDir: string, ids: string[], mark: { session: string; agentId: string | null }, now = Date.now()): string[] {
	const named = [...new Set(ids)].filter((id) => ID.test(id));
	const dir = marksDir(katyDir);
	mkdirSync(dir, { recursive: true });
	for (const id of named) writeFileSync(join(dir, `${id}.${randomUUID().slice(0, 8)}.json`), `${JSON.stringify({ ...mark, at: now } satisfies RecommendMark)}\n`, { mode: 0o600 });
	for (const name of listDir(dir)) {
		try {
			const mark = JSON.parse(readFileSync(join(dir, name), "utf8")) as Partial<RecommendMark>;
			if (typeof mark.at !== "number" || now - mark.at > MARK_MS) rmSync(join(dir, name), { force: true });
		} catch {
			rmSync(join(dir, name), { force: true });
		}
	}
	return named;
}

const listDir = (dir: string) => {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
};

/** The marks on a card still within `MARK_MS`, dropped as they are read: each vouches for one recommendation at most. */
function takeMarks(katyDir: string, id: string, now: number): RecommendMark[] {
	const dir = marksDir(katyDir);
	const marks: RecommendMark[] = [];
	for (const name of listDir(dir).filter((each) => each.startsWith(`${id}.`) && each.endsWith(".json"))) {
		try {
			const mark = JSON.parse(readFileSync(join(dir, name), "utf8")) as RecommendMark;
			if (typeof mark.session === "string" && typeof mark.at === "number" && now - mark.at <= MARK_MS && mark.at <= now + 5_000) marks.push(mark);
		} catch { /* unreadable: no mark */ }
		rmSync(join(dir, name), { force: true });
	}
	return marks;
}

/** Who runs a recommendation, as its command states it: from the CLI or over `katy:rpc`, for katy's claimed `session`. */
export type RecommendWriter = { via: "cli" | "rpc"; session: string | null };

/**
 * katy's recommendation on a pending card (`approval-recommend`): `approve`, `deny` or `ask`, with a one-line `reason`
 * (at most `MAX_REASON` characters, made one line) and the `ask` rule that really applies, if katy names one (`rule`,
 * null for none). The first recommendation on a card stands: a later one is refused `already-recommended`, its
 * `details` the card's own (recommendation, reason, rule, recommendedAt, recommendedBy), so the advice the pilot is
 * reading never changes under them and a second call (a retry, or a call katy didn't mean) can't replace it. Advisory
 * only: it changes nothing a decision is bound to (the tool, cwd and command, the digest, the expiry or the state), so
 * it never allows or denies the card. A card already decided is refused `already`, one ended or past its expiry
 * `expired`, none `missing`.
 *
 * `recommendedBy` is `katy` only when the call came from the CLI and a fresh mark from katy's `katy-only` hook says
 * katy's own session (no subagent) ran `approval-recommend` on this card, with no subagent's mark beside it; else
 * `unverified`. The card's marks are taken before anything is checked, so a refused call drops them too. `recommender` keeps the writer: `via`, the session, and a subagent's id when a mark names one.
 */
export function recommendApproval(katyDir: string, id: string, recommendation: string, reason: string, rule: string | null, now = Date.now(), writer: RecommendWriter = { via: "cli", session: null }): ApprovalCard {
	if (!ID.test(id)) throw new KatyError(`An approval is named by its id, not ${JSON.stringify(id)}.`, 400, "invalid");
	// The marks this call's hook left are taken first, before anything can refuse it: a refused call never leaves a fresh
	// mark behind for a later call to be vouched for by.
	const marks = takeMarks(katyDir, id, now).filter((mark) => mark.session === writer.session);
	if (!RECOMMENDATIONS.includes(recommendation as Recommendation)) throw new KatyError(`A recommendation is approve, deny or ask, not ${JSON.stringify(recommendation)}.`, 400, "invalid");
	const why = oneLine(reason);
	const applies = rule === null ? null : oneLine(rule) || null;
	if (!why) throw new KatyError("Give the recommendation's reason: one line naming what the command does against what you asked the agent to do.", 400, "invalid");
	if (why.length > MAX_REASON || (applies?.length ?? 0) > MAX_REASON) throw new KatyError(`A recommendation's reason and rule are one line of at most ${MAX_REASON} characters each.`, 413, "too-long");
	return withCard(katyDir, id, () => {
		const card = readCard(katyDir, id);
		if (!card) throw new KatyError(`There is no approval card ${id}.`, 404, "missing");
		if (card.state === "allow" || card.state === "deny") throw new KatyError(`Approval ${id} was already decided ${card.state}: nothing to recommend.`, 409, "already");
		if (card.state !== "pending" || Date.parse(card.expiresAt) <= now) throw new KatyError(`Approval ${id} ended (${card.by ?? "expired"}): nothing to recommend.`, 409, "expired");
		if (card.recommendation) {
			const details = { approval: id, recommendation: card.recommendation, reason: card.reason ?? null, rule: card.rule ?? null, recommendedAt: card.recommendedAt ?? null, recommendedBy: card.recommendedBy ?? null };
			throw Object.assign(new KatyError(`Approval ${id} already carries a recommendation (${card.recommendation}, by ${card.recommendedBy ?? "an unrecorded writer"}, at ${card.recommendedAt ?? "an unrecorded time"}): the first one stands.`, 409, "already-recommended"), { details });
		}
		const agent = marks.find((mark) => mark.agentId);
		const katys = writer.via === "cli" && !agent && marks.some((mark) => !mark.agentId);
		const recommended: ApprovalCard = {
			...card, recommendation: recommendation as Recommendation, reason: why, rule: applies, recommendedAt: new Date(now).toISOString(),
			recommendedBy: katys ? "katy" : "unverified", recommender: { via: writer.via, session: writer.session, agentId: agent?.agentId ?? null },
		};
		writeCard(katyDir, recommended);
		return recommended;
	});
}

/** Expires a card still pending (the hook gave up, the harness answered first, brij went), answering it as it ends up. */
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
 * Expires every pending card `which` picks, as `by` (`stale`: made for an rpc key that is gone; `page-closed`; `app-gone`),
 * so each waiting hook falls back to the harness's prompt at once. Answers the cards it ended.
 */
export function expireApprovals(katyDir: string, which: (card: ApprovalCard) => boolean, by: string, now = Date.now()): ApprovalCard[] {
	const ended: ApprovalCard[] = [];
	for (const card of pendingApprovals(katyDir, now)) {
		if (!which(card)) continue;
		try {
			const done = expireApproval(katyDir, card.id, now, by);
			if (done?.state === "expired" && done.by === by) ended.push(done);
		} catch { /* busy: its hook falls back at its own expiry */ }
	}
	return ended;
}

/** What the waiting side holds from when it made a card, never read back from the card's file. */
export type Expect = { id: string; expiresAt: string; digest: string; pub: string | null };

/**
 * A card's decision when it is brij's over the call the waiter made: allow or deny with a signature of `expect.pub` over
 * `expect`'s own id, expiry and digest, else null. The file's id, expiry, digest and state are never trusted, so a card
 * file edited to say allow, a decided card copied over another, or a decision copied from another card is no answer.
 */
export function decisionOf(card: ApprovalCard, expect: Expect): "allow" | "deny" | null {
	const d = card.decision;
	if (!expect.pub || !d || (d.outcome !== "allow" && d.outcome !== "deny") || typeof d.sig !== "string") return null;
	return verifySig(expect.pub, decisionMessage(expect.id, d.outcome, expect.expiresAt, expect.digest), d.sig) ? d.outcome : null;
}

/**
 * Waits for a card to be decided: polls its file every `pollMs`, and takes only a decision `decisionOf` verifies against
 * `expect`; nothing else, a grade included, ever makes it answer allow. When `alive` says the
 * app it was made for is gone (brij closed its last page, restarted, or stopped) the card is expired at once (`app-gone`).
 * At its expiry (or `timeoutMs`, if sooner) it expires the card. Answers the card as it ended, with the verified `state`;
 * null when its file is gone.
 */
export async function waitApproval(katyDir: string, expect: Expect, opts: { timeoutMs?: number; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void>; alive?: () => boolean; aliveEveryMs?: number } = {}): Promise<ApprovalCard | null> {
	const now = opts.now ?? Date.now;
	const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
	const { id } = expect;
	const expiresAt = Date.parse(expect.expiresAt);
	const deadline = Math.min(expiresAt, opts.timeoutMs === undefined ? Infinity : now() + opts.timeoutMs);
	let checked = now();
	for (;;) {
		const card = readCard(katyDir, id);
		if (!card) return null;
		const decided = decisionOf(card, expect);
		if (decided) return { ...card, state: decided };
		if (card.state === "expired") return card;
		const t = now();
		if (opts.alive && t - checked >= (opts.aliveEveryMs ?? 2000)) {
			checked = t;
			if (!opts.alive()) {
				const ended = expireApproval(katyDir, id, t, "app-gone");
				const late = ended ? decisionOf(ended, expect) : null;
				return ended && late ? { ...ended, state: late } : ended ? { ...ended, state: "expired" } : null;
			}
		}
		if (t >= deadline) {
			if (t < expiresAt) return { ...card, state: "pending" };
			const ended = expireApproval(katyDir, id, t);
			// A decision that landed just in time still counts, once verified; anything else the file says is no answer.
			const late = ended ? decisionOf(ended, expect) : null;
			return ended && late ? { ...ended, state: late } : ended ? { ...ended, state: "expired" } : null;
		}
		await sleep(Math.max(1, Math.min(opts.pollMs ?? 250, deadline - t)));
	}
}
