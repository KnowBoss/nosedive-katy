import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { KatyError } from "./channel.ts";
import { git, gitDeadline, gitSpawnScope, recordTargets, type Run, why } from "./gitx.ts";
import { mainCheckout, nosediveHome, type Hero } from "./hero.ts";
import { TOKEN_SHAPES } from "./hooks.ts";
import { AGENT_NAME, ensureRoster, worktreeConfigOn } from "./roster.ts";
import { pushFailure, redact, secretsOf } from "./state.ts";
import { KatyRefusal } from "./team.ts";

// Agent branches (goal agent-branches): each katy subagent works in a worktree of its own, kept between jobs, on a
// branch of its own, `nosedive/katy/agent/<name>.<sig>`; it pushes there with katy:agent-push (the hook install's
// settings rule allows that one command; auto mode may still prompt), and katy reviews the diff and brings it into the
// focused effort with katy:adopt. A bare `git push` from the worktree reaches only the agent's own branch: katy sets
// `push.default=current` there and the branch tracks nothing.
//
// The trust model: the agent can write every git config its worktree reads (its `config.worktree`, an `include.path`,
// the `.git/config` it shares with the main checkout, a submodule's own config, `.git/info/attributes`). So agent-push
// and adopt never run git with that config: all their git work happens in a bare repo katy owns, one per home, under
// `.nosedive/local/katy/agent-git/`, run with no system config, katy's own global config, and no hooks, fsmonitor,
// attributes file or submodule recursion. Katy reads the agent's branch tip from the ref files and copies the agent's
// new objects in through `objects/info/alternates` (for that one step), so the hashes are checked as they are copied.
// What katy recorded in homes.json at `--own` (the agent, its branch, the target, public or not, origin's URLs) is what
// katy goes by for who, which branch, which target and where to push, read from the hero it was run for and checked
// against the file system (pinHero). None of it is a security boundary: the agent runs as the same user, so its shell
// can write what the deny rules keep from its file tools. The checks and the outgoing scan are tripwires for accidents,
// not a guard against an agent set on getting round them; the server's branch rules are the boundary.

/** Every agent branch is under this prefix, so a server-side rule can treat it apart from the effort and main. */
export const AGENT_PREFIX = "nosedive/katy/agent/";

/** An effort's branch (`nosedive/effort/<name>`, or katy's `nosedive/katy/effort/<name>`) and a pilot's own branch. */
const EFFORT_BRANCH = /^nosedive\/(?:katy\/)?effort\//;
const PILOT_BRANCH = /^nosedive\/pilot\//;

/**
 * The `-c` settings every git call katy makes in a repo's main checkout (at `--own`) runs with: no fsmonitor, hooks,
 * attributes file or submodule recursion. That checkout's config is the pilot's own, which the pilot's git reads too.
 */
export const HARDEN = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.attributesFile=/dev/null", "-c", "submodule.recurse=false"];
const HARDEN_ENV = { GIT_ATTR_NOSYSTEM: "1" };

/**
 * The `-c` settings of every git call in katy's own repo, on top of its isolated environment (katyEnv): no replace refs
 * (a `refs/replace/` entry would show the scan one commit and push another), no commit-graph or multi-pack index (which
 * would let a planted file answer for the history), and nothing written in the background.
 */
export const ISOLATE = [...HARDEN, "-c", "core.useReplaceRefs=false", "-c", "core.commitGraph=false", "-c", "core.multiPackIndex=false", "-c", "fetch.writeCommitGraph=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "-c", "i18n.logOutputEncoding=UTF-8", "-c", "core.alternateRefsCommand=true", "-c", "push.followTags=false", "-c", "push.recurseSubmodules=no", "-c", "fetch.recurseSubmodules=false"];

/** Runs git hardened in a main checkout. */
const sg = (dir: string, args: string[], input?: string): Promise<Run> => git(dir, [...HARDEN, ...args], input, HARDEN_ENV);

/** Trimmed stdout of a hardened git, null when it failed. */
const sout = async (dir: string, args: string[]) => {
	const r = await sg(dir, args);
	return r.code === 0 ? r.stdout.trim() : null;
};

/**
 * The pilot's tag on their agents' branches: the first 6 hex digits of sha256(`<hero id>\0<pilot>`), so two pilots'
 * same-named agents never share a branch. Never a raw name or email; a collision tag, not a secret.
 */
export const agentSig = (heroId: string, pilot: string) => createHash("sha256").update(`${heroId}\0${pilot}`).digest("hex").slice(0, 6);

/** An agent's branch: `nosedive/katy/agent/<name>.<sig>`. */
export const agentBranch = (name: string, sig: string) => `${AGENT_PREFIX}${name}.${sig}`;

/** Where an agent's own worktrees live: `~/.nosedive/worktrees/agent/<name>.<sig>/<repo>`. */
export const homePath = (env: NodeJS.ProcessEnv, name: string, sig: string, slug: string) => join(nosediveHome(env), "worktrees", "agent", `${name}.${sig}`, slug);

/** Where katy keeps the homes it made: the hero's `.nosedive/local/katy/homes.json`. */
export const homesFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "homes.json");

/** Where agent pushes and adopts are logged: the hero's `.nosedive/local/katy/agent-log.jsonl`. */
export const agentLogFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "agent-log.jsonl");

/** Katy's own bare repo for a home: `.nosedive/local/katy/agent-git/<agent>/<repo>.git`. */
export const katyGitDir = (hero: Pick<Hero, "local">, home: Pick<Home, "agent" | "slug">) => join(hero.local, "katy", "agent-git", home.agent, `${home.slug}.git`);

/** Katy's own global git config for those repos (GIT_CONFIG_GLOBAL): hardening, and the pilot's credential settings. */
export const katyGitConfig = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "agent-git", "gitconfig");

/**
 * An agent's own worktree, as homes.json keeps it: the only truth for who, which branch, which target, public or not,
 * origin's fetch `url` and `pushUrl`, the repo's `common` git dir and the worktree's own `gitDir` (where katy reads the
 * branch tip and the objects), `config`, a fingerprint of the config that says where git goes, all recorded at `--own`,
 * and `adopted`, the tip adopt last left the agent branch at (the agent's branch must start from it).
 */
export type Home = { agent: string; repo: string; slug: string; path: string; branch: string; target: string; public: boolean; url: string; pushUrl: string; common: string; gitDir: string; config: string; since: string; adopted?: string };

/** A repo an agent can own a worktree in: its main checkout, the slug its home is named by, and whether it is the hero. */
type Repo = { main: string; slug: string; hero: boolean; origin: string };

/** Runs a hardened git in a main checkout that must succeed, or fails as katy does: the git call and its last line. */
async function need(dir: string, args: string[], code = "git", input?: string): Promise<string> {
	const r = await sg(dir, args, input);
	if (r.code !== 0) throw new KatyError(`git ${args.filter((a) => !a.startsWith("-")).slice(0, 3).join(" ")} failed in ${dir}: ${why(r)}`, 500, code);
	return r.stdout.trim();
}

/** The trunk as a checkout knows it: origin/HEAD's branch, else main. */
const trunkIn = async (dir: string) => (await sout(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]))?.replace(/^origin\//, "") || "main";

/** Origin's fetch URL and push URL as git resolves them (with any insteadOf), in a main checkout: what katy records. */
async function originUrls(dir: string): Promise<{ url: string | null; pushUrl: string | null }> {
	const get = async (args: string[]) => (await sout(dir, ["remote", "get-url", ...args, "origin"])) || null;
	return { url: await get([]), pushUrl: await get(["--push"]) };
}

// ---- katy's own repo

/** Katy's own repo for a home, and the environment its git runs in. */
type Katy = { dir: string; env: NodeJS.ProcessEnv };

/** A git run in katy's own repo: stdout as text and as bytes; `over` when its output passed the cap and it was stopped. */
type KRun = Run & { bytes: Buffer; over?: boolean };

/**
 * Caps on what katy buffers from git, so an agent's huge push fails closed (`too-large`) instead of running katy out of
 * memory: any one git call's output (kept under the largest string node can make), the pack copied from the agent's
 * store, one new blob and all of them together, one commit or tree object and all of those together (each object's
 * size is read with `cat-file --batch-check` before any is read).
 */
export const CAPS = { output: 256 * 2 ** 20, pack: 256 * 2 ** 20, blob: 50 * 2 ** 20, blobs: 256 * 2 ** 20, commit: 2 ** 20, tree: 8 * 2 ** 20, meta: 64 * 2 ** 20 };

/** A path that never exists (`/dev/null` is no directory): where katy points git's graft and shallow files. */
const NO_FILE = "/dev/null/katy-none";

/** The pilot's environment kept for katy's git: their ssh setup only; every other GIT_* variable is dropped. */
const KEEP_ENV = new Set(["GIT_SSH", "GIT_SSH_COMMAND", "GIT_SSH_VARIANT"]);

/**
 * No system config, katy's global config, no system attributes, no replace objects, grafts or shallow file (each
 * pointed at a path that can't exist, so one planted while katy runs is never read), no lazy fetch, no prompt, and no
 * GIT_* variable but the ssh ones.
 */
export function katyEnv(config: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_") || KEEP_ENV.has(k)) env[k] = v;
	return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: config, GIT_ATTR_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_GRAFT_FILE: NO_FILE, GIT_SHALLOW_FILE: NO_FILE, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", ...extra };
}

/** Runs git in katy's own repo (`--git-dir`, ISOLATE, katyEnv), with `input` on stdin; stopped when its output passes `max` bytes. */
function kgit(k: Katy, args: string[], input?: string | Buffer, extraEnv?: Record<string, string>, max = CAPS.output): Promise<KRun> {
	return new Promise((done) => {
		const child = spawn("git", [`--git-dir=${k.dir}`, ...ISOLATE, ...args], { cwd: k.dir, windowsHide: true, ...gitSpawnScope(), stdio: ["pipe", "pipe", "pipe"], env: extraEnv ? { ...k.env, ...extraEnv } : k.env });
		const chunks: Buffer[] = [];
		let size = 0;
		let stderr = "";
		let settled = false;
		const finish = (code: number, more = "", over = false) => {
			if (settled) return;
			settled = true;
			disarm();
			const bytes = Buffer.concat(chunks);
			done({ code, bytes, stdout: bytes.toString("utf8"), stderr: stderr + more, ...(over ? { over } : {}) });
		};
		const disarm = gitDeadline(child, (w) => finish(-1, `\n${w}`));
		child.stdout!.on("data", (chunk: Buffer) => {
			if (settled) return;
			size += chunk.length;
			if (size > max) {
				child.kill("SIGKILL");
				return finish(-1, `\ngit's output passed katy's cap of ${max} bytes`, true);
			}
			chunks.push(chunk);
		});
		child.stderr!.on("data", (chunk) => (stderr += chunk));
		child.on("error", (error) => finish(-1, error.message));
		child.on("close", (code) => finish(code ?? -1));
		child.stdin!.on("error", () => undefined);
		child.stdin!.end(input ?? "");
	});
}

/** What goes out is more than katy buffers to scan: refused, nothing sent. */
const tooLarge = (what: string, details: Record<string, unknown> = {}) => new KatyRefusal(`Refused: ${what}, so katy can't scan what would go out; nothing went.`, details, "too-large");

/** A katy git that must succeed: its trimmed stdout. */
async function kneed(k: Katy, args: string[], input?: string, extraEnv?: Record<string, string>): Promise<string> {
	const r = await kgit(k, args, input, extraEnv);
	if (r.over) throw tooLarge(`git ${args.filter((a) => !a.startsWith("-")).slice(0, 2).join(" ")}'s output passed katy's ${CAPS.output} byte cap`);
	if (r.code !== 0) throw new KatyError(`git ${args.filter((a) => !a.startsWith("-")).slice(0, 3).join(" ")} failed in katy's repo ${k.dir}: ${why(r)}${lockIn(r.stderr)}`, 500, "git");
	return r.stdout.trim();
}

const kout = async (k: Katy, args: string[]) => {
	const r = await kgit(k, args);
	return r.code === 0 ? r.stdout.trim() : null;
};

/** A config value quoted for a config file. */
const quoted = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t")}"`;

/** The environment katy reads the pilot's global config in: theirs, with no GIT_* variable, no system config, no repo found. */
function pilotConfigEnv(cwd: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const [k, v] of Object.entries(process.env)) if (!k.startsWith("GIT_")) env[k] = v;
	return { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CEILING_DIRECTORIES: dirname(cwd), GIT_TERMINAL_PROMPT: "0" };
}

/**
 * Writes katy's global git config: hardening, and the pilot's own `credential.*` entries (from their global config,
 * includes followed, read with an explicit environment), so a push over HTTPS authenticates as the pilot's git would.
 * Nothing else of theirs carries over: no `core.sshCommand`, `http.*` or `url.*` (the README says so).
 */
function writeKatyConfig(hero: Pick<Hero, "local">): string {
	const file = katyGitConfig(hero);
	mkdirSync(dirname(file), { recursive: true });
	const cwd = dirname(file);
	const r = spawnSync("git", ["config", "--global", "--includes", "--null", "--get-regexp", "^credential\\."], { cwd, env: pilotConfigEnv(cwd), encoding: "utf8", windowsHide: true, timeout: 30_000 });
	const lines = ["# Katy's own git config for agent-push and adopt (GIT_CONFIG_GLOBAL), rewritten on each use: hardening, and", "# the pilot's credential.* entries from their global config. Katy's own repos read this and their own config, no system config.", "[core]", "\thooksPath = /dev/null", "\tfsmonitor = false", "\tattributesFile = /dev/null", "\tuseReplaceRefs = false", "\tcommitGraph = false", "\tmultiPackIndex = false", "[submodule]", "\trecurse = false", "[i18n]", "\tlogOutputEncoding = UTF-8"];
	for (const entry of r.status === 0 ? (r.stdout ?? "").split("\0").filter(Boolean) : []) {
		const nl = entry.indexOf("\n");
		const key = nl < 0 ? entry : entry.slice(0, nl);
		const value = nl < 0 ? "" : entry.slice(nl + 1);
		const first = key.indexOf(".");
		const last = key.lastIndexOf(".");
		const sub = last > first ? key.slice(first + 1, last) : null;
		lines.push(sub === null ? "[credential]" : `[credential ${quoted(sub)}]`, `\t${key.slice(last + 1)} = ${quoted(value)}`);
	}
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${lines.join("\n")}\n`);
	renameSync(temp, file);
	return file;
}

/** What a bare repo katy made holds at its top: anything else (a `commondir`, a `gitdir`, a symlink) and it is made afresh. */
const KATY_REPO_ENTRIES: Record<string, "file" | "dir"> = { HEAD: "file", config: "file", "packed-refs": "file", FETCH_HEAD: "file", ORIG_HEAD: "file", objects: "dir", refs: "dir", info: "dir", logs: "dir" };

/** A directory katy keeps its repos in: it must be a real directory (not a symlink) and, where uids exist, the current user's. */
function ownDir(path: string): void {
	const s = lstatSync(path, { throwIfNoEntry: false });
	const uid = process.getuid?.();
	if (s && !s.isSymbolicLink() && s.isDirectory() && (uid === undefined || s.uid === uid)) return;
	throw new KatyRefusal(`${path} isn't a directory of katy's own (${!s ? "missing" : s.isSymbolicLink() ? "a symlink" : !s.isDirectory() ? "not a directory" : "owned by another user"}): katy runs no git there. The pilot removes it, and katy makes it afresh.`, { path }, "katy-repo");
}

/** Why katy's repo isn't as katy made it (an unexpected entry at its top, or a symlink anywhere in it), else null. */
function strayIn(dir: string): string | null {
	for (const name of readdirSync(dir)) {
		const s = lstatSync(join(dir, name));
		const want = name.endsWith(".lock") && Object.hasOwn(KATY_REPO_ENTRIES, name.slice(0, -5)) ? "file" : Object.hasOwn(KATY_REPO_ENTRIES, name) ? KATY_REPO_ENTRIES[name] : undefined;
		if (!want || s.isSymbolicLink() || (want === "dir" ? !s.isDirectory() : !s.isFile())) return name;
	}
	const walk = (at: string): string | null => {
		for (const e of readdirSync(at, { withFileTypes: true })) {
			if (e.isSymbolicLink()) return join(at, e.name);
			if (e.isDirectory()) {
				const hit = walk(join(at, e.name));
				if (hit) return hit;
			}
		}
		return null;
	};
	for (const sub of ["objects", "refs", "info", "logs"]) if (existsSync(join(dir, sub))) {
		const hit = walk(join(dir, sub));
		if (hit) return hit;
	}
	return null;
}

/** Drops every `refs/replace/` entry from a packed-refs file (with its peeled `^` line). */
function dropPackedReplaceRefs(file: string): void {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return;
	}
	const out: string[] = [];
	let skip = false;
	for (const line of text.split("\n")) {
		if (line.startsWith("^")) {
			if (!skip) out.push(line);
			continue;
		}
		skip = / refs\/replace\//.test(line);
		if (!skip) out.push(line);
	}
	const next = out.join("\n");
	if (next !== text) writeFileSync(file, next);
}

/**
 * Katy's own repo for a home, made when missing (bare, no template, the repo's object format). Its directories must be
 * real ones the current user owns, or katy refuses; a repo with anything at its top katy didn't make (a `commondir` or
 * `gitdir` that would send git to another repo's config, a symlink) is made afresh. On each use its config is written
 * afresh (the format only), and what would change what git reads goes: `info/attributes`, alternates, replace refs
 * (loose and packed), `info/grafts`, `shallow` and any commit-graph. It is a tripwire like the scan: an agent with a
 * shell runs as the same user and can still write here between katy's calls.
 */
async function katyRepo(hero: Pick<Hero, "local">, home: Pick<Home, "agent" | "slug">, objectFormat?: string | null): Promise<Katy> {
	const dir = katyGitDir(hero, home);
	const k: Katy = { dir, env: katyEnv(writeKatyConfig(hero)) };
	mkdirSync(dirname(dir), { recursive: true });
	for (const d of [join(hero.local, "katy"), join(hero.local, "katy", "agent-git"), dirname(dir)]) ownDir(d);
	if (lstatSync(dir, { throwIfNoEntry: false })) {
		ownDir(dir);
		if (strayIn(dir)) rmSync(dir, { recursive: true, force: true });
	}
	if (!existsSync(join(dir, "HEAD"))) {
		mkdirSync(dir, { recursive: true });
		const r = await kgit(k, ["init", "--quiet", "--bare", "--template=", ...(objectFormat ? [`--object-format=${objectFormat}`] : []), dir]);
		if (r.code !== 0) throw new KatyError(`git init ${dir} failed: ${why(r)}`, 500, "git");
	}
	let was = "";
	try {
		was = readFileSync(join(dir, "config"), "utf8");
	} catch { /* written below */ }
	const sha256 = (objectFormat ?? (was.split("\n").some((l) => l.replace(/[ \t\r]/g, "").toLowerCase() === "objectformat=sha256") ? "sha256" : "sha1")) === "sha256";
	writeFileSync(join(dir, "config"), `[core]\n\trepositoryformatversion = ${sha256 ? 1 : 0}\n\tfilemode = true\n\tbare = true\n${sha256 ? "[extensions]\n\tobjectformat = sha256\n" : ""}`);
	for (const p of [["info", "attributes"], ["info", "grafts"], ["shallow"], ["objects", "info", "alternates"], ["objects", "info", "http-alternates"], ["objects", "info", "commit-graph"], ["objects", "info", "commit-graphs"], ["refs", "replace"]]) rmSync(join(dir, ...p), { recursive: true, force: true });
	dropPackedReplaceRefs(join(dir, "packed-refs"));
	clearStale(dir);
	return k;
}

/** How old a lock or temp pack katy finds in its repo must be to count as a killed git's leftover. */
export const STALE_MS = 10 * 60_000;

/**
 * Removes what a killed git left in katy's repo, older than STALE_MS: `*.lock` files at its top and under `refs/`, and
 * `objects/pack/tmp_pack_*` and `tmp_idx_*` files. A younger lock stays (a git may hold it), and a git that meets it
 * fails naming it (lockIn).
 */
function clearStale(dir: string, now = Date.now()): void {
	const old = (path: string) => {
		try {
			return now - statSync(path).mtimeMs > STALE_MS;
		} catch {
			return false;
		}
	};
	const sweep = (at: string, match: (name: string) => boolean, deep: boolean) => {
		let entries: import("node:fs").Dirent[] = [];
		try {
			entries = readdirSync(at, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			const path = join(at, e.name);
			if (e.isDirectory() && deep) sweep(path, match, deep);
			else if (e.isFile() && match(e.name) && old(path)) rmSync(path, { force: true });
		}
	};
	sweep(dir, (n) => n.endsWith(".lock"), false);
	sweep(join(dir, "refs"), (n) => n.endsWith(".lock"), true);
	sweep(join(dir, "objects", "pack"), (n) => n.startsWith("tmp_pack_") || n.startsWith("tmp_idx_"), false);
}

/** The lock file a git failure names (`Unable to create '<path>.lock': File exists`), said plainly, else "". */
export function lockIn(stderr: string): string {
	const m = /Unable to create '([^'\n]+\.lock)'/.exec(stderr);
	return m ? ` (${m[1]} is held: another katy git may be running; if none is, it is a killed git's leftover, removed once it is ${STALE_MS / 60_000} minutes old, or remove it now)` : "";
}

/** How long a katy:agent-push, adopt or --own waits for another one on the same home before it is refused `busy`. */
export const HOME_LOCK = { waitMs: 30_000 };

/**
 * Takes a home's lock, `agent-git/<agent>/<repo>.lock` (a directory, made atomically) beside katy's repo, so two runs on
 * one home never rebuild the repo or pull alternates out from under each other: it waits up to HOME_LOCK.waitMs, takes
 * over a lock older than STALE_MS (a killed run's), and else is refused `busy`. Answers the release.
 */
async function lockHome(hero: Pick<Hero, "local">, home: Pick<Home, "agent" | "slug">): Promise<() => void> {
	const lock = join(hero.local, "katy", "agent-git", home.agent, `${home.slug}.lock`);
	mkdirSync(dirname(lock), { recursive: true });
	const deadline = Date.now() + HOME_LOCK.waitMs;
	for (let attempt = 0; ; attempt++) {
		try {
			mkdirSync(lock);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			let age = 0;
			try {
				age = Date.now() - statSync(lock).mtimeMs;
			} catch {
				continue;
			}
			if (age > STALE_MS) rmSync(lock, { recursive: true, force: true });
			else if (Date.now() > deadline) throw new KatyRefusal(`Another katy:agent-push, adopt or --own is working on ${home.agent}'s ${home.slug} home (${lock} is held): try again once it is done; a lock older than ${STALE_MS / 60_000} minutes is a killed run's, and is taken over.`, { lock }, "busy");
			else await new Promise((done) => setTimeout(done, Math.min(200, 10 + attempt * 10)));
		}
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		rmSync(lock, { recursive: true, force: true });
	};
}

/**
 * Origin's branches as `url` has them now (`git ls-remote`, never a remote-tracking ref the agent could move): each
 * found branch's tip, and the trunk (origin's HEAD, else main).
 */
async function remoteTips(k: Katy, url: string, branches: string[]): Promise<{ tips: Map<string, string>; trunk: string }> {
	const r = await kgit(k, ["ls-remote", "--symref", url, "HEAD", ...branches.map((b) => `refs/heads/${b}`)]);
	if (r.code !== 0) throw new KatyError(`git ls-remote ${url} failed: ${why(r)}`, 503, "offline");
	const tips = new Map<string, string>();
	let trunk = "main";
	for (const line of r.stdout.split("\n")) {
		const [left = "", ref = ""] = line.split("\t");
		if (left.startsWith("ref: ") && ref === "HEAD") trunk = left.slice(5).replace(/^refs\/heads\//, "");
		else if (branches.some((b) => ref === `refs/heads/${b}`) && /^[0-9a-f]{40,64}$/.test(left)) tips.set(ref.slice("refs/heads/".length), left);
	}
	return { tips, trunk };
}

/**
 * Brings `tips` (from remoteTips) into katy's repo as `refs/remotes/origin/<branch>`, fetching what it lacks from
 * `url`; each ref is set to the sha ls-remote said, so what katy scans is what a lease on that sha pushes over.
 * `gone` branches lose their ref.
 */
async function fetchTips(k: Katy, url: string, tips: Map<string, string>, gone: string[] = []): Promise<void> {
	const has = async (sha: string) => (await kgit(k, ["cat-file", "-e", `${sha}^{commit}`])).code === 0;
	const want: string[] = [];
	for (const [b, sha] of tips) if (!(await has(sha))) want.push(`+refs/heads/${b}:refs/katy/fetched/${b}`);
	if (want.length) {
		const r = await kgit(k, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", url, ...want]);
		if (r.code !== 0) throw new KatyError(`git fetch ${url} failed: ${why(r)}${lockIn(r.stderr)}`, 503, "offline");
	}
	for (const [b, sha] of tips) {
		if (!(await has(sha))) throw new KatyError(`origin's ${b} moved while katy read it: try again.`, 503, "offline");
		await kneed(k, ["update-ref", `refs/remotes/origin/${b}`, sha]);
	}
	for (const b of gone) await kgit(k, ["update-ref", "-d", `refs/remotes/origin/${b}`]);
}

const isAncestor = async (k: Katy, a: string, b: string) => (await kgit(k, ["merge-base", "--is-ancestor", a, b])).code === 0;

const HEX = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** A ref's sha read from a repo's files (a loose ref, else packed-refs), never by running git there; null if none. */
export function readRef(common: string, ref: string): string | null {
	if (!/^refs\/heads\/[A-Za-z0-9._/-]+$/.test(ref) || ref.includes("..")) return null;
	try {
		const loose = readFileSync(join(common, ref), "utf8").trim();
		return HEX.test(loose) ? loose : null;
	} catch { /* not loose */ }
	try {
		for (const line of readFileSync(join(common, "packed-refs"), "utf8").split("\n")) {
			const [sha = "", name] = line.split(" ");
			if (name === ref && HEX.test(sha)) return sha;
		}
	} catch { /* no packed-refs */ }
	return null;
}

/** The ref a worktree's HEAD file names (`ref: refs/heads/...`), null when detached or unreadable. */
function readHead(gitDir: string): string | null {
	try {
		const head = readFileSync(join(gitDir, "HEAD"), "utf8").trimEnd();
		return head.startsWith("ref: ") && /^\S+$/.test(head.slice(5)) ? head.slice(5) : null;
	} catch {
		return null;
	}
}

const real = (p: string) => {
	try {
		return realpathSync(p);
	} catch {
		return resolve(p);
	}
};

/** A worktree's own git dir, read from its `.git` file: it must be in `<common>/worktrees/` and point back at it. */
function worktreeGitDir(path: string, common: string): string | null {
	try {
		const m = /^gitdir: (.+)$/m.exec(readFileSync(join(path, ".git"), "utf8"));
		if (!m) return null;
		const dir = real(resolve(path, m[1]!.trim()));
		if (dirname(dir) !== join(real(common), "worktrees")) return null;
		return real(readFileSync(join(dir, "gitdir"), "utf8").trim()) === real(join(path, ".git")) ? dir : null;
	} catch {
		return null;
	}
}

/**
 * Copies the objects `tip` adds over `have` from the agent's object store into katy's repo: `objects/info/alternates`
 * names the agent's store for this one step (pack-objects, no commit-graph, multi-pack index or bitmap of theirs), then
 * goes, and index-pack hashes each object as it writes it. Every git call after reads katy's own objects only.
 */
async function importObjects(k: Katy, home: Home, tip: string, have: string[]): Promise<void> {
	const alternates = join(k.dir, "objects", "info", "alternates");
	rmSync(alternates, { force: true });
	const revs = `${tip}\n${have.map((h) => `^${h}`).join("\n")}\n`;
	const complete = async () => (await kgit(k, ["rev-list", "--objects", "--quiet", "--stdin"], revs)).code === 0;
	if (await complete()) return;
	mkdirSync(dirname(alternates), { recursive: true });
	writeFileSync(alternates, `${join(home.common, "objects")}\n`);
	let pack: KRun;
	try {
		pack = await kgit(k, ["-c", "core.commitGraph=false", "-c", "core.multiPackIndex=false", "-c", "pack.useBitmaps=false", "pack-objects", "--revs", "--stdout", "--quiet"], revs, undefined, CAPS.pack);
	} finally {
		rmSync(alternates, { force: true });
	}
	if (pack.over) throw new KatyRefusal(`Refused: ${home.branch} (${tip.slice(0, 7)}) adds more than katy's ${CAPS.pack} byte cap on what it copies and scans; nothing went.`, { cap: CAPS.pack }, "too-large");
	if (pack.code !== 0) throw new KatyError(`katy couldn't read ${home.branch} (${tip.slice(0, 7)}) from ${home.path}'s object store: ${why(pack)}`, 409, "unreadable");
	const index = await kgit(k, ["index-pack", "--stdin"], pack.bytes);
	if (index.code !== 0 || !(await complete())) throw new KatyError(`katy couldn't copy ${home.branch} (${tip.slice(0, 7)}) out of ${home.path}'s object store: ${why(index)}${lockIn(index.stderr)}`, 409, "unreadable");
}

/** The config entries a config file holds, includes followed (read as a file: no repo's config, nothing run). */
async function configEntries(k: Katy, file: string): Promise<string[]> {
	if (!existsSync(file)) return [];
	const r = await kgit(k, ["config", "--file", file, "--includes", "--list", "-z"]);
	return r.code === 0 ? r.stdout.split("\0").filter(Boolean) : [];
}

/** Config that says where git goes: remotes, URL rewrites, push settings, and the agent branch's own. */
const ROUTE_KEY = (branch: string) => new RegExp(`^(?:remote\\.|url\\.|push\\.|branch\\.${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.)`, "i");

/**
 * The home's config as katy reads it, from the shared `config` and the worktree's `config.worktree` files: katy's
 * `nosedive.*` keys, and a fingerprint of the entries that say where git goes (ROUTE_KEY).
 */
async function homeConfig(k: Katy, common: string, gitDir: string, branch: string): Promise<{ get: (key: string) => string | null; print: string }> {
	const shared = await configEntries(k, join(common, "config"));
	const own = await configEntries(k, join(gitDir, "config.worktree"));
	const all = [...shared, ...own];
	const get = (key: string) => {
		const hit = all.filter((e) => e.split("\n")[0]!.toLowerCase() === key.toLowerCase()).pop();
		return hit === undefined ? null : hit.slice(hit.indexOf("\n") + 1);
	};
	const route = ROUTE_KEY(branch);
	const entries = [...shared.map((e) => `shared ${e}`), ...own.map((e) => `worktree ${e}`)].filter((e) => route.test(e.slice(e.indexOf(" ") + 1)));
	return { get, print: createHash("sha256").update(entries.join("\0")).digest("hex").slice(0, 16) };
}

/** What drifted from a home's record: katy's `nosedive.*` keys, and the config that says where git goes. */
async function driftOf(k: Katy, home: Home): Promise<string[]> {
	const cfg = await homeConfig(k, home.common, home.gitDir, home.branch);
	const drift: string[] = [];
	for (const [key, want] of [["nosedive.agent", home.agent], ["nosedive.agent-branch", home.branch], ["nosedive.target", home.target], ["nosedive.public", String(home.public)]] as const) {
		const got = cfg.get(key);
		if (got !== want) drift.push(`${key} is ${got === null ? "unset" : JSON.stringify(got)}, recorded ${JSON.stringify(want)}`);
	}
	if (cfg.print !== home.config) drift.push("config that says where git goes (a remote, a URL rewrite, a push setting) changed");
	return drift;
}

// ---- homes

/** The last path part of a URL or path, `.git` dropped, made safe for a directory name. */
function slugOf(origin: string | null, main: string): string {
	let url = origin ?? "";
	while (url.endsWith("/")) url = url.slice(0, -1);
	const last = url.split(/[/:]/).pop()?.replace(/\.git$/, "") || basename(main);
	return last.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "") || "repo";
}

/** The repo `repo` names: `hero` (or nothing) for the hero, else a path in a checkout of it. */
async function repoOf(hero: Hero, repo: string | null | undefined, cwd: string): Promise<Repo> {
	const isHero = !repo || repo === "hero";
	const at = isHero ? hero.dir : resolve(cwd, repo);
	if (!existsSync(at)) throw new KatyError(`${repo} is missing.`, 404, "missing");
	let main: string;
	try {
		main = mainCheckout(at);
	} catch {
		throw new KatyError(`${repo} isn't in a git checkout.`, 400, "not-a-worktree");
	}
	const origin = (await originUrls(main)).url;
	if (!origin) throw new KatyError(`${main} has no origin: an agent branch is pushed there.`, 409, "no-origin");
	const heroRepo = resolve(main) === resolve(hero.dir);
	return { main, slug: heroRepo ? "hero" : slugOf(origin, main), hero: heroRepo, origin };
}

/**
 * Refuses a target adopt must never bring work into: the trunk (origin's default branch), main, master, an agent
 * branch, a pilot's own branch, and (with `effortBranch` given, at `--own` and adopt) an effort's branch other than
 * the current effort's.
 */
function refuseTarget(trunk: string, target: string, effortBranch?: string | null): void {
	if ([trunk, "main", "master"].includes(target)) throw new KatyError(`${target} is the trunk: agent work reaches it only by the effort's PR, which the pilot merges. Give the effort's branch, or the dive's work branch.`, 409, "trunk");
	if (target.startsWith(AGENT_PREFIX)) throw new KatyError(`${target} is an agent branch, not a target.`, 400, "invalid");
	if (target === effortBranch) return;
	if (PILOT_BRANCH.test(target)) throw new KatyError(`${target} is a pilot's own branch: agent work never goes there.`, 409, "not-target");
	if (effortBranch !== undefined && EFFORT_BRANCH.test(target)) throw new KatyError(`${target} is an effort's branch but not the current effort's (${effortBranch ?? "none"}): an agent adopts only into the focused effort.`, 409, "not-target");
}

/** Fetches `branch` from `url` into a main checkout's `refs/remotes/origin/<branch>` (at `--own`); its sha, or null. */
async function fetchBranch(dir: string, url: string, branch: string): Promise<string | null> {
	const r = await sg(dir, ["fetch", "--no-tags", "--quiet", "--no-write-fetch-head", "--no-recurse-submodules", url, `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
	if (r.code !== 0) {
		// Origin has no such branch: fetch says "couldn't find remote ref". Anything else (unreachable) is a failure.
		if (/couldn't find remote ref|no such ref/i.test(r.stderr)) return null;
		throw new KatyError(`git fetch origin ${branch} failed in ${dir}: ${why(r)}`, 503, "offline");
	}
	return sout(dir, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}^{commit}`]);
}

function readHomes(hero: Pick<Hero, "local">): Home[] {
	try {
		const list = (JSON.parse(readFileSync(homesFile(hero), "utf8")) as { homes?: unknown }).homes;
		return Array.isArray(list) ? list.filter((h): h is Home => Boolean(h) && typeof h.agent === "string" && typeof h.path === "string") : [];
	} catch {
		return [];
	}
}

function writeHomes(hero: Pick<Hero, "local">, homes: Home[]): void {
	const file = homesFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ homes }, null, "\t")}\n`);
	renameSync(temp, file);
}

/** The homes katy made for an agent (all of them with no name). */
export function homesOf(hero: Pick<Hero, "local">, agent?: string): Home[] {
	return readHomes(hero).filter((h) => !agent || h.agent === agent);
}

/** Appends one event to the agent log. */
function logEvent(hero: Pick<Hero, "local">, event: Record<string, unknown>): void {
	const file = agentLogFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	appendFileSync(file, `${JSON.stringify(event)}\n`);
}

/** The agent log's events, oldest first (a line that isn't JSON is skipped). */
export function agentLog(hero: Pick<Hero, "local">): Record<string, unknown>[] {
	let text = "";
	try {
		text = readFileSync(agentLogFile(hero), "utf8");
	} catch {
		return [];
	}
	return text.split("\n").filter(Boolean).flatMap((line) => {
		try {
			return [JSON.parse(line) as Record<string, unknown>];
		} catch {
			return [];
		}
	});
}

const onRoster = (hero: Hero, name: string) => {
	const { names } = ensureRoster(hero);
	if (!names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}).`, 404, "missing");
};

/** Keeps `.nosedive/local/` (the agent's brain) out of git in a repo that doesn't ignore it: its local info/exclude. */
async function excludeBrain(main: string, common: string): Promise<boolean> {
	if ((await sg(main, ["check-ignore", "-q", ".nosedive/local/CONTEXT.md"])).code === 0) return false;
	const file = join(common, "info", "exclude");
	const text = existsSync(file) ? readFileSync(file, "utf8") : "";
	if (text.split(/\r?\n/).includes("/.nosedive/local/")) return false;
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}# katy: agents' brains (katy:agent --own)\n/.nosedive/local/\n`);
	return true;
}

/** Refuses when the home's config differs from its record: what changed, by name. */
function refuseDrift(path: string, drift: string[]): void {
	if (!drift.length) return;
	throw new KatyRefusal(`${path}'s git config disagrees with what katy recorded at --own (${drift.join("; ")}): katy trusts only its record (homes.json), and pushed nothing. Have the pilot look at git -C ${path} config --list --show-scope; if the change is theirs, they remove the home's entry from homes.json and katy:agent --own records it afresh.`, { drift }, "config-changed");
}

/** A record from before katy kept the repo's git dirs: refused until the pilot has it recorded afresh. */
const OLD_RECORD = (path: string, agent: string) => new KatyRefusal(`${path} was recorded by an older katy (no git dirs in homes.json): the pilot removes its entry from homes.json, then katy:agent ${agent} --own records it afresh.`, {}, "config-changed");

/**
 * Makes an agent's own worktree in a repo on first use, or finds and checks it after: a worktree of the repo's checkout
 * at `~/.nosedive/worktrees/agent/<name>.<sig>/<repo>` on the agent's branch, tracking nothing, with katy's worktree
 * config (`nosedive.agent`, `nosedive.agent-branch`, `nosedive.target`, `nosedive.public`, `push.default=current`; for
 * the agent to read, never trusted) and a brain, `.nosedive/local/CONTEXT.md`, git ignores; recorded in homes.json with
 * origin's URLs, the repo's git dirs and the route config's fingerprint, and katy's own repo for it made. Its git runs
 * in the repo's main checkout (worktree add, fetch, branch), hardened; in the agent's worktree, none: katy reads and
 * writes its `.git`, HEAD and `config.worktree` files. `target` defaults to the effort's branch for the hero.
 */
export async function setupHome(hero: Hero, o: { name: string; repo?: string | null; target?: string | null; effortBranch?: string | null; private?: boolean; pilot: string; cwd: string; env: NodeJS.ProcessEnv; now?: Date }): Promise<Home & { created: boolean; brain: string; untracked: boolean; excluded: boolean }> {
	const name = o.name.trim().toLowerCase();
	if (!AGENT_NAME.test(name)) throw new KatyError(`An agent is a first-last name, not ${JSON.stringify(o.name)}.`, 400, "invalid");
	onRoster(hero, name);
	const repo = await repoOf(hero, o.repo, o.cwd);
	if (!worktreeConfigOn(repo.main)) throw new KatyError(`${repo.main} doesn't have extensions.worktreeConfig on, which an agent's own worktree needs for its config; the pilot turns it on (git -C ${repo.main} config extensions.worktreeConfig true): katy never sets repo config.`, 409, "no-worktree-config");
	const target = (o.target || (repo.hero ? o.effortBranch : null) || "").replace(/^refs\/heads\//, "");
	if (!target) throw new KatyError(repo.hero ? "No effort is current (the hero mode), so the hero has no branch to adopt into: switch to an effort, or give --target <branch>." : "Give --target <branch>: the dive's work branch adopt brings this agent's work into.", 409, "no-target");
	refuseTarget(await trunkIn(repo.main), target, o.effortBranch ?? null);
	const urls = await originUrls(repo.main);
	if (!urls.url || !urls.pushUrl) throw new KatyError(`${repo.main} has no origin: an agent branch is pushed there.`, 409, "no-origin");
	if (!(await fetchBranch(repo.main, urls.url, target))) throw new KatyError(`origin has no branch ${target} to adopt into.`, 404, "no-target");
	const sig = agentSig(hero.id, o.pilot);
	const branch = agentBranch(name, sig);
	const path = homePath(o.env, name, sig, repo.slug);
	const common = real(await need(repo.main, ["rev-parse", "--path-format=absolute", "--git-common-dir"]));
	const objectFormat = await sout(repo.main, ["rev-parse", "--show-object-format"]);
	const releaseHome = await lockHome(hero, { agent: name, slug: repo.slug });
	let k: Katy;
	try {
		k = await katyRepo(hero, { agent: name, slug: repo.slug }, objectFormat);
	} finally {
		releaseHome();
	}
	const before = readHomes(hero).find((h) => resolve(h.path) === resolve(path));
	let created = false;
	let gitDir: string | null;
	if (existsSync(path)) {
		gitDir = worktreeGitDir(path, common);
		if (!gitDir) throw new KatyError(`${path} is there but isn't a worktree of ${repo.main}: move it aside; katy changed nothing.`, 409, "bad-home");
		const on = readHead(gitDir);
		if (on !== `refs/heads/${branch}`) throw new KatyError(`${path} is on ${on?.replace(/^refs\/heads\//, "") ?? "a detached HEAD"}, not ${branch}: switch it back (git -C ${path} switch ${branch}); katy changed nothing.`, 409, "bad-home");
		// A home katy recorded keeps its record: --own never takes on a route an agent planted since.
		if (before) {
			if (!before.gitDir || !before.common || !before.config) throw OLD_RECORD(path, name);
			if (before.url !== urls.url || before.pushUrl !== urls.pushUrl) refuseDrift(path, ["origin's URLs aren't the recorded ones"]);
			refuseDrift(path, await driftOf(k, before));
		}
	} else {
		mkdirSync(dirname(path), { recursive: true });
		const local = await sout(repo.main, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]);
		if (local) await need(repo.main, ["worktree", "add", "--quiet", path, branch]);
		else {
			const remote = await fetchBranch(repo.main, urls.url, branch);
			await need(repo.main, ["worktree", "add", "--quiet", "--no-track", "-b", branch, path, remote ? `refs/remotes/origin/${branch}` : `refs/remotes/origin/${target}`]);
		}
		created = true;
		gitDir = worktreeGitDir(path, common);
		if (!gitDir) throw new KatyError(`git worktree add made ${path}, but its .git doesn't lead back to ${common}.`, 500, "git");
	}
	// No upstream: with push.default=upstream an upstream of the effort would take a bare push there. Branch config is
	// the repo's, so the main checkout unsets it.
	const upstream = await sout(repo.main, ["for-each-ref", "--format=%(upstream)", `refs/heads/${branch}`]);
	if (upstream) await need(repo.main, ["branch", "--unset-upstream", branch]);
	const isPublic = !repo.hero && !o.private;
	const worktreeConfig = join(gitDir, "config.worktree");
	for (const [key, value] of [["nosedive.agent", name], ["nosedive.agent-branch", branch], ["nosedive.target", target], ["nosedive.public", String(isPublic)], ["push.default", "current"]] as const) await kneed(k, ["config", "--file", worktreeConfig, key, value]);
	const excluded = await excludeBrain(repo.main, common);
	const brain = join(path, ".nosedive", "local", "CONTEXT.md");
	if (!existsSync(brain)) {
		mkdirSync(dirname(brain), { recursive: true });
		writeFileSync(brain, `# ${name}: ${repo.slug}\n\nThis worktree is ${name}'s own, kept between jobs, on ${branch}. Keep here what the next job in this repo should know. Push with \`npx -y nosedive@dev katy:agent-push --worktree ${path}\`; katy reviews it and adopts it into ${target}.\n`);
	}
	const since = before?.since ?? (o.now ?? new Date()).toISOString();
	const home: Home = { agent: name, repo: repo.main, slug: repo.slug, path, branch, target, public: isPublic, url: before?.url || urls.url, pushUrl: before?.pushUrl || urls.pushUrl, common, gitDir, config: (await homeConfig(k, common, gitDir, branch)).print, since, ...(before?.adopted ? { adopted: before.adopted } : {}) };
	writeHomes(hero, [...readHomes(hero).filter((h) => resolve(h.path) !== resolve(path)), home]);
	return { ...home, created, brain, untracked: Boolean(upstream), excluded };
}

/** A main checkout's git dir, read from its `.git` (a directory, or a file naming one); null when it has neither. */
function gitDirOf(repo: string): string | null {
	const dot = join(repo, ".git");
	const s = lstatSync(dot, { throwIfNoEntry: false });
	if (s?.isDirectory()) return real(dot);
	if (!s?.isFile()) return null;
	const m = /^gitdir: (.+)$/m.exec(readFileSync(dot, "utf8"));
	return m ? real(resolve(repo, m[1]!.trim())) : null;
}

/**
 * Refuses a home whose record doesn't fit the hero katy was run for (the hero comes from the cwd or NOSEDIVE_HERO, and
 * homes.json with it): the hero must be a main checkout outside the agents' worktrees, with a homes.json that is a file
 * the current user owns; the home's repo must be the hero for a `hero` home and not the hero otherwise, its recorded
 * common git dir that repo's own, its worktree's `.git` leading to the recorded git dir, and its path the one katy
 * makes for this agent of this hero and pilot. A tripwire for a wrong or planted NOSEDIVE_HERO, read from the file
 * system: an agent with a shell can still build a whole hero of its own.
 */
function pinHero(hero: Hero, home: Home, pilot: string, env: NodeJS.ProcessEnv): void {
	const fail = (why: string): never => {
		throw new KatyRefusal(`${home.path}'s record in ${homesFile(hero)} doesn't fit the hero at ${hero.dir} (${why}): katy pushes and adopts only for the hero that recorded the home, and did nothing. Run it from the hero's own checkout (or NOSEDIVE_HERO naming it); if this is that hero, the pilot removes the entry from homes.json and katy:agent --own records it afresh.`, { why }, "hero-mismatch");
	};
	const dot = lstatSync(join(hero.dir, ".git"), { throwIfNoEntry: false });
	if (!dot || dot.isSymbolicLink() || !dot.isDirectory()) fail("the hero isn't a main checkout");
	const agents = real(join(nosediveHome(env), "worktrees", "agent"));
	const where = real(hero.dir);
	if (where === agents || where.startsWith(`${agents}${sep}`)) fail("the hero is inside the agents' worktrees");
	const file = lstatSync(homesFile(hero), { throwIfNoEntry: false });
	const uid = process.getuid?.();
	if (!file || file.isSymbolicLink() || !file.isFile() || (uid !== undefined && file.uid !== uid)) fail("homes.json isn't a file the current user owns");
	const isHero = real(home.repo) === where;
	if ((home.slug === "hero") !== isHero) fail(home.slug === "hero" ? "its repo isn't the hero" : "it names the hero under another repo's slug");
	if (gitDirOf(home.repo) !== real(home.common)) fail("its common git dir isn't its repo's");
	if (worktreeGitDir(home.path, home.common) !== real(home.gitDir)) fail("its worktree's .git doesn't lead to the recorded git dir");
	if (resolve(home.path) !== resolve(homePath(env, home.agent, agentSig(hero.id, pilot), home.slug))) fail("it isn't where katy makes this agent's worktree for this hero and pilot");
}

/**
 * An agent's own worktree by its record: `at` must be in a home katy recorded, the record must fit this hero (pinHero),
 * its branch that agent's own for this pilot, and its config (katy's `nosedive.*` keys, the route config's fingerprint,
 * read from its config files) as recorded. Returns the home and katy's own repo for it.
 */
async function agentHome(hero: Hero, at: string, pilot: string, env: NodeJS.ProcessEnv): Promise<{ home: Home; k: Katy; release: () => void }> {
	if (!existsSync(at)) throw new KatyError(`${at} is missing.`, 404, "missing");
	const where = real(at);
	const inside = (dir: string) => where === real(dir) || where.startsWith(`${real(dir)}${sep}`);
	const home = readHomes(hero).find((h) => inside(h.path));
	if (!home) {
		if (inside(hero.dir)) throw new KatyError(`${at} is in the hero's main checkout, which is katy's: an agent pushes from its own worktree (katy:agent <name> --own <repo> makes one).`, 400, "not-agent-worktree");
		throw new KatyError(`${at} isn't in an agent's own worktree (katy has no record of it in homes.json): katy:agent <name> --own <repo> makes one.`, 400, "not-agent-worktree");
	}
	onRoster(hero, home.agent);
	const mine = agentBranch(home.agent, agentSig(hero.id, pilot));
	if (home.branch !== mine) throw new KatyError(`${home.path} is recorded on ${home.branch}, but ${home.agent}'s own branch is ${mine}: katy pushes only there.`, 403, "not-own-branch");
	if (!home.url || !home.pushUrl || !home.config || !home.common || !home.gitDir) throw OLD_RECORD(home.path, home.agent);
	pinHero(hero, home, pilot, env);
	// Held until the caller releases it: the whole push or adopt runs in katy's repo with no other run on this home.
	const release = await lockHome(hero, home);
	let k: Katy;
	try {
		k = await katyRepo(hero, home);
		refuseDrift(home.path, await driftOf(k, home));
	} catch (error) {
		release();
		throw error;
	}
	return { home, k, release };
}

/** The agent branch's tip in the agent's repo, read from its ref files. */
function localTip(home: Home): string {
	const tip = readRef(home.common, `refs/heads/${home.branch}`);
	if (!tip) throw new KatyError(`katy can't read ${home.branch}'s tip from ${home.common} (a loose ref or packed-refs).`, 409, "unreadable");
	return tip;
}

/** A word quoted for a POSIX shell when it needs it. */
const shq = (s: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

/**
 * What a reviewer runs to see an agent's push: a diff in katy's own repo, of what katy fetched from origin, with katy's
 * config only (no system config, katy's global config, no replace objects) and no pager.
 */
const reviewCommand = (k: Katy, target: string, branch: string) => `GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=${shq(k.env.GIT_CONFIG_GLOBAL!)} GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1 git --no-pager --git-dir=${shq(k.dir)} diff --text --no-textconv --no-ext-diff ${shq(`origin/${target}...origin/${branch}`)}`;

// ---- the outgoing scan

/** What the scan found: never the secret or detail itself, only where (and in which commit) and what kind. */
export type Finding = { kind: "secret" | "hero-detail"; where: string; what: string; commit?: string };

/**
 * A hero or pilot detail to look for in a public repo's outgoing work: `word` ones match as whole words, any case;
 * `identity` ones (a handle, an email) name their owner by design, so a commit's author and committer may hold them.
 */
export type Detail = { what: string; text: string; word?: boolean; identity?: boolean };

/** The credential shapes, built on first use: hooks.ts and this module import each other. */
let shapes: RegExp[] | null = null;
// The JWT shape is checked by hasJwt instead: as a regex it backtracks quadratically on a line like `-eyJ-eyJ-eyJ…`.
// TODO(katy #188): once its linear `jwtSpans` is in hooks.ts, use it here in place of hasJwt.
const SHAPES = () => (shapes ??= [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, ...TOKEN_SHAPES.filter((s) => !s.source.includes("eyJ")).map((s) => new RegExp(s.source))]);

const JWT_CHAR = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;
const WORD_CHAR = (c: number) => c !== 45 && JWT_CHAR(c);

/**
 * Whether a line holds a JWT as TOKEN_SHAPES' `\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}` would
 * match, in linear time: each run of JWT characters is measured once.
 */
export function hasJwt(line: string): boolean {
	const ends = new Map<number, number>();
	const runEnd = (i: number) => {
		let e = i;
		while (e < line.length && JWT_CHAR(line.charCodeAt(e))) e++;
		return e;
	};
	const tried = new Set<number>();
	let runFrom = -1;
	let runTo = -1;
	for (let i = line.indexOf("eyJ"); i >= 0; i = line.indexOf("eyJ", i + 1)) {
		if (i > 0 && WORD_CHAR(line.charCodeAt(i - 1))) continue;
		if (!(i >= runFrom && i < runTo)) {
			runFrom = i;
			runTo = runEnd(i);
		}
		const e1 = runTo;
		if (e1 - (i + 3) < 5 || line[e1] !== "." || tried.has(e1)) continue;
		tried.add(e1);
		const e2 = ends.get(e1 + 1) ?? runEnd(e1 + 1);
		ends.set(e1 + 1, e2);
		if (e2 - (e1 + 1) < 5 || line[e2] !== ".") continue;
		if (runEnd(e2 + 1) - (e2 + 1) >= 5) return true;
	}
	return false;
}

/** Whether a line holds a secret: katy's high-confidence credential shapes, or the hero's known secrets and link tokens. */
export function hasSecret(line: string, secrets: readonly string[]): boolean {
	// Work is scanned line by line: a key block's first line is enough.
	return SHAPES().some((re) => re.test(line)) || hasJwt(line) || redact(line, secrets) !== line;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The detail a line holds, else null. */
export function detailIn(line: string, details: readonly Detail[]): Detail | null {
	for (const d of details) {
		if (d.word ? new RegExp(`(^|[^A-Za-z0-9_-])${escape(d.text)}($|[^A-Za-z0-9_-])`, "i").test(line) : line.includes(d.text)) return d;
	}
	return null;
}

/** The hero and pilot details katy can detect: its paths, host, id, and each pilot doc's handle and git email. */
export async function heroDetails(hero: Hero, pilot: string, env: NodeJS.ProcessEnv = process.env): Promise<Detail[]> {
	const out: Detail[] = [];
	const add = (what: string, text: string | null | undefined, o: { word?: boolean; identity?: boolean; min?: number } = {}) => {
		const t = (text ?? "").trim();
		if (t.length >= (o.min ?? 4) && !out.some((d) => d.text === t)) out.push({ what, text: t, ...(o.word ? { word: true } : {}), ...(o.identity ? { identity: true } : {}) });
	};
	add("the hero's checkout path", hero.dir, { min: 6 });
	add("the home directory", env.HOME || homedir(), { min: 6 });
	const host = hostname();
	if (host !== "localhost") add("the host name", host, { word: true });
	add("the hero's id", hero.id);
	add("the pilot's handle", pilot, { word: true, identity: true });
	add("the checkout's git email", await sout(hero.dir, ["config", "user.email"]), { identity: true });
	let files: string[] = [];
	try {
		files = readdirSync(join(hero.dir, "kb")).filter((f) => f.endsWith(".md"));
	} catch { /* no kb */ }
	for (const file of files) {
		let text = "";
		try {
			text = readFileSync(join(hero.dir, "kb", file), "utf8");
		} catch {
			continue;
		}
		const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
		if (!head || !/^kind:\s*pilot\s*$/m.test(head)) continue;
		add("a pilot's handle", /^name:\s*["']?([^"'\s]+)/m.exec(head)?.[1], { word: true, identity: true });
		add("a pilot's git email", /^\s+git-email:\s*["']?([^"'\s]+)/m.exec(head)?.[1], { identity: true });
	}
	return out;
}

/** Trailers that name their author by design (a DCO sign-off): their name and email may hold an identity detail. */
const AUTHOR_TRAILER = /^\s*(signed-off-by|co-authored-by):/i;

/** A sign-off trailer split into its name and email (`Name <email>`), and the rest of the line, scanned in full. */
function splitTrailer(text: string): { ident: string; rest: string } | null {
	if (!AUTHOR_TRAILER.test(text)) return null;
	const colon = text.indexOf(":");
	const lt = text.indexOf("<", colon);
	const gt = lt < 0 ? -1 : text.indexOf(">", lt);
	if (gt < 0) return null;
	return { ident: text.slice(colon + 1, gt + 1), rest: `${text.slice(0, colon + 1)} ${text.slice(gt + 1)}` };
}

/** What goes out: each commit's message, author and committer, its patch, the new blobs' bytes, and the new paths. */
export type Outgoing = {
	/** `git log -p -U0` of the commits, each commit's patch after a line `\x01<sha>`. */
	patch: string;
	/** Each commit's message: as git renders it in UTF-8, and its raw bytes when they differ (a commit may say any encoding). */
	messages: { sha: string; text: string }[];
	/** Each commit's author and committer (and a merged tag's tagger): they name their owner, so an identity detail may stand. */
	idents?: { sha: string; field: string; text: string }[];
	/** Each commit's other header lines but tree and parent (gpgsig, mergetag, encoding, any custom one): scanned in full. */
	headers?: { sha: string; field: string; text: string }[];
	blobs?: { sha: string; path: string; bytes: Buffer }[];
	paths?: string[];
};

/** The path a `diff --git` or `+++ ` header line names (`b/` dropped, a quoted name unquoted as far as it matters). */
const headerPath = (text: string) => text.replace(/^"(.*)"$/, "$1").replace(/^b\//, "");

/**
 * Scans what goes out, for a secret and, with `details`, for a hero or pilot detail: each added line of each commit's
 * patch (by file and line; `+++ ` is a header only between `diff --git` and its first `@@`), each commit message, the
 * raw bytes of every new blob (binary too), the new paths, every commit header but tree and parent, and each commit's
 * author and committer (with details).
 * A finding is reported once.
 */
export function scanOutgoing(out: Outgoing, secrets: readonly string[], details: readonly Detail[]): Finding[] {
	const found: Finding[] = [];
	const seen = new Set<string>();
	const reported = new Set<string>();
	const note = (f: Finding, file?: string) => {
		if (file !== undefined) seen.add(`${f.kind}\0${f.what}\0${file}`);
		const key = JSON.stringify(f);
		if (reported.has(key)) return;
		reported.add(key);
		found.push(f);
	};
	const check = (text: string, where: string, o: { commit?: string; file?: string; trailers?: boolean; identity?: boolean } = {}) => {
		const at = { where, ...(o.commit ? { commit: o.commit } : {}) };
		if (hasSecret(text, secrets)) return note({ kind: "secret", ...at, what: "a credential shape or a known secret" }, o.file);
		const trailer = o.trailers ? splitTrailer(text) : null;
		const d = trailer ? detailIn(trailer.ident, details.filter((x) => !x.identity)) ?? detailIn(trailer.rest, details) : detailIn(text, o.identity ? details.filter((x) => !x.identity) : details);
		if (d) note({ kind: "hero-detail", ...at, what: d.what }, o.file);
	};
	let commit = "";
	let file = "";
	let line = 0;
	let header = false;
	for (const raw of out.patch.split("\n")) {
		if (raw.startsWith("\x01")) {
			commit = raw.slice(1, 8);
			header = false;
			continue;
		}
		if (raw.startsWith("diff --git ")) {
			header = true;
			check(raw, "a file or directory name", { commit });
			// A fallback (a deletion or a binary file has no `+++ b/` line); `+++ ` below names it exactly.
			const b = [raw.indexOf(" b/"), raw.indexOf(' "b/')].filter((x) => x >= 0);
			file = headerPath(b.length ? raw.slice(Math.min(...b)).trim() : "");
			continue;
		}
		const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
		if (hunk) {
			header = false;
			line = Number(hunk[1]);
			continue;
		}
		if (header) {
			if (raw.startsWith("+++ ") || raw.startsWith("--- ") || /^(?:rename|copy) (?:from|to) /.test(raw)) check(raw, "a file or directory name", { commit });
			if (raw.startsWith("+++ ") && raw !== "+++ /dev/null") file = headerPath(raw.slice(4));
			continue;
		}
		if (!raw.startsWith("+")) continue;
		const where = `${file}:${line}`;
		line++;
		check(raw.slice(1), where, { commit, file });
	}
	for (const m of out.messages) {
		for (const text of m.text.split(/\r\n|\r|\n/)) check(text, `commit ${m.sha.slice(0, 7)} message`, { commit: m.sha.slice(0, 7), trailers: true });
	}
	for (const b of out.blobs ?? []) {
		// The raw bytes, one byte a char: a credential shape is ASCII, in a binary file too. A finding the patch had is not repeated.
		const lines = b.bytes.toString("latin1").split(/\r\n|\r|\n/);
		for (let i = 0; i < lines.length; i++) {
			const secret = hasSecret(lines[i]!, secrets);
			const d = secret ? null : detailIn(lines[i]!, details);
			if (!secret && !d) continue;
			const f: Finding = secret ? { kind: "secret", where: "", what: "a credential shape or a known secret" } : { kind: "hero-detail", where: "", what: d!.what };
			if (seen.has(`${f.kind}\0${f.what}\0${b.path}`)) continue;
			note({ ...f, where: `${b.path}:${i + 1} (blob ${b.sha.slice(0, 7)})` }, b.path);
		}
	}
	for (const p of out.paths ?? []) {
		if (hasSecret(p, secrets) || detailIn(p, details)) check(p, "a file or directory name");
	}
	for (const h of out.headers ?? []) check(h.text, `commit ${h.sha.slice(0, 7)} ${h.field} header`, { commit: h.sha.slice(0, 7) });
	for (const id of out.idents ?? []) {
		if (hasSecret(id.text, secrets) || details.length) check(id.text, `commit ${id.sha.slice(0, 7)} ${id.field}`, { commit: id.sha.slice(0, 7), identity: true });
	}
	return found;
}

/** A commit in what goes out: sha, subject and whole message (as git renders it in UTF-8). */
type Commit = { sha: string; subject: string; text: string };

/**
 * A commit object's own bytes, never re-encoded: its author and committer lines (and a merged tag's tagger), every
 * other header line but tree and parent (a continuation line under its header's name), and its message with any NUL
 * taken out (a commit that says it is UTF-16 can hide ASCII from git's rendering, and real UTF-16 from a line scan).
 */
export function rawCommit(bytes: Buffer): { idents: { field: string; text: string }[]; headers: { field: string; text: string }[]; message: string } {
	const text = bytes.toString("latin1");
	const split = text.indexOf("\n\n");
	const head = split < 0 ? text : text.slice(0, split);
	const idents: { field: string; text: string }[] = [];
	const headers: { field: string; text: string }[] = [];
	let field = "";
	for (const l of head.split("\n")) {
		const more = l.startsWith(" ");
		if (!more) field = l.slice(0, l.indexOf(" ") < 0 ? l.length : l.indexOf(" "));
		const value = more ? l.slice(1) : l.slice(field.length + 1);
		if (!more && (field === "tree" || field === "parent")) continue;
		const ident = /^(author|committer|tagger) (.*?)(?: \d+ [+-]\d{4})?$/.exec(more ? value : l);
		if (ident && (!more ? field !== "tagger" : field === "mergetag")) idents.push({ field: more ? `${field} ${ident[1]}` : ident[1]!, text: ident[2]! });
		else headers.push({ field, text: value });
	}
	return { idents, headers, message: split < 0 ? "" : text.slice(split + 2).replace(/\0/g, "") };
}

/** Everything `base..tip` sends, read from katy's repo: its commits (oldest first), each one's patch, raw message, author and committer, the new blobs and paths, and the paths it touches. */
async function outgoing(k: Katy, base: string, tip: string): Promise<{ commits: Commit[]; out: Outgoing; touched: string[] }> {
	const range = `${base}..${tip}`;
	const shas = (await kneed(k, ["rev-list", "--reverse", range])).split("\n").filter(Boolean);
	// Every object the range adds, by sha only (a name may hold a newline), and each one's type and size before any is
	// read: an object over its cap, or objects over theirs together, are refused.
	const all = (await kneed(k, ["rev-list", "--objects", "--no-object-names", range])).split("\n").filter(Boolean);
	const sizes = new Map<string, { type: string; size: number }>();
	if (all.length) {
		for (const l of (await kneed(k, ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], `${all.join("\n")}\n`)).split("\n")) {
			const [sha = "", type = "", size = "0"] = l.split(" ");
			if (sha) sizes.set(sha, { type, size: Number(size) });
		}
	}
	let meta = 0;
	for (const [sha, o] of sizes) {
		if (o.type === "commit" || o.type === "tree") meta += o.size;
		if ((o.type === "commit" && o.size > CAPS.commit) || (o.type === "tree" && o.size > CAPS.tree)) throw tooLarge(`${o.type} ${sha.slice(0, 7)} is ${o.size} bytes, over katy's ${o.type === "commit" ? CAPS.commit : CAPS.tree} byte cap on one`, { object: sha, type: o.type, size: o.size });
	}
	if (meta > CAPS.meta) throw tooLarge(`the new commits and trees come to ${meta} bytes, over katy's ${CAPS.meta} byte cap`, { total: meta });
	const commits: Commit[] = [];
	const messages: { sha: string; text: string }[] = [];
	const idents: { sha: string; field: string; text: string }[] = [];
	const headers: { sha: string; field: string; text: string }[] = [];
	for (const sha of shas) {
		const log = await kgit(k, ["log", "-1", "--no-show-signature", "--format=%B", sha]);
		if (log.code !== 0) throw new KatyError(`git log ${sha.slice(0, 7)} failed in katy's repo: ${why(log)}`, 500, "git");
		const text = log.stdout.trimEnd();
		const raw = await kgit(k, ["cat-file", "commit", sha]);
		if (raw.code !== 0) throw new KatyError(`git cat-file commit ${sha.slice(0, 7)} failed in katy's repo: ${why(raw)}`, 500, "git");
		const parsed = rawCommit(raw.bytes);
		commits.push({ sha, subject: text.split("\n")[0] ?? "", text });
		messages.push({ sha, text });
		if (parsed.message.trimEnd() !== text) messages.push({ sha, text: parsed.message });
		for (const id of parsed.idents) idents.push({ sha, ...id });
		for (const h of parsed.headers) headers.push({ sha, ...h });
	}
	// Each commit's own patch, as text whatever the attributes say: a line one commit adds and the next takes out is still seen.
	const patch = await kneed(k, ["log", "-p", "--no-show-signature", "--text", "--no-textconv", "--no-ext-diff", "--no-color", "--no-renames", "--diff-merges=first-parent", "-U0", "--format=%x01%H", range]);
	// Each commit's changed paths against its first parent, NUL-separated (`:<modes> <shas> <status>`, then the path),
	// trees too (`-t`, so an empty directory's name is seen): what it touches, and each new blob with a path it is at.
	const touched: string[] = [];
	const paths = new Set<string>();
	const blobAt = new Map<string, string>();
	let entry: string | null = null;
	for (const token of (await kneed(k, ["log", "--no-show-signature", "--format=", "--raw", "-t", "-z", "--no-abbrev", "--no-renames", "--diff-merges=first-parent", range])).split("\0")) {
		if (entry === null) {
			const t = token.replace(/^\n+/, "");
			if (t.startsWith(":")) entry = t;
			continue;
		}
		const sha = entry.split(" ")[3] ?? "";
		entry = null;
		touched.push(token);
		if (/^0+$/.test(sha)) continue;
		paths.add(token);
		if (sizes.get(sha)?.type === "blob" && !blobAt.has(sha)) blobAt.set(sha, token);
	}
	// Every new blob is scanned, binary ones too, though no first-parent diff names it.
	for (const [sha, o] of sizes) if (o.type === "blob" && !blobAt.has(sha)) blobAt.set(sha, `(blob ${sha.slice(0, 7)})`);
	const blobList = [...blobAt].map(([sha, path]) => ({ sha, path }));
	const big = blobList.filter((b) => sizes.get(b.sha)!.size > CAPS.blob);
	const total = blobList.reduce((n, b) => n + sizes.get(b.sha)!.size, 0);
	if (big.length || total > CAPS.blobs) throw tooLarge(big.length ? `${big.slice(0, 5).map((b) => b.path).join(", ")} ${big.length === 1 ? "is" : "are"} over katy's ${CAPS.blob} byte cap on one file` : `the new files come to ${total} bytes, over katy's ${CAPS.blobs} byte cap`, { files: big.map((b) => ({ path: b.path, size: sizes.get(b.sha)!.size })), total });
	const blobs: { sha: string; path: string; bytes: Buffer }[] = [];
	if (blobList.length) {
		const r = await kgit(k, ["cat-file", "--batch"], `${blobList.map((b) => b.sha).join("\n")}\n`, undefined, total + blobList.length * 128);
		if (r.code !== 0) throw new KatyError(`git cat-file --batch failed in katy's repo: ${why(r)}`, 500, "git");
		let at = 0;
		for (const b of blobList) {
			const nl = r.bytes.indexOf(0x0a, at);
			const size = Number(/ (\d+)$/.exec(r.bytes.subarray(at, nl).toString("latin1"))?.[1] ?? 0);
			blobs.push({ ...b, bytes: r.bytes.subarray(nl + 1, nl + 1 + size) });
			at = nl + 1 + size + 1;
		}
	}
	return { commits, touched: [...new Set(touched)], out: { patch, messages, idents, headers, blobs, paths: [...paths] } };
}

/** Code points HFS+ ignores in a name (git's own list), so `.git\u200cattributes` is `.gitattributes` there. */
const HFS_IGNORABLE = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;

/**
 * Whether a path is a `.gitattributes` or `.gitmodules` file as some file system would take it: its last part, any
 * case, HFS-ignorable code points out, an NTFS stream suffix and trailing dots and spaces dropped, or an NTFS short
 * name (`gitatt~1`, `gitmod~1`, and git's hashed forms).
 */
export function gitSpecial(path: string): "attributes" | "modules" | null {
	const name = basename(path).replace(HFS_IGNORABLE, "").toLowerCase().replace(/:.*$/, "").replace(/[. ]+$/, "");
	if (name === ".gitattributes" || /^(?:gitatt|gi7d29)~/.test(name)) return "attributes";
	if (name === ".gitmodules" || /^(?:gitmod|gi7eba)~/.test(name)) return "modules";
	return null;
}

/**
 * Refuses what must not go out from an agent's work: a `.gitattributes` change (it decides how git filters, diffs and
 * merges, so the pilot makes it), a `.gitmodules` change (it names repos and URLs git may fetch and run config from),
 * a `crud:` subject (the hero's pre-push hook refuses those; katy runs no hook, so it checks them itself), a secret,
 * and on a public repo a hero or pilot detail. Returns the commits.
 */
async function checkOutgoing(hero: Hero, k: Katy, home: Home, base: string, tip: string, pilot: string, env: NodeJS.ProcessEnv, verb: string): Promise<Commit[]> {
	const { commits, out, touched } = await outgoing(k, base, tip);
	const attributes = [...new Set(touched.filter((p) => gitSpecial(p) === "attributes"))];
	if (attributes.length) throw new KatyRefusal(`Refused: ${home.branch} changes ${attributes.join(", ")}, which decides how git filters, diffs and merges what katy reviews: the pilot makes that change; nothing was ${verb}.`, { attributes }, "attributes");
	const modules = [...new Set(touched.filter((p) => gitSpecial(p) === "modules"))];
	if (modules.length) throw new KatyRefusal(`Refused: ${home.branch} changes ${modules.join(", ")}, which names the repos git fetches as submodules (and whose config then runs): the pilot makes that change; nothing was ${verb}.`, { gitmodules: modules }, "gitmodules");
	const crud = commits.filter((c) => /^crud:/.test(c.subject));
	if (crud.length) throw new KatyRefusal(`Refused: ${crud.map((c) => c.sha.slice(0, 7)).join(", ")} ${crud.length === 1 ? "has a crud: subject" : "have crud: subjects"}, which the hero's pre-push hook blocks: rewrite ${crud.length === 1 ? "it" : "them"} as feat(<name>): <commit-gist>; nothing was ${verb}.`, { commits: crud.map((c) => ({ sha: c.sha, subject: c.subject })) }, "crud-subject");
	const details = home.public ? await heroDetails(hero, pilot, env) : [];
	const findings = scanOutgoing(out, secretsOf(hero), details);
	const secrets = findings.filter((f) => f.kind === "secret");
	if (secrets.length) throw new KatyRefusal(`Refused: what ${home.agent} would push holds ${secrets.length === 1 ? "a secret" : `${secrets.length} secrets`} (${secrets.slice(0, 5).map((f) => f.where).join(", ")}). Take ${secrets.length === 1 ? "it" : "them"} out of the commits (amend or rebase), then push again; nothing was ${verb}.`, { findings: secrets }, "secret");
	if (findings.length) throw new KatyRefusal(`Refused: ${home.path} goes to a public repo, and what ${home.agent} would push names the hero or its pilot (${findings.slice(0, 5).map((f) => `${f.what} at ${f.where}`).join(", ")}). Take it out (amend or rebase), then push again; nothing was ${verb}.`, { findings }, "hero-detail");
	return commits;
}

/**
 * Pushes from katy's repo to the recorded URL: an explicit refspec, a lease on the sha katy read with ls-remote (none:
 * the branch must not exist), no hooks, tags or submodules.
 */
const pushTo = (k: Katy, url: string, sha: string, branch: string, expect: string | null) => kgit(k, ["-c", "pack.useBitmaps=false", "push", "--porcelain", "--no-verify", "--no-follow-tags", "--no-recurse-submodules", `--force-with-lease=refs/heads/${branch}:${expect ?? ""}`, url, `${sha}:refs/heads/${branch}`]);

// ---- katy:agent-push

/**
 * Pushes an agent's own branch to origin, and only there: checked (a home katy recorded, its config as recorded, on
 * the roster, its own branch for this pilot, its HEAD on it), its commits copied into katy's own repo and scanned there
 * (each commit's patch, message and new blobs for secrets; on a public repo, hero details there and in paths and
 * authors), then pushed from katy's repo to the recorded URL with a lease (a force allowed there only) and an explicit
 * refspec, and logged. What it pushes is the branch's committed tip: katy never looks at the work tree.
 */
export async function agentPush(hero: Hero, o: { worktree: string; pilot: string; env: NodeJS.ProcessEnv; now?: Date }) {
	const { home, k, release } = await agentHome(hero, o.worktree, o.pilot, o.env);
	try {
		const head = readHead(home.gitDir);
		if (head !== `refs/heads/${home.branch}`) throw new KatyError(`${home.path} is on ${head?.replace(/^refs\/heads\//, "") ?? "a detached HEAD"}, not ${home.branch}: switch back to push.`, 409, "wrong-branch");
		const tip = localTip(home);
		const remote = await remoteTips(k, home.url, [home.target, home.branch]);
		refuseTarget(remote.trunk, home.target);
		const targetTip = remote.tips.get(home.target);
		if (!targetTip) throw new KatyError(`origin has no branch ${home.target} (this worktree's target).`, 404, "no-target");
		const old = remote.tips.get(home.branch) ?? null;
		await fetchTips(k, home.url, remote.tips, old ? [] : [home.branch]);
		await importObjects(k, home, tip, [targetTip, ...(old ? [old] : [])]);
		if (home.adopted && home.adopted !== tip && !(await isAncestor(k, home.adopted, tip))) throw new KatyRefusal(`${home.branch} doesn't start from ${home.adopted.slice(0, 7)}, where katy:adopt left it: in ${home.path}, git fetch origin ${home.branch}, then git reset --keep FETCH_HEAD (or rebase new work onto it), and push again.`, { adopted: home.adopted, tip }, "reset-pending");
		const base = await kout(k, ["merge-base", targetTip, tip]);
		if (!base) throw new KatyError(`${home.branch} shares no history with ${home.target}.`, 409, "unrelated");
		const commits = await checkOutgoing(hero, k, home, base, tip, o.pilot, o.env, "pushed");
		const forced = Boolean(old && !(await isAncestor(k, old, tip)));
		const at = (o.now ?? new Date()).toISOString();
		const answer = { agent: home.agent, worktree: home.path, branch: home.branch, target: home.target, old, new: tip, commits: commits.length, review: reviewCommand(k, home.target, home.branch) };
		if (old === tip) return { ...answer, pushed: false, forced: false };
		const r = await pushTo(k, home.pushUrl, tip, home.branch, old);
		if (r.code !== 0) throw new KatyRefusal(`git push to ${home.branch} failed: ${why(r)}${lockIn(r.stderr)}`, { stderr: r.stderr.trim().split("\n").slice(-5), failure: pushFailure(r.stderr) }, "push-failed");
		await kgit(k, ["update-ref", `refs/remotes/origin/${home.branch}`, tip]);
		logEvent(hero, { event: "agent-push", at, agent: home.agent, repo: home.pushUrl, worktree: home.path, branch: home.branch, target: home.target, old, new: tip, forced, commits: commits.length });
		return { ...answer, pushed: true, forced };
	} finally {
		release();
	}
}

// ---- katy:adopt

/** The commit message adopt writes: one commit's own; several commits' first subject, each subject, their sign-offs. */
export function adoptMessage(commits: { sha: string; subject: string; text: string }[], branch: string, reviewed: string): string {
	const trailer = `Adopted-from: ${branch} ${reviewed}`;
	if (commits.length === 1) return `${commits[0]!.text}\n\n${trailer}\n`;
	const signoffs = [...new Set(commits.flatMap((c) => c.text.split("\n").filter((l) => /^signed-off-by:/i.test(l.trim())).map((l) => l.trim())))];
	return `${commits[0]!.subject}\n\n${commits.map((c) => `- ${c.subject}`).join("\n")}\n\n${[...signoffs, trailer].join("\n")}\n`;
}

/** The pilot's git identity as the repo's main checkout has it, for the squash commit katy writes. */
async function identity(main: string): Promise<Record<string, string>> {
	const name = await sout(main, ["config", "user.name"]);
	const email = await sout(main, ["config", "user.email"]);
	if (!name || !email) throw new KatyError(`${main} has no user.name or user.email: the pilot sets them, and adopt commits as them.`, 409, "no-identity");
	return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

/**
 * Brings an agent's reviewed branch into its recorded target, all in katy's own repo from what origin has: refuses a
 * home whose config disagrees with its record, the trunk, an effort's branch other than the current effort's, a
 * branch that moved since the review, a home whose branch has commits katy hasn't seen, and what agent-push refuses;
 * squashes it into one commit on the target (or fast-forwards with `ff`), pushes the recorded target to the recorded
 * URL with a lease on the target tip it scanned against, then moves the recorded agent branch to the new tip (leased on
 * the reviewed sha) and records that the agent's branch must start from it. Logs it.
 */
export async function adopt(hero: Hero, o: { agent: string; repo?: string | null; reviewed: string; ff?: boolean; dryRun?: boolean; effortBranch?: string | null; pilot: string; env: NodeJS.ProcessEnv; cwd: string; now?: Date }) {
	const name = o.agent.trim().toLowerCase();
	onRoster(hero, name);
	const repo = await repoOf(hero, o.repo, o.cwd);
	const recorded = homesOf(hero, name).find((h) => resolve(h.repo) === resolve(repo.main));
	if (!recorded || !existsSync(recorded.path)) throw new KatyError(`${name} has no own worktree in ${repo.main}: katy:agent ${name} --own ${repo.hero ? "hero" : repo.main} makes one.`, 404, "no-home");
	const { home, k, release } = await agentHome(hero, recorded.path, o.pilot, o.env);
	try {
		if (home.agent !== name) throw new KatyError(`${home.path} is ${home.agent}'s, not ${name}'s.`, 409, "no-home");
		const { branch, target } = home;
		const remote = await remoteTips(k, home.url, [target, branch]);
		refuseTarget(remote.trunk, target, o.effortBranch === undefined ? undefined : o.effortBranch);
		if (!o.reviewed || o.reviewed.startsWith("-")) throw new KatyError("Give --reviewed <sha>: the agent branch's tip you reviewed.", 400, "invalid");
		const tip = remote.tips.get(branch);
		if (!tip) throw new KatyError(`origin has no ${branch}: ${name} hasn't pushed (katy:agent-push).`, 404, "missing");
		const from = remote.tips.get(target);
		if (!from) throw new KatyError(`origin has no branch ${target}.`, 404, "no-target");
		await fetchTips(k, home.url, remote.tips);
		const reviewed = await kout(k, ["rev-parse", "--verify", "--quiet", `${o.reviewed}^{commit}`]);
		if (!reviewed) throw new KatyError(`${o.reviewed} isn't a commit katy has fetched.`, 400, "invalid");
		if (reviewed !== tip) throw new KatyRefusal(`${branch} is at ${tip.slice(0, 7)} on origin, not ${reviewed.slice(0, 7)}, the tip you reviewed: review again (${reviewCommand(k, target, branch)}).`, { tip, reviewed }, "moved");
		const homeTip = readRef(home.common, `refs/heads/${branch}`);
		if (homeTip !== tip) throw new KatyRefusal(`${name}'s branch in ${home.path} is at ${homeTip?.slice(0, 7) ?? "nothing katy can read"}, not ${tip.slice(0, 7)}: it has commits you haven't reviewed; adopt when its job is done and pushed.`, { head: homeTip, tip }, "home-moved");
		const base = await kout(k, ["merge-base", from, tip]);
		if (!base) throw new KatyError(`${branch} shares no history with ${target}.`, 409, "unrelated");
		if (base === tip) throw new KatyError(`${branch} has nothing ${target} lacks.`, 409, "nothing");
		const commits = await checkOutgoing(hero, k, home, base, tip, o.pilot, o.env, "adopted");
		if (!commits.length) throw new KatyError(`${branch} has nothing ${target} lacks.`, 409, "nothing");
		const fastForward = await isAncestor(k, from, tip);
		const mode = o.ff ? "ff" : "squash";
		if (o.ff && !fastForward) throw new KatyError(`${target} moved on since ${name} started (${from.slice(0, 7)} isn't in ${branch}): adopt without --ff to squash it on top.`, 409, "not-ff");
		let tree: string;
		if (fastForward) tree = await kneed(k, ["rev-parse", `${tip}^{tree}`]);
		else {
			const m = await kgit(k, ["merge-tree", "--write-tree", "--no-messages", from, tip]);
			if (m.code !== 0) throw new KatyRefusal(`${branch} conflicts with ${target} as it is now: have ${name} rebase onto origin/${target} and push again.`, { conflicts: m.stdout.trim().split("\n").slice(1, 21) }, "conflict");
			tree = m.stdout.trim().split("\n")[0]!;
		}
		if (mode === "squash" && tree === (await kneed(k, ["rev-parse", `${from}^{tree}`]))) throw new KatyError(`${branch} changes nothing ${target} doesn't already have.`, 409, "nothing");
		const message = adoptMessage(commits, branch, tip);
		const plan = { agent: name, repo: home.pushUrl, branch, target, mode, from, reviewed: tip, commits: commits.map((c) => ({ sha: c.sha, subject: c.subject })) };
		if (o.dryRun) return { ...plan, dryRun: true, message: mode === "squash" ? message : null };
		const to = mode === "ff" ? tip : await kneed(k, ["commit-tree", tree, "-p", from, "-F", "-"], message, await identity(repo.main));
		// The recorded target, at the recorded URL, leased on the tip katy scanned against: origin must be exactly there.
		const r = await pushTo(k, home.pushUrl, to, target, from);
		if (r.code !== 0) throw new KatyRefusal(`git push to ${target} failed: ${why(r)}${lockIn(r.stderr)}; nothing was adopted.`, { stderr: r.stderr.trim().split("\n").slice(-5), failure: pushFailure(r.stderr) }, "push-failed");
		await kgit(k, ["update-ref", `refs/remotes/origin/${target}`, to]);
		// The agent branch starts the next job from what was adopted: on origin (leased on the reviewed tip) now; in the
		// agent's worktree when the agent resets to it (katy runs no git there), which agent-push checks for.
		let reset: { done: boolean; worktree?: string; error?: string } = { done: true };
		if (to !== tip) {
			const p = await pushTo(k, home.pushUrl, to, branch, tip);
			if (p.code === 0) {
				await kgit(k, ["update-ref", `refs/remotes/origin/${branch}`, to]);
				writeHomes(hero, readHomes(hero).map((h) => (resolve(h.path) === resolve(home.path) ? { ...h, adopted: to } : h)));
				reset = { done: true, worktree: `git -C ${home.path} fetch origin ${branch} && git -C ${home.path} reset --keep FETCH_HEAD` };
			} else reset = { done: false, error: why(p) };
		}
		// A local branch that records to the target (the main checkout's effort branch), or is named like it, left behind.
		let local: string | null = null;
		for (const [b, ref] of await recordTargets(repo.main)) {
			if (b !== target && ref !== `refs/heads/${target}`) continue;
			const at = await sout(repo.main, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]);
			if (at && at !== to && (await isAncestor(k, at, to))) local = `git merge --ff-only origin/${target} (on ${b}, ${at.slice(0, 7)} behind ${to.slice(0, 7)}; fetch first)`;
		}
		const at = (o.now ?? new Date()).toISOString();
		logEvent(hero, { event: "adopt", at, ...plan, to });
		return { ...plan, to, pushed: true, reset, local };
	} finally {
		release();
	}
}
