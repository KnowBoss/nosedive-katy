import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { remotesOf } from "./approved-models.ts";
import { KatyError } from "./channel.ts";
import { git as gitRun, parseWorktreeList, trunkOf, why } from "./gitx.ts";
import { nosediveHome, type Hero } from "./hero.ts";
import { shellQuote } from "./hooks.ts";
import { parseOrigin, providerFor, type BranchPr, type PrProvider, type Runner } from "./pr.ts";
import { assignments } from "./roster.ts";
import { katySetting } from "./team.ts";

/**
 * `katy:worktrees --audit` (issue 219): which of the worktrees and clones agents leave behind are safe to delete. It only
 * reads: no fetch, push, delete or config write, and git runs with GIT_OPTIONAL_LOCKS=0 so a status never refreshes an
 * index. Deleting stays a separate step the pilot approves; this only says what each entry is and what removes it.
 */

/**
 * `hero`: a worktree of the hero; `clone`: a standalone clone (its own git dir); `cache`: a worktree of a bare cache repo
 * (`~/.nosedive/cache/...git`), removed through it; `worktree`: a worktree of another clone, removed through that clone;
 * `other`: a directory that is no git work tree; `file`: a loose file.
 */
export type EntryKind = "hero" | "clone" | "cache" | "worktree" | "other" | "file";
export type Verdict = "SAFE" | "KEEP" | "CHECK";
export type UnpushedCommit = { sha: string; subject: string; upstream: boolean; localOnly: boolean };
export type AuditPr = { state: "open" | "merged" | "closed" | "none" | "unknown" | "n/a"; id?: string; url?: string; target?: string; head?: string; via?: string; beyond?: number; hint?: string };
/**
 * Where an entry's work stands: `merged` (its PR merged, or every commit of it on the trunk as last fetched),
 * `superseded` (its PR closed unmerged, its PR's head moved past this copy, or its upstream moved on past it), `pushed`
 * (all of it on a remote, but neither of those: this copy may be the work's latest), `unpushed` (commits no remote has),
 * or null (no git work tree, a loose file, a gone worktree, or a read that failed).
 */
export type Landed = "merged" | "superseded" | "pushed" | "unpushed" | null;
export type AuditRow = {
	entry: string; path: string; kind: EntryKind; owner: string | null; gone: boolean;
	repo: string | null; branch: string | null; head: string | null; trunk: string | null;
	upstream: string | null; ahead: number | null; behind: number | null; upstreamGone: boolean;
	dirty: { staged: number; modified: number; untracked: number; conflicts: number } | null;
	inProgress: "rebase" | "merge" | "cherry-pick" | "revert" | "bisect" | "sequencer" | null;
	/** The branch a rebase in progress rebases (HEAD is detached meanwhile). */
	rebasing: string | null;
	/** Ignored paths that may hold work (`.env`, notes a global ignore hides); known build dirs left out. */
	ignored: string[];
	/** A standalone clone's stashes. */
	stashes: number;
	/** A clone with submodules (`.git/modules`), whose own commits this audit doesn't read. */
	submodules: boolean;
	/** The git reads that failed: a row with any can't be called clean. */
	unreadable: string[];
	/** Its last activity (ISO): HEAD's commit, HEAD, index and reflog changes, and changed, untracked or ignored files. */
	activeAt: string | null;
	unpushed: UnpushedCommit[];
	/** Whether every commit of HEAD is on the trunk's remote ref as last fetched (patch-equivalents count); null with no such ref. */
	inTrunk: boolean | null;
	pr: AuditPr;
	/** Where its work stands, and the evidence: `landedBy`. */
	landed: Landed;
	landedBy: string | null;
	agent: string | null;
	backs: string[];
	belongsTo: string | null;
	verdict: Verdict; reason: string; remove: string | null;
};
export type Audit = {
	totals: { entries: number; dirs: number; files: number; safe: number; keep: number; check: number };
	caveat: string; rows: AuditRow[]; removal: string[]; markdown: string;
};

export const AUDIT_CAVEAT = "Unpushed counts are only as fresh as each repo's last fetch: the audit fetches nothing.";

/** nosedive's own bookkeeping commits: local records that are never pushed. */
export const BOOKKEEPING = /^(pass|seed|jump|land|pack|bail|crud)(\([^)]*\))?:/;

/** Touched within this long, an entry may still be someone's: CHECK, "recently active" (an agent not registered yet). */
export const RECENT_MS = 60 * 60_000;

/** Ignored directories that hold only what a build or install makes again. */
export const BUILD_DIRS = new Set(["node_modules", "dist", "build", ".next", "coverage", ".turbo", "target"]);

// No optional locks (a status never refreshes an index), and no lazy fetch from a partial clone's promisor remote.
const RO = { GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" };
const g = (dir: string, args: string[]) => gitRun(dir, args, undefined, RO);
const o1 = async (dir: string, args: string[]) => {
	const r = await g(dir, args);
	return r.code === 0 ? r.stdout.trim() : null;
};

const real = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Every directory and loose file under `dir`, by name. */
function listDir(dir: string): { dirs: string[]; files: string[] } {
	try {
		const dirs: string[] = [];
		const files: string[] = [];
		for (const each of readdirSync(dir).sort()) {
			let isDir = false;
			try {
				isDir = statSync(join(dir, each)).isDirectory();
			} catch { /* a dangling link: a loose file */ }
			(isDir ? dirs : files).push(each);
		}
		return { dirs, files };
	} catch {
		return { dirs: [], files: [] };
	}
}

/** `git status --porcelain` counts: staged, modified (in the work tree), untracked and conflicted paths. */
export function statusCounts(porcelain: string): { staged: number; modified: number; untracked: number; conflicts: number } {
	const out = { staged: 0, modified: 0, untracked: 0, conflicts: 0 };
	const parts = porcelain.split("\0");
	for (let i = 0; i < parts.length; i++) {
		const entry = parts[i]!;
		if (entry.length < 4) continue;
		const x = entry[0]!;
		const y = entry[1]!;
		// A rename or copy is followed by its old path: skip it.
		if (x === "R" || x === "C") i++;
		if (x === "!") continue;
		if (x === "?") out.untracked++;
		else if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) out.conflicts++;
		else {
			if (x !== " ") out.staged++;
			if (y !== " ") out.modified++;
		}
	}
	return out;
}

/** The paths `git status -z` names: each entry's own (a rename's old path skipped), ignored ones (`!!`) apart. */
export function statusPaths(porcelain: string): { changed: string[]; ignored: string[] } {
	const out = { changed: [] as string[], ignored: [] as string[] };
	const parts = porcelain.split("\0");
	for (let i = 0; i < parts.length; i++) {
		const entry = parts[i]!;
		if (entry.length < 4) continue;
		if (entry[0] === "R" || entry[0] === "C") i++;
		(entry.startsWith("!!") ? out.ignored : out.changed).push(entry.slice(3));
	}
	return out;
}

/** Ignored paths that may hold work: any with no known build dir among its parts. */
export function ignoredWork(paths: readonly string[]): string[] {
	return paths.filter((p) => !p.split("/").some((part) => BUILD_DIRS.has(part)));
}

/** What a repo's origin is called in a row: the hosted repo's name, else the URL's last part. */
function repoName(url: string | null): string | null {
	if (!url) return null;
	const o = parseOrigin(url);
	if (o) return o.repo;
	return basename(url.replace(/\/+$/, "")).replace(/\.git$/, "") || url;
}

type Inspected = Omit<AuditRow, "pr" | "landed" | "landedBy" | "agent" | "backs" | "belongsTo" | "verdict" | "reason" | "remove"> & { urls: string[]; sha: string | null; carriers: string[] };
type Draft = Omit<AuditRow, "verdict" | "reason" | "remove">;

/** One directory, read from git: what kind of checkout it is, its branch, changes and unpushed commits. */
async function inspect(entry: string, path: string, heroCommon: string, heroDir: string): Promise<Inspected> {
	const base: Inspected = { entry, path, kind: "other", owner: null, gone: false, repo: null, branch: null, head: null, trunk: null, upstream: null, ahead: null, behind: null, upstreamGone: false, dirty: null, inProgress: null, rebasing: null, ignored: [], stashes: 0, submodules: false, unreadable: [], activeAt: null, unpushed: [], inTrunk: null, urls: [], sha: null, carriers: [] };
	if (!existsSync(path)) return { ...base, kind: "hero", owner: heroDir, gone: true, repo: "hero" };
	const top = await o1(path, ["rev-parse", "--show-toplevel"]);
	if (!top || real(top) !== real(path)) return { ...base, activeAt: newestUnder(path) };
	const gitDir = await o1(path, ["rev-parse", "--absolute-git-dir"]);
	const common = await o1(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (!gitDir || !common) return { ...base, activeAt: newestUnder(path), unreadable: ["its git dir"] };
	const unreadable: string[] = [];
	/** A read that must succeed: its failure is noted, so the row is CHECK, never clean. */
	const must = async (what: string, args: string[]) => {
		const r = await g(path, args);
		if (r.code !== 0) unreadable.push(`${what} (${why(r)})`);
		return r.code === 0 ? r.stdout : null;
	};
	let kind: EntryKind;
	let owner: string | null = null;
	if (real(common) === heroCommon) {
		kind = "hero";
		owner = heroDir;
	} else if (real(gitDir) === real(common)) kind = "clone";
	else if (basename(common) === ".git" && existsSync(dirname(common))) {
		// The `.git` of another clone: removed through that clone, which must outlive it.
		kind = "worktree";
		owner = dirname(common);
	} else {
		// A git dir of its own (`~/.nosedive/cache/...git`, bare or not): removed through it.
		kind = "cache";
		owner = common;
	}
	const branch = await o1(path, ["symbolic-ref", "-q", "--short", "HEAD"]);
	const head = await o1(path, ["rev-parse", "-q", "--verify", "--short", "HEAD"]);
	const trunk = await trunkOf(path);
	let upstream: string | null = null;
	let ahead: number | null = null;
	let behind: number | null = null;
	let upstreamGone = false;
	if (branch) {
		const line = ((await must("its upstream", ["for-each-ref", "--format=%(upstream:short)%00%(upstream:track)", `refs/heads/${branch}`])) ?? "").trim();
		const [up, track] = line.split("\0") as [string, string | undefined];
		upstream = up || null;
		upstreamGone = /\[gone\]/.test(track ?? "");
		if (upstream && !upstreamGone) {
			ahead = Number(/ahead (\d+)/.exec(track ?? "")?.[1] ?? 0);
			behind = Number(/behind (\d+)/.exec(track ?? "")?.[1] ?? 0);
		}
	}
	// Ignored files too: a `.env`, or notes a global ignore hides, are work a removal would lose.
	const status = (await must("its status", ["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignored=matching"])) ?? "";
	const counts = statusCounts(status);
	const dirty = counts.staged + counts.modified + counts.untracked + counts.conflicts > 0 ? counts : null;
	const paths = statusPaths(status);
	const ignored = ignoredWork(paths.ignored);
	const has = (name: string) => existsSync(join(gitDir, name));
	const inProgress = has("rebase-merge") || has("rebase-apply") ? "rebase" : has("MERGE_HEAD") ? "merge" : has("CHERRY_PICK_HEAD") ? "cherry-pick" : has("REVERT_HEAD") ? "revert" : has("BISECT_LOG") ? "bisect" : has("sequencer") ? "sequencer" : null;
	// A stash lives in the clone's own refs (a worktree's is its owner's): a standalone clone's would go with it.
	const stashes = kind === "clone" ? ((await must("its stashes", ["stash", "list", "--format=%H"])) ?? "").split("\n").filter(Boolean).length : 0;
	const submodules = kind === "clone" && existsSync(join(common, "modules"));
	const headTime = head ? Number((await must("its HEAD's time", ["log", "-1", "--format=%ct", "HEAD"]))?.trim()) * 1000 : NaN;
	const activeAt = latest([headTime, ...["HEAD", "index", join("logs", "HEAD")].map((f) => mtimeOf(join(gitDir, f))), ...[...paths.changed, ...ignored].slice(0, ACTIVITY_FILES).map((p) => mtimeOf(join(path, p)))]);
	// A rebase detaches HEAD: the branch it rebases is in its head-name.
	let rebasing: string | null = null;
	for (const dir of inProgress === "rebase" ? ["rebase-merge", "rebase-apply"] : []) {
		const file = join(gitDir, dir, "head-name");
		if (!rebasing && existsSync(file)) rebasing = readFileSync(file, "utf8").trim().replace(/^refs\/heads\//, "") || null;
	}
	const trunkRef = (await o1(path, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${trunk}`])) ? `refs/remotes/origin/${trunk}` : null;
	const unpushed = head ? await unpushedOf(path, kind, branch, upstream && !upstreamGone ? upstream : null, trunkRef, must) : [];
	const sha = head ? await o1(path, ["rev-parse", "-q", "--verify", "HEAD"]) : null;
	// Every commit of HEAD's already on the trunk (a merge, or a rebase or squash landing the same patches)? Null when unsure.
	const beyond = head && trunkRef ? await o1(path, ["rev-list", "--count", "--cherry-pick", "--right-only", "--no-merges", `${trunkRef}...HEAD`]) : null;
	const inTrunk = beyond === null ? null : Number(beyond) === 0;
	// A branch with no live upstream (a PR checked out under a local name, `pr32`): the origin branches whose tip is its HEAD,
	// as last fetched, whose PR is its own. Only the exact tip: a branch that merely contains HEAD is other work, its PR
	// another's.
	const carriers = branch && branch !== trunk && (!upstream || upstreamGone) && head
		? ((await o1(path, ["for-each-ref", "--points-at", "HEAD", "--format=%(refname:short)", "refs/remotes/origin/"])) ?? "").split("\n").map((r) => r.trim()).filter((r) => r && r !== "origin/HEAD" && r !== "origin" && r !== `origin/${trunk}`).slice(0, 3)
		: [];
	const urls = remotesOf(null, path);
	return { ...base, kind, owner, repo: kind === "hero" ? "hero" : repoName(urls[0] ?? null), branch, head, trunk, upstream, ahead, behind, upstreamGone, dirty, inProgress, rebasing, ignored, stashes, submodules, unreadable, activeAt, unpushed, inTrunk, urls, sha, carriers };
}

/** At most this many changed files' mtimes are read for an entry's activity. */
const ACTIVITY_FILES = 200;

/** A path's mtime (ms), NaN when it can't be read. */
function mtimeOf(path: string): number {
	try {
		return statSync(path).mtimeMs;
	} catch {
		return NaN;
	}
}

/** The latest of some times (ms), as ISO; null with none. */
function latest(times: number[]): string | null {
	const ok = times.filter((t) => Number.isFinite(t) && t > 0);
	return ok.length ? new Date(Math.max(...ok)).toISOString() : null;
}

/** The newest mtime under a directory that is no work tree (or of a loose file), a few levels down, at most 500 paths. */
function newestUnder(path: string): string | null {
	const times: number[] = [];
	const walk = (p: string, depth: number) => {
		if (times.length >= 500) return;
		times.push(mtimeOf(p));
		let names: string[] = [];
		try {
			if (depth > 0 && statSync(p).isDirectory()) names = readdirSync(p);
		} catch { /* unreadable: its own time stands */ }
		for (const name of names) walk(join(p, name), depth - 1);
	};
	walk(path, 3);
	return latest(times);
}

/**
 * Commits no remote ref has, as last fetched. A worktree shares its ref store (the hero's, a cache's, a clone's), so only
 * its own `HEAD --not --remotes`; a standalone clone's every branch and its HEAD. Each is marked `upstream` when a
 * patch-equivalent commit is on its branch's upstream or the trunk (`--cherry-mark`, as `git cherry`), and `localOnly`
 * when it is nosedive's bookkeeping, which is never pushed.
 */
async function unpushedOf(path: string, kind: EntryKind, branch: string | null, upstream: string | null, trunkRef: string | null, must: (what: string, args: string[]) => Promise<string | null>): Promise<UnpushedCommit[]> {
	const revs = kind === "clone" ? ["HEAD", "--branches"] : ["HEAD"];
	const log = (await must("its unpushed commits", ["log", "--format=%H%x00%s", ...revs, "--not", "--remotes"]))?.trim();
	if (!log) return [];
	const commits = log.split("\n").filter(Boolean).map((line) => {
		const [sha, subject] = line.split("\0") as [string, string];
		return { sha, subject: subject ?? "", upstream: false, localOnly: BOOKKEEPING.test(subject ?? "") };
	});
	// The tips that carry them: HEAD, and in a clone each branch with commits of its own.
	const tips: { tip: string; upstream: string | null }[] = [{ tip: "HEAD", upstream }];
	if (kind === "clone") {
		const refs = (await must("its branches", ["for-each-ref", "--format=%(refname:short)%00%(upstream:short)%00%(upstream:track)", "refs/heads/"])) ?? "";
		for (const line of refs.split("\n").filter(Boolean)) {
			const [name, up, track] = line.split("\0") as [string, string, string];
			if (name === branch) continue;
			const n = Number((await must(`branch ${name}`, ["rev-list", "--count", `refs/heads/${name}`, "--not", "--remotes"]))?.trim());
			if (n > 0) tips.push({ tip: `refs/heads/${name}`, upstream: up && !/\[gone\]/.test(track ?? "") ? up : null });
		}
	}
	const equivalent = new Set<string>();
	for (const { tip, upstream: up } of tips) {
		for (const against of new Set([up, trunkRef].filter((each): each is string => Boolean(each)))) {
			const marks = await must(`its commits against ${against}`, ["rev-list", "--cherry-mark", "--right-only", "--no-merges", `${against}...${tip}`]);
			for (const line of (marks ?? "").split("\n")) if (line.startsWith("=")) equivalent.add(line.slice(1).trim());
		}
	}
	return commits.map((c) => ({ ...c, sha: c.sha.slice(0, 12), upstream: equivalent.has(c.sha) }));
}

/** The PR provider for an entry: the hero's (its pr-provider setting honoured), else the first hosted origin a CLI reaches. */
function providerOf(hero: Hero, row: Inspected, opts: { env: NodeJS.ProcessEnv; run?: Runner; heroOrigin: string[] }): { provider: PrProvider } | { provider: null; hint: string } {
	const urls = row.kind === "hero" ? opts.heroOrigin : row.urls;
	const override = row.kind === "hero" ? opts.env.KATY_PR_PROVIDER || katySetting(hero, "pr-provider") : null;
	let hint = "no origin remote";
	for (const url of urls) {
		const chosen = providerFor(url, { override, ...(opts.run ? { run: opts.run } : {}) });
		if (chosen.provider) return chosen;
		hint = chosen.hint;
	}
	return { provider: null, hint };
}

/** The PR a row's branch has (any state, any target), or n/a on the trunk or a detached head. */
async function prOf(row: Inspected, provider: () => { provider: PrProvider } | { provider: null; hint: string }, cache: Map<string, Promise<BranchPr>>): Promise<AuditPr> {
	const branch = row.branch ?? row.rebasing;
	if (row.kind === "other" || row.gone || !branch || branch === row.trunk) return { state: "n/a" };
	const chosen = provider();
	if (!chosen.provider) return { state: "unknown", hint: chosen.hint };
	const p = chosen.provider;
	const lookup = (name: string) => {
		const key = `${p.name}:${JSON.stringify(p.origin)}:${name}`;
		if (!cache.has(key)) cache.set(key, p.byBranch(name));
		return cache.get(key)!;
	};
	const found = (got: Extract<BranchPr, { status: "found" }>, via?: string): AuditPr => ({ state: got.state, id: got.id, url: got.url, target: got.target, ...(got.head ? { head: got.head } : {}), ...(via ? { via } : {}) });
	const got = await lookup(branch);
	if (got.status === "unknown") return { state: "unknown", hint: got.hint };
	if (got.status === "found") return found(got);
	// None by its own name: the PR of an origin branch whose tip is its HEAD, a copy checked out under another name. A
	// lookup that fails leaves it unknown, never none.
	let failed: string | null = null;
	for (const carrier of row.carriers) {
		const other = await lookup(carrier.replace(/^origin\//, ""));
		if (other.status === "found") return found(other, carrier);
		if (other.status === "unknown") failed ??= other.hint;
	}
	return failed ? { state: "unknown", hint: failed } : { state: "none" };
}

/**
 * How many of HEAD's commits the PR's head lacks (patch-equivalents counting, so a rebased PR still covers its older
 * copy): 0 when the PR holds all of this copy's work; null when the PR's head isn't in this repo (fetched before it moved).
 */
async function beyondPr(path: string, prHead: string): Promise<number | null> {
	const n = await o1(path, ["rev-list", "--count", "--cherry-pick", "--right-only", "--no-merges", `${prHead}...HEAD`]);
	return n === null || !/^\d+$/.test(n) ? null : Number(n);
}

/**
 * A second look where the branch comparison is inconclusive (issue 282): a clean copy whose work reads as merely pushed
 * or unpushed, with no open PR, may sit exactly at a merged PR's head, pushed under another branch name (or under its
 * own, since deleted). Its PR by name says so when that PR's head is HEAD; otherwise one lookup by HEAD's sha on its
 * origin (gh only, cached per run, a short timeout; an origin whose lookup couldn't answer is asked no more this run).
 * Found, the PR is its PR and HEAD's own commits are on the remote, so they count as upstream. Not found, offline or
 * without gh: null, and the row stays as it was. Never when another branch of a clone holds commits HEAD lacks, which
 * the PR doesn't cover.
 */
async function mergedAtHead(row: Inspected, pr: AuditPr, landed: Landed, provider: () => { provider: PrProvider } | { provider: null; hint: string }, lookups: { byHead: Map<string, Promise<BranchPr>>; down: Set<string>; now: number }): Promise<{ pr: AuditPr; unpushed: UnpushedCommit[] } | null> {
	const sha = row.sha;
	if (!sha || (landed !== "pushed" && landed !== "unpushed")) return null;
	if (!["none", "merged", "closed", "n/a"].includes(pr.state) || (row.branch && row.branch === row.trunk)) return null;
	// What would keep it CHECK anyway (verdictOf's rules before the PR's): no lookup.
	if (row.dirty || row.stashes || row.ignored.length || row.inProgress || row.submodules) return null;
	if (row.activeAt && lookups.now - Date.parse(row.activeAt) < RECENT_MS) return null;
	// Its unpushed commits must all be HEAD's, by full object id: HEAD still the commit read (`sha`), and in a clone no
	// branch holding a commit that neither it nor a remote has. Then the PR's head holds every one of them.
	const covered = row.unpushed.some((c) => !c.upstream);
	if (covered) {
		if ((await o1(row.path, ["rev-parse", "-q", "--verify", "HEAD"])) !== sha) return null;
		if (row.kind === "clone" && (await o1(row.path, ["rev-list", "--count", "--branches", "--not", sha, "--remotes"])) !== "0") return null;
	}
	let found: AuditPr | null = pr.state === "merged" && pr.head === sha ? pr : null;
	if (!found) {
		const chosen = provider();
		const p = chosen.provider;
		if (!p?.mergedByHead) return null;
		const origin = `${p.name}:${JSON.stringify(p.origin)}`;
		if (lookups.down.has(origin)) return null;
		// A cache of its own: a branch name can never answer for a commit.
		const key = `${origin}:${sha}`;
		if (!lookups.byHead.has(key)) lookups.byHead.set(key, p.mergedByHead(sha));
		const got = await lookups.byHead.get(key)!;
		// Offline, rate-limited, logged out or timed out: no more waits on this origin this run.
		if (got.status === "unknown") lookups.down.add(origin);
		if (got.status !== "found" || got.state !== "merged" || got.head !== sha) return null;
		found = { state: "merged", id: got.id, url: got.url, target: got.target, head: got.head, beyond: 0 };
	}
	return { pr: found, unpushed: covered ? row.unpushed.map((c) => ({ ...c, upstream: true })) : row.unpushed };
}

/**
 * Where an entry's work stands (see Landed), with its evidence: a copy merely pushed is the one copy of unmerged work
 * a remote also has; a merged or superseded one is a copy nobody needs.
 */
export function landingOf(row: Pick<AuditRow, "kind" | "gone" | "unreadable" | "head" | "branch" | "trunk" | "upstream" | "upstreamGone" | "ahead" | "behind" | "unpushed" | "inTrunk" | "pr"> & { sha?: string | null; carriers?: readonly string[] }): { landed: Landed; landedBy: string | null } {
	if (row.kind === "other" || row.kind === "file" || row.gone || row.unreadable.length || !row.head) return { landed: null, landedBy: null };
	const short = (sha: string) => sha.slice(0, 8);
	const real = row.unpushed.filter((c) => !c.upstream).length;
	if (real) return { landed: "unpushed", landedBy: `${plural(real, "commit")} no remote has` };
	let pr = row.pr.id ? `PR ${row.pr.id}` : "its PR";
	if (row.pr.via) pr = `${pr} (of ${row.pr.via})`;
	const onTrunk = Boolean(row.inTrunk && row.branch !== row.trunk);
	// A PR speaks for this copy only when its head holds all of the copy's work: a branch name reused after a merge, or
	// commits pushed past the PR's head, are work the PR never had.
	const past = row.pr.beyond && row.pr.head ? `${plural(row.pr.beyond, "commit")} ${pr}'s head ${short(row.pr.head)} lacks` : null;
	if ((row.pr.state === "merged" || row.pr.state === "closed") && past && !onTrunk) return { landed: "pushed", landedBy: `${past} (${pr} ${row.pr.state})` };
	// "at this HEAD": the host's head for the PR is HEAD, by full object id.
	if (row.pr.state === "merged") return { landed: "merged", landedBy: `${pr} merged${row.sha && row.pr.head === row.sha ? " at this HEAD" : ""}` };
	if (onTrunk) return { landed: "merged", landedBy: `its commits are on origin/${row.trunk}` };
	if (row.pr.state === "closed") return { landed: "superseded", landedBy: `${pr} closed unmerged` };
	const sha = row.sha ?? row.head;
	if (row.pr.state === "open" && row.pr.head && !row.pr.head.startsWith(sha)) {
		if (past) return { landed: "pushed", landedBy: `${past}, open` };
		return { landed: "superseded", landedBy: `${pr}'s head is now ${short(row.pr.head)}; this copy is at ${short(sha)}` };
	}
	if (row.upstream && !row.upstreamGone && !row.ahead && row.behind) return { landed: "superseded", landedBy: `${row.upstream} moved on ${plural(row.behind, "commit")} past it` };
	if (row.branch && row.branch === row.trunk && row.inTrunk !== false) return { landed: "merged", landedBy: "on the trunk" };
	const on = row.upstream && !row.upstreamGone ? row.upstream : row.carriers?.length ? row.carriers.join(", ") : "a remote ref";
	return { landed: "pushed", landedBy: `on ${on}${row.upstreamGone ? " (its upstream is gone)" : ""}` };
}

/** The first rule that matches, KEEP, then CHECK, then SAFE; anything else is CHECK. */
function verdictOf(row: Draft, unsafeBacked: string[], now: number): { verdict: Verdict; reason: string } {
	const pr = `${row.pr.id ? `PR ${row.pr.id}` : "its PR"}${row.pr.via ? ` (of ${row.pr.via})` : ""}`;
	if (row.agent) return { verdict: "KEEP", reason: `${row.agent} works in it` };
	// An open PR keeps the copy that holds its head; one whose PR has moved past it (rebased, pushed from elsewhere) is superseded.
	if (row.pr.state === "open" && row.landed !== "superseded") return { verdict: "KEEP", reason: `${pr} is open` };
	if (unsafeBacked.length) return { verdict: "KEEP", reason: `its git dir backs ${plural(unsafeBacked.length, "worktree")} not safe to remove: ${unsafeBacked.map((p) => basename(p)).join(", ")}` };
	if (row.kind === "other") return { verdict: "CHECK", reason: "not a git work tree" };
	if (row.gone) return { verdict: "SAFE", reason: "its directory is gone: prune its worktree record" };
	if (row.unreadable.length) return { verdict: "CHECK", reason: `couldn't read: ${row.unreadable.join("; ")}` };
	if (row.inProgress) return { verdict: "CHECK", reason: `a ${row.inProgress} is in progress${row.rebasing ? ` (${row.rebasing})` : ""}: finish or abort it first` };
	const real = row.unpushed.filter((c) => !c.upstream);
	if (real.length) {
		const local = real.filter((c) => c.localOnly).length;
		return { verdict: "CHECK", reason: `${plural(real.length, "unpushed commit")} with no upstream equivalent${local ? ` (${local} local-only nosedive bookkeeping, never push it)` : ""}` };
	}
	if (row.stashes) return { verdict: "CHECK", reason: `${plural(row.stashes, "stash", "stashes")} in it` };
	if (row.dirty) return { verdict: "CHECK", reason: "uncommitted changes and no agent" };
	if (row.ignored.length) return { verdict: "CHECK", reason: `ignored files: ${row.ignored.slice(0, 5).join(", ")}${row.ignored.length > 5 ? `, and ${row.ignored.length - 5} more` : ""}` };
	if (row.submodules) return { verdict: "CHECK", reason: "has submodules; check their commits" };
	if (row.pr.state === "unknown") return { verdict: "CHECK", reason: `PR state unknown: ${row.pr.hint ?? "the CLI can't say"}` };
	const active = row.activeAt ? now - Date.parse(row.activeAt) : Infinity;
	if (active < RECENT_MS) return { verdict: "CHECK", reason: `recently active (${row.activeAt}): an agent may still work in it` };
	const already = row.unpushed.length ? `; its ${plural(row.unpushed.length, "local commit")} already upstream` : "";
	if (row.pr.state === "merged" && row.landed === "merged") return { verdict: "SAFE", reason: `${row.landedBy ?? `${pr} merged`}${already}` };
	if (row.pr.state === "closed" && row.landed === "superseded") return { verdict: "SAFE", reason: `${pr} closed unmerged (abandoned)${already}` };
	if (row.pr.state === "n/a" && row.branch && row.branch === row.trunk) return { verdict: "SAFE", reason: `on the trunk, nothing unpushed${already}` };
	if (row.pr.state === "n/a" && !row.branch) return { verdict: "SAFE", reason: `detached at a commit already upstream${already}` };
	if (row.landed === "merged") return { verdict: "SAFE", reason: `merged: ${row.landedBy}${already}` };
	if (row.landed === "superseded") return { verdict: "SAFE", reason: `superseded: ${row.landedBy}${already}` };
	if (row.landed === "pushed") return { verdict: "CHECK", reason: `pushed, not merged: ${row.landedBy}${row.pr.state === "none" ? `, no PR for ${row.branch}` : ""}; this copy may be the work's latest` };
	return { verdict: "CHECK", reason: `no PR for ${row.branch}${row.upstreamGone ? " (its upstream is gone)" : ""}` };
}

/** The command that removes a SAFE entry: through its owner for a worktree, plain removal for a clone or a file. */
function removal(row: Pick<AuditRow, "kind" | "owner" | "path" | "gone">): string {
	const q = shellQuote;
	if (row.gone) return `git -C ${q(row.owner ?? "")} worktree prune --verbose`;
	if (row.kind === "hero" || row.kind === "cache" || row.kind === "worktree") return `git -C ${q(row.owner ?? "")} worktree remove ${q(row.path)}`;
	if (row.kind === "file") return `rm ${q(row.path)}`;
	return `rm -rf ${q(row.path)}`;
}

/** How deep a folder's directories that hold work trees are opened as folders of their own. */
const NESTED = 2;

/** At most this many entries are read at once: each runs a dozen git calls and maybe a PR CLI. */
const AT_ONCE = 8;

/** `work` over `list` with at most AT_ONCE at a time, results in `list`'s order. */
async function inBatches<T, R>(list: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(list.length);
	let next = 0;
	const lane = async () => {
		while (next < list.length) {
			const i = next++;
			out[i] = await work(list[i]!);
		}
	};
	await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, lane));
	return out;
}

/** The entry a loose file belongs to: the longest directory name it starts with, followed by `.`, `-` or `_`. */
export function ownerOfFile(file: string, dirs: readonly string[]): string | null {
	const fits = dirs.filter((d) => file === d || (file.startsWith(d) && /[.\-_]/.test(file[d.length] ?? "")));
	return fits.sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * Where the audit looks besides its own places: each of `dirs` (relative to `cwd`) that is a git work tree is one entry;
 * any other directory is a folder of them, as `~/.nosedive/worktrees` is, its directories and loose files each an entry
 * named `<folder>/<name>`. A directory that doesn't exist is refused (`invalid`), so a typo never reads as "nothing here".
 */
async function extraRoots(dirs: readonly string[], cwd: string): Promise<{ trees: string[]; folders: { dir: string; prefix: string }[] }> {
	const trees: string[] = [];
	const folders: { dir: string; prefix: string }[] = [];
	for (const given of dirs) {
		const dir = resolve(cwd, given);
		let isDir = false;
		try {
			isDir = statSync(dir).isDirectory();
		} catch { /* missing: refused below */ }
		if (!isDir) throw new KatyError(`No directory ${dir} to audit.`, 400, "invalid");
		const top = await o1(dir, ["rev-parse", "--show-toplevel"]);
		if (top && real(top) === real(dir)) trees.push(dir);
		else folders.push({ dir, prefix: `${basename(dir)}/` });
	}
	return { trees, folders };
}

/**
 * The audit: every directory and loose file under `~/.nosedive/worktrees`, every hero worktree under
 * `.nosedive/local/feats/`, every other hero worktree `git worktree list` names, and whatever `dirs` adds (a work tree,
 * or a folder of clones such as a scratch directory), one row each, with its verdict.
 */
export async function auditWorktrees(hero: Hero, opts: { env?: NodeJS.ProcessEnv; run?: Runner; now?: number; dirs?: readonly string[]; cwd?: string } = {}): Promise<Audit> {
	const env = opts.env ?? process.env;
	const now = opts.now ?? Date.now();
	const home = join(nosediveHome(env), "worktrees");
	const extra = await extraRoots(opts.dirs ?? [], opts.cwd ?? process.cwd());
	// Folders of entries, each with its loose files: the user's worktrees, then each folder given, once each. A directory
	// in one that is no work tree but holds some (a proof's clones side by side) is a folder too, down to NESTED levels,
	// so no clone inside is hidden behind a "not a git work tree" row.
	const folders: { dir: string; prefix: string; loose: { dirs: string[]; files: string[] } }[] = [];
	const holdsTrees = (dir: string) => !existsSync(join(dir, ".git")) && listDir(dir).dirs.some((child) => existsSync(join(dir, child, ".git")));
	const queue = [{ dir: home, prefix: "", depth: 0 }, ...extra.folders.map((f) => ({ ...f, depth: 0 }))];
	for (let f = queue.shift(); f; f = queue.shift()) {
		const at = f;
		if (folders.some((each) => real(each.dir) === real(at.dir))) continue;
		const loose = listDir(at.dir);
		const nested = at.depth < NESTED ? loose.dirs.filter((d) => holdsTrees(join(at.dir, d))) : [];
		folders.push({ dir: at.dir, prefix: at.prefix, loose: { dirs: loose.dirs.filter((d) => !nested.includes(d)), files: loose.files } });
		for (const d of nested) queue.push({ dir: join(at.dir, d), prefix: `${at.prefix}${d}/`, depth: at.depth + 1 });
	}
	const feats = join(hero.local, "feats");
	const heroCommon = real((await o1(hero.dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])) ?? join(hero.dir, ".git"));
	const heroList = parseWorktreeList((await o1(hero.dir, ["worktree", "list", "--porcelain"])) ?? "").filter((w) => real(w.path) !== real(hero.dir));
	const seen = new Set<string>();
	const places: { entry: string; path: string }[] = [];
	const add = (entry: string, path: string) => {
		const key = real(path);
		if (seen.has(key)) return;
		seen.add(key);
		places.push({ entry, path });
	};
	for (const f of folders) for (const d of f.loose.dirs) add(`${f.prefix}${d}`, join(f.dir, d));
	for (const d of listDir(feats).dirs) add(`feats/${d}`, join(feats, d));
	for (const w of heroList) add(w.path, w.path);
	for (const t of extra.trees) add(t, t);

	const heroOrigin = remotesOf(null, hero.dir);
	const cache = new Map<string, Promise<BranchPr>>();
	const lookups = { byHead: new Map<string, Promise<BranchPr>>(), down: new Set<string>(), now };
	const agents = new Map(assignments(hero).filter((a) => a.agent).map((a) => [real(a.path), a.agent!] as const));
	const inspected = await inBatches(places, async ({ entry, path }) => {
		const row = await inspect(entry, path, heroCommon, hero.dir);
		const provider = () => providerOf(hero, row, { env, ...(opts.run ? { run: opts.run } : {}), heroOrigin });
		const found = await prOf(row, provider, cache);
		const beyond = found.head && row.sha && !found.head.startsWith(row.sha) ? await beyondPr(path, found.head) : found.head ? 0 : null;
		let pr: AuditPr = beyond === null ? found : { ...found, beyond };
		const { sha, carriers, ...rest } = row;
		const agent = agents.get(real(path)) ?? null;
		let landing = landingOf({ ...rest, pr, sha, carriers });
		const second = agent ? null : await mergedAtHead(row, pr, landing.landed, provider, lookups);
		if (second) {
			pr = second.pr;
			rest.unpushed = second.unpushed;
			landing = landingOf({ ...rest, pr, sha, carriers });
		}
		return { ...rest, pr, ...landing, agent };
	});

	// Which of them back others: a clone whose git dir other worktrees use (`git worktree list` there).
	const backsOf = new Map<string, string[]>();
	await Promise.all(inspected.filter((r) => r.kind === "clone").map(async (r) => {
		const text = await o1(r.path, ["worktree", "list", "--porcelain"]);
		// Unread, it may back worktrees nobody sees: never called clean.
		if (text === null) r.unreadable.push("its worktree list");
		const list = parseWorktreeList(text ?? "").filter((w) => !w.prunable && real(w.path) !== real(r.path)).map((w) => w.path);
		backsOf.set(r.path, list);
	}));

	// Non-backing rows first, so a backing clone's verdict can see theirs.
	const rows = new Map<string, AuditRow>();
	const finish = (r: (typeof inspected)[number], unsafe: string[]) => {
		const { urls: _urls, ...rest } = r;
		const draft: Draft = { ...rest, backs: backsOf.get(r.path) ?? [], belongsTo: null };
		const v = verdictOf(draft, unsafe, now);
		const after = v.verdict === "SAFE" && draft.backs.length ? `; remove after its worktrees: ${draft.backs.map((p) => basename(p)).join(", ")}` : "";
		rows.set(r.path, { ...draft, verdict: v.verdict, reason: v.reason + after, remove: v.verdict === "SAFE" ? removal(draft) : null });
	};
	for (const r of inspected) if (!(backsOf.get(r.path) ?? []).length) finish(r, []);
	for (const r of inspected) {
		const backs = backsOf.get(r.path) ?? [];
		if (!backs.length) continue;
		const byReal = new Map([...rows.values()].map((row) => [real(row.path), row] as const));
		finish(r, backs.filter((p) => byReal.get(real(p))?.verdict !== "SAFE"));
	}
	const dirRows = places.map((p) => rows.get(p.path)!);

	// A loose file belongs to an entry of its own folder.
	const fileRows: AuditRow[] = folders.flatMap((f) => f.loose.files.map((file) => ({ f, file }))).map(({ f, file }) => {
		const path = join(f.dir, file);
		const byEntry = new Map(f.loose.dirs.map((d) => [d, rows.get(join(f.dir, d))] as const).filter((each): each is [string, AuditRow] => Boolean(each[1])));
		const ownerDir = ownerOfFile(file, [...byEntry.keys()]);
		const owner = ownerDir ? byEntry.get(ownerDir)! : null;
		const ownerName = owner ? owner.entry : null;
		const base: Draft = { entry: `${f.prefix}${file}`, path, kind: "file", owner: null, gone: false, repo: null, branch: null, head: null, trunk: null, upstream: null, ahead: null, behind: null, upstreamGone: false, dirty: null, inProgress: null, rebasing: null, ignored: [], stashes: 0, submodules: false, unreadable: [], activeAt: newestUnder(path), unpushed: [], inTrunk: null, pr: { state: "n/a" }, landed: null, landedBy: null, agent: null, backs: [], belongsTo: ownerName };
		const v: { verdict: Verdict; reason: string } = !owner
			? { verdict: "CHECK", reason: "a loose file no entry here claims" }
			: owner.verdict === "KEEP" ? { verdict: "KEEP", reason: `belongs to ${ownerName}, which is kept` }
			: owner.verdict === "CHECK" ? { verdict: "CHECK", reason: `belongs to ${ownerName}, which needs a check` }
			: base.activeAt && now - Date.parse(base.activeAt) < RECENT_MS ? { verdict: "CHECK", reason: `recently active (${base.activeAt})` }
			// Outside the user's worktrees folder, a name's prefix doesn't make a file the clone's: it may be the only notes.
			: f.prefix ? { verdict: "CHECK", reason: `named like ${ownerName}, which is safe to remove; a file in a folder named here may be the only copy of its notes` }
			: { verdict: "SAFE", reason: `belongs to ${ownerName}, which is safe to remove` };
		return { ...base, ...v, remove: v.verdict === "SAFE" ? removal(base) : null };
	});

	const all = [...dirRows, ...fileRows];
	// Removal order: worktrees before the clones that back them, loose files last.
	const rank = (r: AuditRow) => (r.kind === "file" ? 2 : r.kind === "clone" ? 1 : 0);
	const removalList = all.filter((r) => r.remove).sort((a, b) => rank(a) - rank(b)).map((r) => r.remove!);
	const count = (v: Verdict) => all.filter((r) => r.verdict === v).length;
	const totals = { entries: all.length, dirs: dirRows.length, files: fileRows.length, safe: count("SAFE"), keep: count("KEEP"), check: count("CHECK") };
	const audit = { totals, caveat: AUDIT_CAVEAT, rows: all, removal: [...new Set(removalList)] };
	return { ...audit, markdown: auditMarkdown(audit) };
}

const KIND_LABEL: Record<EntryKind, string> = { hero: "hero worktree", clone: "standalone clone", cache: "cache worktree", worktree: "worktree of a clone", other: "not a git work tree", file: "loose file" };
const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, " ");

/** One row's repo@branch: `repo@branch` or `repo@detached <sha>`, with ahead/behind and a gone upstream. */
export function whereOf(r: AuditRow): string {
	if (r.kind === "file") return r.belongsTo ? `for ${r.belongsTo}` : "";
	if (r.kind === "other") return "";
	if (r.gone) return `${r.repo ?? "?"}@${r.branch ?? "?"} (directory gone)`;
	const at = r.branch ? r.branch : `detached ${r.head ?? "?"}`;
	const track = r.upstreamGone ? "upstream gone" : !r.branch ? "" : !r.upstream ? "no upstream" : [r.ahead ? `ahead ${r.ahead}` : "", r.behind ? `behind ${r.behind}` : ""].filter(Boolean).join(", ");
	return `${r.repo ?? "?"}@${at}${track ? ` (${track})` : ""}`;
}

/** One row's changes: clean, or its counts and any operation in progress. */
export function dirtyOf(r: AuditRow): string {
	if (r.kind === "file" || r.kind === "other" || r.gone) return "";
	const d = r.dirty;
	const parts = d ? [d.conflicts ? `${d.conflicts} conflicted` : "", d.staged ? `${d.staged} staged` : "", d.modified ? `${d.modified} modified` : "", d.untracked ? `${d.untracked} untracked` : ""].filter(Boolean) : [];
	const more = [r.ignored.length ? `${r.ignored.length} ignored` : "", r.stashes ? `${r.stashes} stashed` : "", r.submodules ? "submodules" : ""].filter(Boolean);
	return [r.inProgress ? `${r.inProgress} in progress` : "", parts.length ? parts.join(", ") : r.inProgress ? "" : "clean", ...more].filter(Boolean).join("; ");
}

/** One row's unpushed commits: a count, then each, marked when already upstream or local-only. */
export function unpushedText(r: AuditRow): string {
	if (!r.unpushed.length) return r.kind === "file" || r.kind === "other" || r.gone ? "" : "0";
	const shown = r.unpushed.slice(0, 5).map((c) => `${c.sha.slice(0, 8)}${c.upstream ? " (upstream)" : c.localOnly ? " (local-only)" : ""}`);
	return `${r.unpushed.length}: ${shown.join(", ")}${r.unpushed.length > 5 ? ", …" : ""}`;
}

/** One row's PR: its id and state, none, unknown, or n/a. */
export function prText(r: AuditRow): string {
	if (r.kind === "file" || r.kind === "other") return "";
	return r.pr.id ? `${r.pr.id} ${r.pr.state}` : r.pr.state;
}

/** The audit as markdown: the totals and caveat on top, one table row per entry, then the removal commands in order. */
export function auditMarkdown(a: Omit<Audit, "markdown">): string {
	const t = a.totals;
	const lines = [
		`**${plural(t.entries, "entry", "entries")}** (${plural(t.dirs, "directory", "directories")}, ${plural(t.files, "loose file")}): SAFE ${t.safe}, KEEP ${t.keep}, CHECK ${t.check}.`,
		"",
		a.caveat,
		"",
		"| entry | repo@branch | kind | dirty | unpushed | PR | landed | agent | verdict |",
		"|---|---|---|---|---|---|---|---|---|",
		...a.rows.map((r) => `| ${cell(r.entry)} | ${cell(whereOf(r))} | ${cell(KIND_LABEL[r.kind] + (r.kind === "cache" || r.kind === "worktree" ? ` of ${r.owner}` : ""))} | ${cell(dirtyOf(r))} | ${cell(unpushedText(r))} | ${cell(prText(r))} | ${r.landed ?? ""} | ${cell(r.agent ?? "")} | ${r.verdict}: ${cell(r.reason)} |`),
	];
	if (a.removal.length) lines.push("", "Removal, in this order (the pilot approves first):", "", "```sh", ...a.removal, "```");
	return lines.join("\n");
}
