import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { remotesOf } from "./approved-models.ts";
import { git as gitRun, parseWorktreeList, trunkOf } from "./gitx.ts";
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
export type AuditPr = { state: "open" | "merged" | "closed" | "none" | "unknown" | "n/a"; id?: string; url?: string; target?: string; hint?: string };
export type AuditRow = {
	entry: string; path: string; kind: EntryKind; owner: string | null; gone: boolean;
	repo: string | null; branch: string | null; head: string | null; trunk: string | null;
	upstream: string | null; ahead: number | null; behind: number | null; upstreamGone: boolean;
	dirty: { staged: number; modified: number; untracked: number; conflicts: number } | null;
	inProgress: "rebase" | "merge" | "cherry-pick" | "revert" | null;
	/** The branch a rebase in progress rebases (HEAD is detached meanwhile). */
	rebasing: string | null;
	unpushed: UnpushedCommit[];
	pr: AuditPr;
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

const RO = { GIT_OPTIONAL_LOCKS: "0" };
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
		if (x === "?") out.untracked++;
		else if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) out.conflicts++;
		else {
			if (x !== " ") out.staged++;
			if (y !== " ") out.modified++;
		}
	}
	return out;
}

/** What a repo's origin is called in a row: the hosted repo's name, else the URL's last part. */
function repoName(url: string | null): string | null {
	if (!url) return null;
	const o = parseOrigin(url);
	if (o) return o.repo;
	return basename(url.replace(/\/+$/, "")).replace(/\.git$/, "") || url;
}

type Inspected = Omit<AuditRow, "pr" | "agent" | "backs" | "belongsTo" | "verdict" | "reason" | "remove"> & { urls: string[] };
type Draft = Omit<AuditRow, "verdict" | "reason" | "remove">;

/** One directory, read from git: what kind of checkout it is, its branch, changes and unpushed commits. */
async function inspect(entry: string, path: string, heroCommon: string, heroDir: string): Promise<Inspected> {
	const base: Inspected = { entry, path, kind: "other", owner: null, gone: false, repo: null, branch: null, head: null, trunk: null, upstream: null, ahead: null, behind: null, upstreamGone: false, dirty: null, inProgress: null, unpushed: [], rebasing: null, urls: [] };
	if (!existsSync(path)) return { ...base, kind: "hero", owner: heroDir, gone: true, repo: "hero" };
	const top = await o1(path, ["rev-parse", "--show-toplevel"]);
	if (!top || real(top) !== real(path)) return base;
	const gitDir = await o1(path, ["rev-parse", "--absolute-git-dir"]);
	const common = await o1(path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (!gitDir || !common) return base;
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
		const line = (await o1(path, ["for-each-ref", "--format=%(upstream:short)%00%(upstream:track)", `refs/heads/${branch}`])) ?? "";
		const [up, track] = line.split("\0") as [string, string | undefined];
		upstream = up || null;
		upstreamGone = /\[gone\]/.test(track ?? "");
		if (upstream && !upstreamGone) {
			ahead = Number(/ahead (\d+)/.exec(track ?? "")?.[1] ?? 0);
			behind = Number(/behind (\d+)/.exec(track ?? "")?.[1] ?? 0);
		}
	}
	const st = await g(path, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"]);
	const counts = statusCounts(st.code === 0 ? st.stdout : "");
	const dirty = counts.staged + counts.modified + counts.untracked + counts.conflicts > 0 ? counts : null;
	const has = (name: string) => existsSync(join(gitDir, name));
	const inProgress = has("rebase-merge") || has("rebase-apply") ? "rebase" : has("MERGE_HEAD") ? "merge" : has("CHERRY_PICK_HEAD") ? "cherry-pick" : has("REVERT_HEAD") ? "revert" : null;
	// A rebase detaches HEAD: the branch it rebases is in its head-name.
	let rebasing: string | null = null;
	for (const dir of inProgress === "rebase" ? ["rebase-merge", "rebase-apply"] : []) {
		const file = join(gitDir, dir, "head-name");
		if (!rebasing && existsSync(file)) rebasing = readFileSync(file, "utf8").trim().replace(/^refs\/heads\//, "") || null;
	}
	const unpushed = head ? await unpushedOf(path, kind, branch, upstream && !upstreamGone ? upstream : null, trunk) : [];
	const urls = remotesOf(null, path);
	return { ...base, kind, owner, repo: kind === "hero" ? "hero" : repoName(urls[0] ?? null), branch, head, trunk, upstream, ahead, behind, upstreamGone, dirty, inProgress, rebasing, unpushed, urls };
}

/**
 * Commits no remote ref has, as last fetched. A worktree shares its ref store (the hero's, a cache's, a clone's), so only
 * its own `HEAD --not --remotes`; a standalone clone's every branch and its HEAD. Each is marked `upstream` when a
 * patch-equivalent commit is on its branch's upstream or the trunk (`--cherry-mark`, as `git cherry`), and `localOnly`
 * when it is nosedive's bookkeeping, which is never pushed.
 */
async function unpushedOf(path: string, kind: EntryKind, branch: string | null, upstream: string | null, trunk: string): Promise<UnpushedCommit[]> {
	const revs = kind === "clone" ? ["HEAD", "--branches"] : ["HEAD"];
	const log = await o1(path, ["log", "--format=%H%x00%s", ...revs, "--not", "--remotes"]);
	if (!log) return [];
	const commits = log.split("\n").filter(Boolean).map((line) => {
		const [sha, subject] = line.split("\0") as [string, string];
		return { sha, subject: subject ?? "", upstream: false, localOnly: BOOKKEEPING.test(subject ?? "") };
	});
	// The tips that carry them: HEAD, and in a clone each branch with commits of its own.
	const tips: { tip: string; upstream: string | null }[] = [{ tip: "HEAD", upstream }];
	if (kind === "clone") {
		const refs = (await o1(path, ["for-each-ref", "--format=%(refname:short)%00%(upstream:short)%00%(upstream:track)", "refs/heads/"])) ?? "";
		for (const line of refs.split("\n").filter(Boolean)) {
			const [name, up, track] = line.split("\0") as [string, string, string];
			if (name === branch) continue;
			const n = Number(await o1(path, ["rev-list", "--count", `refs/heads/${name}`, "--not", "--remotes"]));
			if (n > 0) tips.push({ tip: `refs/heads/${name}`, upstream: up && !/\[gone\]/.test(track ?? "") ? up : null });
		}
	}
	const trunkRef = (await o1(path, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${trunk}`])) ? `refs/remotes/origin/${trunk}` : null;
	const equivalent = new Set<string>();
	for (const { tip, upstream: up } of tips) {
		for (const against of new Set([up, trunkRef].filter((each): each is string => Boolean(each)))) {
			const marks = await o1(path, ["rev-list", "--cherry-mark", "--right-only", "--no-merges", `${against}...${tip}`]);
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
	const key = `${p.name}:${JSON.stringify(p.origin)}:${branch}`;
	if (!cache.has(key)) cache.set(key, p.byBranch(branch));
	const got = await cache.get(key)!;
	if (got.status === "none") return { state: "none" };
	if (got.status === "unknown") return { state: "unknown", hint: got.hint };
	return { state: got.state, id: got.id, url: got.url, target: got.target };
}

/** The first rule that matches, KEEP, then CHECK, then SAFE; anything else is CHECK. */
function verdictOf(row: Draft, unsafeBacked: string[]): { verdict: Verdict; reason: string } {
	const pr = row.pr.id ? `PR ${row.pr.id}` : "its PR";
	if (row.agent) return { verdict: "KEEP", reason: `${row.agent} works in it` };
	if (row.pr.state === "open") return { verdict: "KEEP", reason: `${pr} is open` };
	if (unsafeBacked.length) return { verdict: "KEEP", reason: `its git dir backs ${plural(unsafeBacked.length, "worktree")} not safe to remove: ${unsafeBacked.map((p) => basename(p)).join(", ")}` };
	if (row.kind === "other") return { verdict: "CHECK", reason: "not a git work tree" };
	if (row.gone) return { verdict: "SAFE", reason: "its directory is gone: prune its worktree record" };
	if (row.inProgress) return { verdict: "CHECK", reason: `a ${row.inProgress} is in progress${row.rebasing ? ` (${row.rebasing})` : ""}: finish or abort it first` };
	const real = row.unpushed.filter((c) => !c.upstream);
	if (real.length) {
		const local = real.filter((c) => c.localOnly).length;
		return { verdict: "CHECK", reason: `${plural(real.length, "unpushed commit")} with no upstream equivalent${local ? ` (${local} local-only nosedive bookkeeping, never push it)` : ""}` };
	}
	if (row.dirty) return { verdict: "CHECK", reason: "uncommitted changes and no agent" };
	if (row.pr.state === "unknown") return { verdict: "CHECK", reason: `PR state unknown: ${row.pr.hint ?? "the CLI can't say"}` };
	const already = row.unpushed.length ? `; its ${plural(row.unpushed.length, "local commit")} already upstream` : "";
	if (row.pr.state === "merged") return { verdict: "SAFE", reason: `${pr} merged${already}` };
	if (row.pr.state === "closed") return { verdict: "SAFE", reason: `${pr} closed unmerged (abandoned)${already}` };
	if (row.pr.state === "n/a" && row.branch && row.branch === row.trunk) return { verdict: "SAFE", reason: `on the trunk, nothing unpushed${already}` };
	if (row.pr.state === "n/a" && !row.branch) return { verdict: "SAFE", reason: `detached at a commit already upstream${already}` };
	return { verdict: "CHECK", reason: `no PR for ${row.branch}${row.upstreamGone ? " (its upstream is gone)" : ""}` };
}

/** The command that removes a SAFE entry: through its owner for a worktree, plain removal for a clone or a file. */
function removal(row: Pick<AuditRow, "kind" | "owner" | "path" | "gone">): string {
	const q = shellQuote;
	if (row.gone) return `git -C ${q(row.owner ?? "")} worktree prune`;
	if (row.kind === "hero" || row.kind === "cache" || row.kind === "worktree") return `git -C ${q(row.owner ?? "")} worktree remove ${q(row.path)}`;
	if (row.kind === "file") return `rm ${q(row.path)}`;
	return `rm -rf ${q(row.path)}`;
}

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
 * The audit: every directory and loose file under `~/.nosedive/worktrees`, every hero worktree under
 * `.nosedive/local/feats/`, and every other hero worktree `git worktree list` names, one row each, with its verdict.
 */
export async function auditWorktrees(hero: Hero, opts: { env?: NodeJS.ProcessEnv; run?: Runner } = {}): Promise<Audit> {
	const env = opts.env ?? process.env;
	const home = join(nosediveHome(env), "worktrees");
	const loose = listDir(home);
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
	for (const d of loose.dirs) add(d, join(home, d));
	for (const d of listDir(feats).dirs) add(`feats/${d}`, join(feats, d));
	for (const w of heroList) add(w.path, w.path);

	const heroOrigin = remotesOf(null, hero.dir);
	const cache = new Map<string, Promise<BranchPr>>();
	const agents = new Map(assignments(hero).filter((a) => a.agent).map((a) => [real(a.path), a.agent!] as const));
	const inspected = await inBatches(places, async ({ entry, path }) => {
		const row = await inspect(entry, path, heroCommon, hero.dir);
		const pr = await prOf(row, () => providerOf(hero, row, { env, ...(opts.run ? { run: opts.run } : {}), heroOrigin }), cache);
		return { ...row, pr, agent: agents.get(real(path)) ?? null };
	});

	// Which of them back others: a clone whose git dir other worktrees use (`git worktree list` there).
	const backsOf = new Map<string, string[]>();
	await Promise.all(inspected.filter((r) => r.kind === "clone").map(async (r) => {
		const list = parseWorktreeList((await o1(r.path, ["worktree", "list", "--porcelain"])) ?? "").filter((w) => !w.prunable && real(w.path) !== real(r.path)).map((w) => w.path);
		backsOf.set(r.path, list);
	}));

	// Non-backing rows first, so a backing clone's verdict can see theirs.
	const rows = new Map<string, AuditRow>();
	const finish = (r: (typeof inspected)[number], unsafe: string[]) => {
		const { urls: _urls, ...rest } = r;
		const draft: Draft = { ...rest, backs: backsOf.get(r.path) ?? [], belongsTo: null };
		const v = verdictOf(draft, unsafe);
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

	const byEntry = new Map(dirRows.filter((r) => r.path.startsWith(home)).map((r) => [r.entry, r] as const));
	const fileRows: AuditRow[] = loose.files.map((file) => {
		const path = join(home, file);
		const ownerName = ownerOfFile(file, [...byEntry.keys()]);
		const owner = ownerName ? byEntry.get(ownerName)! : null;
		const base: Draft = { entry: file, path, kind: "file", owner: null, gone: false, repo: null, branch: null, head: null, trunk: null, upstream: null, ahead: null, behind: null, upstreamGone: false, dirty: null, inProgress: null, rebasing: null, unpushed: [], pr: { state: "n/a" }, agent: null, backs: [], belongsTo: ownerName };
		const v: { verdict: Verdict; reason: string } = !owner
			? { verdict: "CHECK", reason: "a loose file no entry here claims" }
			: owner.verdict === "KEEP" ? { verdict: "KEEP", reason: `belongs to ${ownerName}, which is kept` }
			: owner.verdict === "CHECK" ? { verdict: "CHECK", reason: `belongs to ${ownerName}, which needs a check` }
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
	return [r.inProgress ? `${r.inProgress} in progress` : "", parts.length ? parts.join(", ") : r.inProgress ? "" : "clean"].filter(Boolean).join("; ");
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
		"| entry | repo@branch | kind | dirty | unpushed | PR | agent | verdict |",
		"|---|---|---|---|---|---|---|---|",
		...a.rows.map((r) => `| ${cell(r.entry)} | ${cell(whereOf(r))} | ${cell(KIND_LABEL[r.kind] + (r.kind === "cache" || r.kind === "worktree" ? ` of ${r.owner}` : ""))} | ${cell(dirtyOf(r))} | ${cell(unpushedText(r))} | ${cell(prText(r))} | ${cell(r.agent ?? "")} | ${r.verdict}: ${cell(r.reason)} |`),
	];
	if (a.removal.length) lines.push("", "Removal, in this order (the pilot approves first):", "", "```sh", ...a.removal, "```");
	return lines.join("\n");
}
