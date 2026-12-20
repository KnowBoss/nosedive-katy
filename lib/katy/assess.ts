import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { KatyError } from "./channel.ts";
import { uuid7 } from "./efforts.ts";
import { git, out1, trunkOf, why } from "./gitx.ts";
import type { Hero } from "./hero.ts";
import { editTree } from "./live-state.ts";
import { execFile } from "node:child_process";
import { cliHint, parseOrigin, type Origin, type Runner } from "./pr.ts";
import { primaryRoot } from "./commands.ts";
import { parseLog, pushFailure, secretsOf } from "./state.ts";
import { addReport, branchName, configText, DEFAULT_BUDGET_MS, findSection, parseConfig, parseReports, TEMPLATE, TEMPLATE_HELP, type QualityConfig, type ReportLink } from "./assess-config.ts";
import { effortsAt } from "./efforts.ts";
import { heroProvider, openPr } from "./team.ts";

// Katy's quality assessment (goal katy-quality-assessment): every 14 days, whether relying on katy
// improves the hero's implementation repos, against a pre-katy baseline from their own history. The pull is a script, no
// model: merged PRs, trunk CI and PR CI through gh or az (as katy:pr picks them by origin), the hero's git and katy's own
// log. What it keeps, prints and commits is counts, rates, trends and links to the repos' own PRs: titles, bodies,
// comments, file paths, authors and branch names are read in memory to classify, then dropped. `--write` commits katy's
// report on the target branch, built on origin's tip with git plumbing (the pilot's checkout untouched), never forced.
// Opt-in: only a hero whose root KATY.md has a `## Quality assessment` section is assessed, by
// its parameters (assess-config.ts); each report's commit links it from that section on the target branch, and onboard
// reads those links back as katy's performance.

export const EVERY_DAYS = 14;
export const BASELINE_DAYS = 90;
/** The katy-era windows a report shows, newest last. */
export const MAX_WINDOWS = 6;
/** The longest write-up `--write` takes. */
export const MAX_WRITEUP = 6000;
const DAY = 86_400_000;
const HOUR = 3_600_000;
/** A draft older than this is pulled again before writing. */
const DRAFT_TTL = 2 * DAY;

// ---- dates

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const atDay = (text: string) => Date.parse(`${text}T00:00:00Z`);
const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(atDay(text)) && day(atDay(text)) === text;

export type Span = { from: string; to: string };
/** `[from, to)` as ms. */
const range = (span: Span) => [atDay(span.from), atDay(span.to)] as const;
const inSpan = (span: Span, at: number) => {
	const [a, b] = range(span);
	return at >= a && at < b;
};

/**
 * The katy-era windows: 14 days each, ending tomorrow (so today counts), back to the baseline's end; the oldest is cut at
 * it, and left out when that leaves it under 7 days. At most MAX_WINDOWS, oldest first.
 */
export function windowsFor(until: string, now: number): Span[] {
	const end = atDay(day(now)) + DAY;
	const start = atDay(until);
	const out: Span[] = [];
	for (let to = end; to > start && out.length < MAX_WINDOWS; to -= EVERY_DAYS * DAY) {
		const from = Math.max(start, to - EVERY_DAYS * DAY);
		// A stub under 7 days at the baseline's end says too little: it is left out, unless it is all there is.
		if (to - from < 7 * DAY && out.length) break;
		out.unshift({ from: day(from), to: day(to) });
	}
	return out;
}

// ---- what a provider reads

/** One merged PR, in memory only: `title`, `branch`, `files` and `author` classify it and are never kept. */
export type PrRecord = {
	id: string; url: string; created: number; merged: number; title: string; branch: string; author: string;
	files: string[] | null; rounds: number | null; comments: number | null;
	/** What its PR CI runs are keyed by: gh's head branch, az's PR id. */
	runKey: string;
	/** Its head commit's sha (gh), when known: a run on another PR's head isn't this PR's (fork PRs share branch names). */
	shas?: string[];
};
export type RunRecord = { at: number; end: number; ok: boolean | null; workflow: string };
export type PrRun = { key: string; at: number; failed: boolean; sha?: string };
export type RepoData = {
	trunk: string; prs: PrRecord[]; trunkRuns: RunRecord[] | null; prRuns: PrRun[] | null; notes: string[];
	/** Set when the pull's time budget ran out partway: what it didn't read is in `capped`, so it reads n/a. */
	partial?: boolean;
	/** The spans whose own query hit its cap (each queried on its own): a window overlapping one reads n/a. */
	capped?: { prs: Span[]; trunkRuns: Span[]; prRuns: Span[] };
};
export type Read = { ok: true; data: RepoData } | { ok: false; why: string; code: Unread };

/**
 * Why a repo went unread, as a fixed code: the report says only the code's fixed text (never an origin, a URL or a CLI's
 * own message, which could hold anything); the pull's `why` keeps the detail for katy.
 */
export const UNREAD = {
	"no-doc": "no repo doc of the hero has that name or id",
	"doc-gone": "its repo doc is gone",
	"no-origin": "its repo doc names no origin",
	"other-host": "its origin is neither GitHub nor Azure DevOps",
	"gh-missing": "the gh CLI isn't installed: install it, then run gh auth login",
	"gh-logged-out": "gh isn't logged in: run gh auth login",
	"gh-timeout": "gh timed out",
	"gh-failed": "gh couldn't read it (no access, no such repo, or a gh error): run katy:assess to see gh's message",
	"gh-output": "gh printed something that isn't JSON",
	"az-missing": "the az CLI isn't installed: install it, then az extension add -n azure-devops",
	"az-logged-out": "az isn't logged in: run az login (and az extension add -n azure-devops)",
	"az-timeout": "az timed out",
	"az-failed": "az couldn't read it (no access, no such repo, or an az error): run katy:assess to see az's message",
	"az-output": "az printed something that isn't JSON",
	budget: "the pull's time budget ran out before it was read: run katy:assess again, or raise the Budget in KATY.md's Quality assessment section",
} as const;
export type Unread = keyof typeof UNREAD;
/** Codes that say nothing about a repo of the hero: left out of the report, never carried to the next assessment. */
const NOT_A_REPO: readonly Unread[] = ["no-doc"];
/** Codes whose repo the next assessment drops from its list rather than trying again. */
const DROPPED: readonly Unread[] = ["no-doc", "doc-gone"];

/** A failed CLI call's code, read from katy:pr's hint (not installed, logged out, timed out, or anything else). */
function cliCode(name: "gh" | "az", r: { code: number | string; stderr: string }): Unread {
	const hint = cliHint(name, r);
	if (hint.startsWith(`the ${name} CLI isn't installed`)) return `${name}-missing`;
	if (hint.startsWith(`${name} isn't logged in`)) return `${name}-logged-out`;
	if (hint.startsWith(`${name} timed out`)) return `${name}-timeout`;
	return `${name}-failed`;
}
const failed = (name: "gh" | "az", r: { code: number | string; stderr: string }): Read => ({ ok: false, why: cliHint(name, r), code: cliCode(name, r) });


/** A repo the hero names in `.nosedive/repos/`: what assess reads. */
export type RepoDoc = { id: string; name: string; origin: string | null; trunk: string | null; path: string };

/** How a pull steers a source: a line on what it reads now (stderr), and the wall-clock time (ms) its budget runs out. */
export type PullCtl = { progress?: (line: string) => void; deadline?: number };

export interface QualitySource {
	readonly name: "gh" | "az";
	/** `spans`: the ranges to read, each queried on its own where the host can (gh), so no cap spans the whole history. */
	read(repo: RepoDoc, since: number, spans?: readonly Span[], ctl?: PullCtl): Promise<Read>;
}

/** Whether the pull's budget has run out (by the wall clock, never the pull's `now`). */
const late = (ctl?: PullCtl) => ctl?.deadline !== undefined && Date.now() >= ctl.deadline;
const budgetNote = (what: string, chunk: Span) => `the pull's time budget ran out before ${what} from ${chunk.from}: a window overlapping what it didn't read reads n/a`;

function parseJson<T>(text: string): T | undefined {
	try {
		return JSON.parse(text || "null") as T;
	} catch {
		return undefined;
	}
}

async function call(run: Runner, cmd: string, args: string[]) {
	try {
		return await run(cmd, args);
	} catch (e) {
		return { code: 1 as number | string, stdout: "", stderr: (e as Error).message };
	}
}

/** Bots by login (GraphQL logins carry no `[bot]`): CI, preview, coverage and AI-review apps; gh's `is_bot` besides. */
const BOT = /\[bot\]$|-bot$|^(?:github-actions|dependabot|renovate|codecov|vercel|netlify|sonarcloud|sonarqubecloud|changeset-bot|coderabbitai|copilot(?:-pull-request-reviewer)?|deepsource-io|gitguardian|snyk-bot|mergify|imgbot|allcontributors|azure-pipelines|azure-static-web-apps|cloudflare-workers-and-pages|railway-app)$/i;
export const isBot = (who: unknown) => (who as { is_bot?: boolean })?.is_bot === true || BOT.test(String((who as { login?: string })?.login ?? ""));
const time = (value: unknown) => (typeof value === "string" ? Date.parse(value) : NaN);

/**
 * What a pull queries, oldest first: each span (the baseline, each window) and the 14 days before it (follow-up fixes
 * look back that far) where nothing else covers them, sliced so none is over 14 days. The time between the baseline
 * and the oldest window shown, past that margin, is skipped: nothing reads it. With no spans, `since` to tomorrow.
 */
export function chunksFor(since: number, spans?: readonly Span[]): Span[] {
	const tomorrow = day(atDay(day(Date.now())) + DAY);
	const slice = (from: string, to: string, out: Span[]) => {
		for (let f = from; f < to; f = day(Math.min(atDay(f) + EVERY_DAYS * DAY, atDay(to)))) out.push({ from: f, to: day(Math.min(atDay(f) + EVERY_DAYS * DAY, atDay(to))) });
	};
	if (!spans?.length) {
		const out: Span[] = [];
		slice(day(since), tomorrow, out);
		return out;
	}
	// Cut at the spans' own bounds, so a slice at its cap blanks one window, never two.
	const out: Span[] = [];
	let reach = day(since);
	for (const span of [...spans].sort((a, b) => a.from.localeCompare(b.from))) {
		const margin = day(Math.max(atDay(reach), atDay(span.from) - EVERY_DAYS * DAY));
		if (margin < span.from) slice(margin, span.from, out);
		const from = span.from > reach ? span.from : reach;
		if (from < span.to) slice(from, span.to, out);
		if (span.to > reach) reach = span.to;
	}
	return out;
}

/**
 * gh, for a GitHub repo: for each span (the baseline, each window) one call each for merged PRs (with files, reviews and
 * comments), trunk runs and PR runs, each with its own date range: a cap (1000) cuts one span at most, never the history.
 */
export function ghSource(run: Runner = runBig): QualitySource {
	return {
		name: "gh",
		async read(repo, since, spans, ctl) {
			const o = parseOrigin(repo.origin);
			if (o?.host !== "github") return { ok: false, why: `origin ${bare(repo.origin)} isn't a GitHub repo`, code: "other-host" };
			const slug = `${o.owner}/${o.repo}`;
			const notes: string[] = [];
			let trunk = repo.trunk;
			if (!trunk) {
				const r = await call(run, "gh", ["repo", "view", slug, "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"]);
				if (r.code !== 0) return failed("gh", r);
				trunk = r.stdout.trim() || "main";
			}
			const chunks = chunksFor(since, spans);
			const until = (span: Span) => `${span.from}..${day(atDay(span.to) - DAY)}`;
			const capped = { prs: [] as Span[], trunkRuns: [] as Span[], prRuns: [] as Span[] };
			const raw: Record<string, any>[] = [];
			const seen = new Set<string>();
			let partial = false;
			for (const [i, chunk] of chunks.entries()) {
				if (late(ctl)) {
					capped.prs.push(...chunks.slice(i));
					notes.push(budgetNote("merged PRs", chunk));
					partial = true;
					break;
				}
				ctl?.progress?.(`${repo.name} (gh): merged PRs ${chunk.from}..${chunk.to} [${i + 1}/${chunks.length}]`);
				const list = await call(run, "gh", ["pr", "list", "--repo", slug, "--state", "merged", "--base", trunk, "--search", `merged:${until(chunk)}`, "--limit", "1000", "--json", "number,url,title,headRefName,headRefOid,createdAt,mergedAt,author,files,reviews,comments"]);
				if (list.code !== 0) return failed("gh", list);
				const got = parseJson<Record<string, any>[]>(list.stdout);
				if (!Array.isArray(got)) return { ok: false, why: "gh printed something that isn't JSON", code: "gh-output" };
				if (got.length >= 1000) {
					capped.prs.push(chunk);
					notes.push(`gh lists 1000 merged PRs at most: ${chunk.from}..${chunk.to} hit it, so a window overlapping it reads n/a`);
				}
				for (const p of got) if (!seen.has(String(p.number))) (seen.add(String(p.number)), raw.push(p));
			}
			const prs: PrRecord[] = raw.flatMap((p) => {
				const merged = time(p.mergedAt);
				if (!Number.isFinite(merged)) return [];
				const author = String(p.author?.login ?? "");
				const others = (who: unknown) => String((who as { login?: string })?.login ?? "") !== author && !isBot(who);
				const reviews: Record<string, any>[] = Array.isArray(p.reviews) ? p.reviews : [];
				const comments: Record<string, any>[] = Array.isArray(p.comments) ? p.comments : [];
				return [{
					// The link from the origin's own slug and the number: gh answers a renamed repo's canonical URL, which isn't
					// one of the assessed repos' and would make the report unwritable.
					id: String(p.number), url: `https://github.com/${slug}/pull/${encodeURIComponent(String(p.number))}`, created: time(p.createdAt), merged, title: String(p.title ?? ""), branch: String(p.headRefName ?? ""), author,
					files: Array.isArray(p.files) ? p.files.map((f: { path?: string }) => String(f.path ?? "")).filter(Boolean) : null,
					rounds: reviews.filter((r) => r.state === "CHANGES_REQUESTED" && others(r.author)).length,
					comments: comments.filter((c) => others(c.author)).length + reviews.filter((r) => others(r.author) && String(r.body ?? "").trim()).length,
					runKey: String(p.headRefName ?? ""),
					// Its head commit (gh's `commits` field multiplies GraphQL nodes past GitHub's 500,000 limit at 1000 PRs).
					...(p.headRefOid ? { shas: [String(p.headRefOid)] } : Array.isArray(p.commits) && p.commits.length ? { shas: p.commits.map((c: { oid?: string }) => String(c.oid ?? "")).filter(Boolean) } : {}),
				}];
			});
			const runs = async (args: string[], what: string, into: Span[]) => {
				const out: Record<string, any>[] = [];
				const seenRuns = new Set<string>();
				for (const [i, chunk] of chunks.entries()) {
					if (late(ctl)) {
						into.push(...chunks.slice(i));
						notes.push(budgetNote(what, chunk));
						partial = true;
						break;
					}
					ctl?.progress?.(`${repo.name} (gh): ${what} ${chunk.from}..${chunk.to} [${i + 1}/${chunks.length}]`);
					const r = await call(run, "gh", ["run", "list", "--repo", slug, ...args, "--created", until(chunk), "--limit", "1000", "--json", "databaseId,conclusion,createdAt,updatedAt,workflowName,headBranch,headSha,status"]);
					if (r.code !== 0) {
						notes.push(`gh run list failed for ${what} (${UNREAD[cliCode("gh", r)]}): its numbers are n/a`);
						return null;
					}
					const v = parseJson<Record<string, any>[]>(r.stdout);
					if (!Array.isArray(v)) return null;
					if (v.length >= 1000) {
						into.push(chunk);
						notes.push(`gh lists 1000 ${what} at most: ${chunk.from}..${chunk.to} hit it, so a window overlapping it reads n/a`);
					}
					for (const x of v) {
						const key = x.databaseId !== undefined ? String(x.databaseId) : JSON.stringify(x);
						if (!seenRuns.has(key)) (seenRuns.add(key), out.push(x));
					}
				}
				return out;
			};
			const verdict = (c: unknown): boolean | null => (c === "success" ? true : c === "failure" || c === "timed_out" || c === "startup_failure" ? false : null);
			const trunkRaw = await runs(["--branch", trunk, "--event", "push"], "trunk CI runs", capped.trunkRuns);
			const trunkRuns = trunkRaw?.filter((r) => r.status === "completed").map((r) => ({ at: time(r.createdAt), end: time(r.updatedAt), ok: verdict(r.conclusion), workflow: String(r.workflowName ?? "") })) ?? null;
			const prRaw = await runs(["--event", "pull_request"], "PR CI runs", capped.prRuns);
			const prRuns = prRaw?.filter((r) => r.status === "completed").map((r) => ({ key: String(r.headBranch ?? ""), at: time(r.createdAt), failed: verdict(r.conclusion) === false, ...(r.headSha ? { sha: String(r.headSha) } : {}) })) ?? null;
			return { ok: true, data: { trunk, prs, trunkRuns, prRuns, notes, capped, ...(partial ? { partial } : {}) } };
		},
	};
}

/** Only the fields assess reads, so 1000 PRs or runs stay small (az prints every link and identity block otherwise). */
const AZ_PR_FIELDS = "{pullRequestId:pullRequestId,repository:{id:repository.id},title:title,sourceRefName:sourceRefName,creationDate:creationDate,closedDate:closedDate,createdBy:{id:createdBy.id,uniqueName:createdBy.uniqueName}}";
const AZ_RUN_FIELDS = "{id:id,status:status,result:result,reason:reason,sourceBranch:sourceBranch,startTime:startTime,queueTime:queueTime,finishTime:finishTime,definition:{name:definition.name},repository:{name:repository.name,id:repository.id},triggerInfo:triggerInfo}";

/**
 * Runs gh or az for the pull: katy:pr's runner, but with room for 1000 items (256 MiB, 3 minutes); output over that is
 * said as such, never as a generic failure.
 */
export const runBig: Runner = (cmd, args) =>
	new Promise((done) => {
		execFile(cmd, args, { timeout: 180_000, windowsHide: true, maxBuffer: 1 << 28, env: { ...process.env, AZURE_CORE_ONLY_SHOW_ERRORS: "1", GH_PROMPT_DISABLED: "1" } }, (e, stdout, stderr) => {
			const err = e as (NodeJS.ErrnoException & { killed?: boolean }) | null;
			const big = err?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
			const code: number | string = !err ? 0 : err.code === "ENOENT" ? "ENOENT" : big ? 1 : err.killed ? "TIMEOUT" : typeof err.code === "number" ? err.code : 1;
			done({ code, stdout: big ? "" : String(stdout ?? ""), stderr: big ? `${cmd} printed more than 256 MiB` : String(stderr ?? "") || (err ? String(err.message ?? "") : "") });
		});
	});

/** A cache path segment from an origin's part or a PR id: no separator, no `.` or `..`, so nothing lands outside the cache. */
const segment = (part: string) => {
	const s = part.replace(/[^A-Za-z0-9._ -]/g, "_");
	return /^\.*$/.test(s) ? `_${s}_` : s;
};

/** Where one PR's thread counts are cached: under `<cacheDir>/az/`, always, or null when a part would leave it. */
export function cacheFile(cacheDir: string, parts: readonly string[], id: string): string | null {
	const root = resolve(cacheDir, "az");
	const file = resolve(root, ...parts.map(segment), `${segment(id)}.json`);
	return file.startsWith(root + sep) ? file : null;
}

/** The result of one Azure DevOps PR's threads: review rounds and others' comments, counts only (kept in the cache). */
type ThreadCounts = { rounds: number; comments: number };

/**
 * az, for an Azure DevOps repo: completed PRs, then each one's threads (`az devops invoke`, cached by PR, counts only),
 * and the project's pipeline runs of this repo on the trunk and for PRs.
 */
/**
 * az, for an Azure DevOps repo, span by span (as gh): completed PRs by their close date (`az devops invoke` on the git
 * API, paged), each PR's threads (cached as counts), and the repo's own builds on the trunk (push-triggered) and for PRs
 * (the build API, by the repo's id, branch, reason and finish time). No list is the project's, none spans the history.
 */
export function azSource(run: Runner = runBig, cacheDir?: string): QualitySource {
	return {
		name: "az",
		async read(repo, since, spans, ctl) {
			const o = parseOrigin(repo.origin);
			if (o?.host !== "ado") return { ok: false, why: `origin ${bare(repo.origin)} isn't an Azure DevOps repo`, code: "other-host" };
			const org = `https://dev.azure.com/${o.org}`;
			const base = ["--organization", org, "--project", o.project];
			// Every reserved character encoded (`(`, `)`, `'` too: Azure DevOps allows them in names), so the link reads whole.
			const enc = (part: string) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
			const web = (id: string) => `https://dev.azure.com/${enc(o.org)}/${enc(o.project)}/_git/${enc(o.repo)}/pullrequest/${enc(id)}`;
			const notes: string[] = [];
			// The repo's id (the build API takes no name) and its default branch, in one call.
			const shown = await call(run, "az", ["repos", "show", ...base, "--repository", o.repo, "--query", "{id:id,defaultBranch:defaultBranch}", "-o", "json"]);
			if (shown.code !== 0) return failed("az", shown);
			const info = parseJson<{ id?: string; defaultBranch?: string }>(shown.stdout);
			if (!info?.id) return { ok: false, why: "az printed something that isn't JSON", code: "az-output" };
			const trunk = repo.trunk || String(info.defaultBranch ?? "").replace(/^refs\/heads\//, "") || "main";
			const invoke = (area: string, resource: string, route: string[], query: string[], fields: string) =>
				call(run, "az", ["devops", "invoke", "--organization", org, "--area", area, "--resource", resource, "--route-parameters", `project=${o.project}`, ...route, "--query-parameters", ...query, "--api-version", "7.1", "--query", fields, "-o", "json"]);
			const iso = (d: string) => `${d}T00:00:00Z`;
			const chunks = chunksFor(since, spans);
			const capped = { prs: [] as Span[], trunkRuns: [] as Span[], prRuns: [] as Span[] };
			// PRs closed in each chunk, a page of 1000 at a time (at most 10 pages: past that the chunk reads n/a).
			const raw: Record<string, any>[] = [];
			const seenPrs = new Set<string>();
			let partial = false;
			for (const [i, chunk] of chunks.entries()) {
				if (late(ctl)) {
					capped.prs.push(...chunks.slice(i));
					notes.push(budgetNote("completed PRs", chunk));
					partial = true;
					break;
				}
				ctl?.progress?.(`${repo.name} (az): completed PRs ${chunk.from}..${chunk.to} [${i + 1}/${chunks.length}]`);
				for (let page = 0; ; page++) {
					const r = await invoke("git", "pullRequests", [`repositoryId=${info.id}`], [`searchCriteria.repositoryId=${info.id}`, "searchCriteria.status=completed", `searchCriteria.targetRefName=refs/heads/${trunk}`, "searchCriteria.queryTimeRangeType=closed", `searchCriteria.minTime=${iso(chunk.from)}`, `searchCriteria.maxTime=${iso(chunk.to)}`, "$top=1000", `$skip=${page * 1000}`], `value[].${AZ_PR_FIELDS}`);
					if (r.code !== 0) return failed("az", r);
					const got = parseJson<Record<string, any>[]>(r.stdout);
					if (!Array.isArray(got)) return { ok: false, why: "az printed something that isn't JSON", code: "az-output" };
					// The git API answers the project's PRs unless searchCriteria.repositoryId says which repo (the route's is
					// ignored): kept to this repo's here too.
					for (const p of got) if ((!p.repository?.id || p.repository.id === info.id) && !seenPrs.has(String(p.pullRequestId))) (seenPrs.add(String(p.pullRequestId)), raw.push(p));
					if (got.length < 1000) break;
					if (page === 9) {
						capped.prs.push(chunk);
						notes.push(`az listed over 10000 completed PRs for ${chunk.from}..${chunk.to}: a window overlapping it reads n/a`);
						break;
					}
				}
			}
			const recent = raw.filter((p) => time(p.closedDate) >= since);
			const threads = async (id: string): Promise<ThreadCounts | null> => {
				const file = cacheDir ? cacheFile(cacheDir, [o.org, o.project, o.repo], id) : null;
				if (file && existsSync(file)) {
					const hit = parseJson<ThreadCounts>(readFileSync(file, "utf8"));
					if (hit && typeof hit.rounds === "number" && typeof hit.comments === "number") return hit;
				}
				// Past the budget, a PR's threads go unread: its review rounds and comments are left out, as an unreadable one's.
				if (late(ctl)) {
					partial = true;
					return null;
				}
				const r = await call(run, "az", ["devops", "invoke", "--organization", org, "--area", "git", "--resource", "pullRequestThreads", "--route-parameters", `project=${o.project}`, `repositoryId=${info.id}`, `pullRequestId=${id}`, "--api-version", "7.1", "-o", "json"]);
				if (r.code !== 0) return null;
				const v = parseJson<{ value?: Record<string, any>[] }>(r.stdout);
				if (!v || !Array.isArray(v.value)) return null;
				const author = recent.find((p) => String(p.pullRequestId) === id)?.createdBy?.id;
				let rounds = 0;
				let comments = 0;
				for (const t of v.value) {
					const props = t.properties ?? {};
					if (props.CodeReviewThreadType?.$value === "VoteUpdate" && ["-5", "-10"].includes(String(props.CodeReviewVoteResult?.$value ?? ""))) rounds++;
					for (const c of Array.isArray(t.comments) ? t.comments : []) if (c.commentType === "text" && c.author?.id && c.author.id !== author && !BOT.test(String(c.author?.uniqueName ?? ""))) comments++;
				}
				const counts = { rounds, comments };
				if (file) {
					mkdirSync(dirname(file), { recursive: true });
					writeFileSync(file, JSON.stringify(counts));
				}
				return counts;
			};
			const counted = new Map<string, ThreadCounts | null>();
			const ids = recent.map((p) => String(p.pullRequestId));
			for (let i = 0; i < ids.length; i += 6) {
				if (i % 60 === 0) ctl?.progress?.(`${repo.name} (az): PR threads ${i + 1}..${Math.min(i + 60, ids.length)} of ${ids.length}`);
				await Promise.all(ids.slice(i, i + 6).map(async (id) => counted.set(id, await threads(id))));
			}
			const missed = [...counted.values()].filter((c) => c === null).length;
			if (missed) notes.push(`az couldn't read the threads of ${missed} PR${missed === 1 ? "" : "s"}: their review rounds and comments are left out`);
			const prs: PrRecord[] = recent.map((p) => {
				const id = String(p.pullRequestId);
				const c = counted.get(id) ?? null;
				return {
					id, url: web(id), created: time(p.creationDate), merged: time(p.closedDate), title: String(p.title ?? ""),
					branch: String(p.sourceRefName ?? "").replace(/^refs\/heads\//, ""), author: String(p.createdBy?.uniqueName ?? ""),
					files: null, rounds: c?.rounds ?? null, comments: c?.comments ?? null, runKey: id,
				};
			});
			const mine = (b: Record<string, any>) => !b.repository || String(b.repository?.id ?? "") === info.id || String(b.repository?.name ?? "").toLowerCase() === o.repo.toLowerCase();
			// The repo's own builds that finished in each chunk; a chunk with 1000 reads n/a (the API pages by header only).
			const runs = async (query: string[], what: string, into: Span[]) => {
				const out: Record<string, any>[] = [];
				const seenRuns = new Set<string>();
				for (const [i, chunk] of chunks.entries()) {
					if (late(ctl)) {
						into.push(...chunks.slice(i));
						notes.push(budgetNote(what, chunk));
						partial = true;
						break;
					}
					ctl?.progress?.(`${repo.name} (az): ${what} ${chunk.from}..${chunk.to} [${i + 1}/${chunks.length}]`);
					const r = await invoke("build", "builds", [], [`repositoryId=${info.id}`, "repositoryType=TfsGit", ...query, `minTime=${iso(chunk.from)}`, `maxTime=${iso(chunk.to)}`, "queryOrder=finishTimeDescending", "$top=1000"], `value[].${AZ_RUN_FIELDS}`);
					if (r.code !== 0) {
						notes.push(`az couldn't list ${what} (${UNREAD[cliCode("az", r)]}): its numbers are n/a`);
						return null;
					}
					const v = parseJson<Record<string, any>[]>(r.stdout);
					if (!Array.isArray(v)) return null;
					if (v.length >= 1000) {
						into.push(chunk);
						notes.push(`az lists 1000 ${what} at most: ${chunk.from}..${chunk.to} hit it, so a window overlapping it reads n/a`);
					}
					for (const b of v.filter(mine)) {
						const key = b.id !== undefined ? String(b.id) : JSON.stringify(b);
						if (!seenRuns.has(key)) (seenRuns.add(key), out.push(b));
					}
				}
				return out.filter((b) => time(b.finishTime ?? b.queueTime) >= since);
			};
			const verdict = (result: unknown): boolean | null => (result === "succeeded" ? true : result === "failed" || result === "partiallySucceeded" ? false : null);
			const trunkRaw = await runs([`branchName=refs/heads/${trunk}`, "reasonFilter=individualCI,batchedCI"], "trunk CI runs", capped.trunkRuns);
			const trunkRuns = trunkRaw?.filter((b) => ["individualCI", "batchedCI"].includes(String(b.reason)) && b.status === "completed").map((b) => ({ at: time(b.startTime ?? b.queueTime), end: time(b.finishTime), ok: verdict(b.result), workflow: String(b.definition?.name ?? "") })) ?? null;
			const prRaw = await runs(["reasonFilter=pullRequest"], "PR CI runs", capped.prRuns);
			const prRuns = prRaw?.filter((b) => b.status === "completed").map((b) => ({ key: /^refs\/pull\/(\d+)\//.exec(String(b.sourceBranch ?? ""))?.[1] ?? String(b.triggerInfo?.["pr.number"] ?? ""), at: time(b.startTime ?? b.queueTime), failed: verdict(b.result) === false })) ?? null;
			if (partial && missed) notes.push("the pull's time budget ran out before some PRs' threads: their review rounds and comments are left out");
			return { ok: true, data: { trunk, prs, trunkRuns, prRuns, notes, capped, ...(partial ? { partial } : {}) } };
		},
	};
}

/** An origin without its user info (`https://user:token@host/...`): the draft and katy's output never hold a credential. */
const bare = (origin: string | null) => (origin ?? "(none)").replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");

/** The source for a repo's origin, or why there is none (a code; `why` with the origin, for katy only). */
export function sourceFor(origin: string | null, sources: { gh: QualitySource; az: QualitySource }): QualitySource | { why: string; code: Unread } {
	const o: Origin | null = parseOrigin(origin);
	if (!origin) return { why: UNREAD["no-origin"], code: "no-origin" };
	if (o?.host === "github") return sources.gh;
	if (o?.host === "ado") return sources.az;
	return { why: `origin ${bare(origin)} is neither GitHub nor Azure DevOps`, code: "other-host" };
}

// ---- metrics

export type Metrics = {
	/** Null (n/a) in a window starting before a capped PR list's oldest merged PR. */
	merged: number | null; reverts: number | null; fixes: number | null; followUpFixes: number | null;
	trunkRuns: number | null; trunkFailed: number | null; redSpells: number | null; hoursRed: number | null;
	reviewRounds: number | null; reviewerComments: number | null; checkCatches: number | null;
	openToMerge: number | null; planToMerge: number | null; planned: number;
};

export const REVERT = /^(?:revert\b|\[revert\])/i;
export const FIX = /^(?:(?:hot|bug)?fix(?:es|ed)?\b|\[(?:hot|bug)?fix\])/i;
const FIX_BRANCH = /^(?:(?:hot|bug)?fix(?:es)?)[/_-]/i;
const isRevert = (p: PrRecord) => REVERT.test(p.title.trim()) || /^revert-/i.test(p.branch);
const isFix = (p: PrRecord) => !isRevert(p) && (FIX.test(p.title.trim()) || FIX_BRANCH.test(p.branch));

const round1 = (n: number) => Math.round(n * 10) / 10;
const mean = (xs: number[]) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
function median(xs: number[]): number | null {
	if (!xs.length) return null;
	const s = [...xs].sort((a, b) => a - b);
	const m = s.length >> 1;
	return round1(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
}

/** PRs that are follow-up fixes: a fix touching a file another PR merged in the 14 days before it touched. Null without files. */
export function followUps(all: readonly PrRecord[], within: readonly PrRecord[]): PrRecord[] | null {
	if (within.some((p) => p.files === null) || all.some((p) => p.files === null)) return null;
	return within.filter((fix) => isFix(fix) && all.some((p) => p !== fix && p.merged < fix.merged && p.merged >= fix.merged - EVERY_DAYS * DAY && p.files!.some((f) => fix.files!.includes(f))));
}

/**
 * A window's trunk CI: runs, failures, the times a workflow went green to red in it, and the hours the trunk was red in
 * it. The trunk is red while its latest finished run (any workflow, by finish time) failed: a failure counts from its
 * end until the next run to finish green, in any workflow, or until now, clipped to the window and to now, so a trunk
 * already red going in counts there, and never more than the window. Cancelled and skipped runs don't count; a
 * failure and a green finishing at the same time count no red (the green is taken as the later).
 */
export function trunkHealth(runs: readonly RunRecord[] | null, span: Span, now = Infinity) {
	if (!runs) return { trunkRuns: null, trunkFailed: null, redSpells: null, hoursRed: null };
	// A spell still red is counted until now, not to the window's end (the newest window ends tomorrow).
	const [start, spanEnd] = range(span);
	const end = Math.min(spanEnd, now);
	const within = runs.filter((r) => inSpan(span, r.at));
	// Red spells: the times a workflow went from green (or its first run) to red, by start.
	const byFlow = new Map<string, RunRecord[]>();
	for (const r of [...runs].filter((r) => r.ok !== null).sort((a, b) => a.at - b.at)) byFlow.set(r.workflow, [...(byFlow.get(r.workflow) ?? []), r]);
	let spells = 0;
	for (const list of byFlow.values()) list.forEach((r, i) => { if (r.ok === false && (i === 0 || list[i - 1]!.ok !== false) && Number.isFinite(r.end) && inSpan(span, r.at)) spells++; });
	// Hours red: latest finished run only. A per-workflow spell to that workflow's own next green
	// read a monorepo of path-filtered pipelines red nearly all the time: a pipeline that failed once
	// stays quiet for weeks while every other one builds green. Any later green on the trunk ends the red.
	const done = runs.filter((r) => r.ok !== null && Number.isFinite(r.end)).sort((a, b) => a.end - b.end || Number(a.ok) - Number(b.ok));
	let red = 0;
	done.forEach((r, i) => {
		if (r.ok !== false) return;
		const from = Math.max(r.end, start);
		const to = Math.min(i + 1 < done.length ? done[i + 1]!.end : end, end);
		if (to > from) red += to - from;
	});
	return { trunkRuns: within.length, trunkFailed: within.filter((r) => r.ok === false).length, redSpells: spells, hoursRed: round1(red / HOUR) };
}

/**
 * The hero's dives' work branches, each with every time a commit named it (`work-branch`), oldest first, from HEAD's
 * history since `since` (the pull's start: the whole history can take minutes on a big hero). A feat's dives land on
 * one branch one after another, so a PR is measured from the latest naming at or before it, not the first ever.
 */
export async function plannedBranches(heroDir: string, since?: number): Promise<Map<string, number[]>> {
	const out = new Map<string, number[]>();
	const r = await git(heroDir, ["log", "--format=%x00%ct", ...(since !== undefined ? [`--since=${Math.floor(since / 1000)}`] : []), "-G", "work-branch", "-p", "--no-color", "--no-ext-diff", "HEAD", "--", "*.md"]);
	if (r.code !== 0) return out;
	let at = 0;
	for (const line of r.stdout.split("\n")) {
		if (line.startsWith("\0")) {
			at = Number(line.slice(1)) * 1000;
			continue;
		}
		const m = /^\+.*work-branch[:=]\s*["']?([^\s"',}]+)["']?/.exec(line);
		if (!m) continue;
		out.set(m[1]!, [...(out.get(m[1]!) ?? []), at]);
	}
	for (const times of out.values()) times.sort((a, b) => a - b);
	return out;
}

export function metricsOf(data: RepoData, span: Span, planned: ReadonlyMap<string, readonly number[]>, now = Infinity): { metrics: Metrics; links: { reverts: string[]; followUpFixes: string[] } } {
	const within = data.prs.filter((p) => inSpan(span, p.merged));
	const reverts = within.filter(isRevert);
	const follow = followUps(data.prs, within);
	const rounds = within.flatMap((p) => (p.rounds === null ? [] : [p.rounds]));
	const comments = within.flatMap((p) => (p.comments === null ? [] : [p.comments]));
	const overlaps = (list: readonly Span[] | undefined) => (list ?? []).some((c) => c.from < span.to && span.from < c.to);
	const cut = (list?: readonly Span[]) => overlaps(list);
	const prRuns = cut(data.capped?.prRuns) ? null : data.prRuns;
	if (cut(data.capped?.prs)) {
		// The PR list was cut after this window began: every PR number reads n/a, not a short count.
		return {
			metrics: { merged: null, reverts: null, fixes: null, followUpFixes: null, ...trunkHealth(cut(data.capped?.trunkRuns) ? null : data.trunkRuns, span, now), reviewRounds: null, reviewerComments: null, checkCatches: null, openToMerge: null, planToMerge: null, planned: 0 },
			links: { reverts: [], followUpFixes: [] },
		};
	}
	// A run on the PR's branch in its lifetime is its own, unless it ran a commit of another PR (fork PRs share branch
	// names): a commit force-pushed away still counts, it was this PR's.
	const others = new Set(data.prs.flatMap((p) => p.shas ?? []));
	const caught = prRuns ? within.filter((p) => prRuns.some((r) => r.failed && r.key === p.runKey && r.at >= p.created - HOUR && r.at <= p.merged && !(r.sha && !(p.shas ?? []).includes(r.sha) && others.has(r.sha)))).length : null;
	const plans = within.flatMap((p) => {
		// The latest plan naming the branch at or before the PR opened (else before it merged): its own dive's.
		const times = planned.get(p.branch) ?? [];
		const start = times.filter((t) => t <= p.created).pop() ?? times.filter((t) => t <= p.merged).pop();
		return start !== undefined ? [(p.merged - start) / HOUR] : [];
	});
	return {
		metrics: {
			merged: within.length, reverts: reverts.length, fixes: within.filter(isFix).length, followUpFixes: follow ? follow.length : null,
			...trunkHealth(cut(data.capped?.trunkRuns) ? null : data.trunkRuns, span, now),
			reviewRounds: mean(rounds), reviewerComments: mean(comments), checkCatches: caught,
			openToMerge: median(within.flatMap((p) => (Number.isFinite(p.created) ? [(p.merged - p.created) / HOUR] : []))),
			planToMerge: median(plans), planned: plans.length,
		},
		links: { reverts: reverts.map((p) => p.url).filter(Boolean), followUpFixes: (follow ?? []).map((p) => p.url).filter(Boolean) },
	};
}

// ---- katy's own log

export type KatyMetrics = { pilotMessages: number; questions: number; overruled: number; denied: number; declined: number; retracted: number; mootCatches: null };

/** What katy's conversation log holds about the pilot correcting katy, per span. */
export function katyMetrics(logText: string, span: Span): KatyMetrics {
	const { events } = parseLog(logText);
	const inside = (at: string) => inSpan(span, Date.parse(at));
	const questions = new Map<string, { recommended?: string; options: { id: string; label: string }[] }>();
	for (const e of events) if (e.kind === "question") questions.set(e.id, { ...(e.recommended ? { recommended: e.recommended } : {}), options: e.options });
	const m: KatyMetrics = { pilotMessages: 0, questions: 0, overruled: 0, denied: 0, declined: 0, retracted: 0, mootCatches: null };
	for (const e of events) {
		if (!("at" in e) || !inside(e.at)) continue;
		if (e.kind === "message" && e.from === "pilot") m.pilotMessages++;
		else if (e.kind === "question") m.questions++;
		else if (e.kind === "answer") {
			// Katy logs `recommended` as the recommended option's id (katy:ask): the pilot overruled it by picking another.
			const q = questions.get(e.question);
			if (q?.recommended && q.options.some((o) => o.id === e.option) && e.option !== q.recommended) m.overruled++;
		} else if (e.kind === "signal" && e.type === "approval" && e.data.outcome === "deny") m.denied++;
		else if (e.kind === "signal" && e.type === "request" && e.data.action === "find-work-decline") m.declined++;
		else if (e.kind === "withdraw" && e.retract) m.retracted++;
	}
	return m;
}

// ---- the hero's repos, baseline and newest assessment

/** The value of `key` in a doc's front matter `meta:` block (one level deep, or two with a dotted key). */
function metaValue(text: string, path: string): string | null {
	const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
	const parts = path.split(".");
	let block = head;
	let indent = "";
	for (const part of parts.slice(0, -1)) {
		const m = new RegExp(`^${indent}${part}:\\s*\\r?\\n((?:${indent}[ \\t]+.*(?:\\r?\\n|$))*)`, "m").exec(block);
		if (!m) return null;
		block = m[1]!;
		indent = /^([ \t]*)/.exec(block)?.[1] ?? "";
	}
	const last = parts[parts.length - 1]!;
	const v = new RegExp(`^${indent}${last}:[ \\t]*(.*)$`, "m").exec(block)?.[1]?.trim();
	return v ? v.replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1") : null;
}

const top = (text: string, key: string) => new RegExp(`^${key}:\\s*(.*)$`, "m").exec(/^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "")?.[1]?.trim().replace(/^"(.*)"$/, "$1") ?? null;

/** Every repo doc of the hero. */
export function repoDocs(heroDir: string): RepoDoc[] {
	const dir = join(heroDir, ".nosedive", "repos");
	let files: string[] = [];
	try {
		files = readdirSync(dir).filter((f) => f.endsWith(".md"));
	} catch {
		return [];
	}
	return files.flatMap((file) => {
		const text = readFileSync(join(dir, file), "utf8");
		const id = top(text, "id");
		const name = top(text, "name");
		if (!id || !name) return [];
		return [{ id, name, origin: metaValue(text, "meta.remotes.origin"), trunk: metaValue(text, "meta.trunk"), path: `.nosedive/repos/${file}` }];
	}).sort((a, b) => a.name.localeCompare(b.name));
}

/** The repo docs of capes the hero wears (built here), so the default list leaves them out. */
function capeRepos(heroDir: string): Set<string> {
	try {
		const list = JSON.parse(readFileSync(join(heroDir, ".nosedive", "capes", "manifest.json"), "utf8")) as { repo?: string }[];
		return new Set(list.map((c) => String(c.repo ?? "")).filter(Boolean));
	} catch {
		return new Set();
	}
}

const norm = (url: string | null | undefined) => {
	const o = parseOrigin(url);
	if (!o) return (url ?? "").trim().replace(/\.git$/, "").toLowerCase();
	return o.host === "ado" ? `ado:${o.org}/${o.project}/${o.repo}`.toLowerCase() : `gh:${o.owner}/${o.repo}`.toLowerCase();
};

export type Newest = { id: string; path: string; assessed: string; repos: string[]; until: string | null; ref: string };

/**
 * The newest `katy:assessment` doc on the report target's and the trunk's fetched tips and on HEAD, by `meta.assessed`;
 * null with none. `target` defaults to the one KATY.md's section names (the trunk without one).
 */
export async function newestAssessment(heroDir: string, trunk?: string, target?: string, opts: { now?: number; every?: number } = {}): Promise<Newest | null> {
	const t = trunk ?? (await trunkOf(heroDir));
	const to = target ?? (await qualityOf(heroDir, t).then((q) => (q ? targetOf(heroDir, q.config, t) : null)).catch(() => null))?.branch ?? t;
	return newestOn(heroDir, [...new Set([`refs/remotes/origin/${to}`, `refs/remotes/origin/${t}`]), ...(await pendingReportRefs(heroDir, opts.now ?? Date.now(), opts.every ?? EVERY_DAYS)), "HEAD"]);
}

/** Where a report for the trunk goes up: a branch of its own, its PR into the trunk (katy never pushes the trunk). */
export const REPORT_BRANCH = "nosedive/katy/assess/";
export const reportBranch = (assessed: string) => `${REPORT_BRANCH}${assessed}`;

/**
 * Where `--write` records the report branches whose PR it last found abandoned, so `due` skips them without the network.
 * Per machine (in `.nosedive/local`, never shared): another machine learns it at its own next `--write`.
 */
const abandonedFile = (heroDir: string) => join(heroDir, ".nosedive", "local", "katy", "assess", "abandoned.json");

/** The report branches `--write` last found abandoned (their newest PR closed unmerged). */
function readAbandoned(heroDir: string): Set<string> {
	const v = parseJson<unknown>(existsSync(abandonedFile(heroDir)) ? readFileSync(abandonedFile(heroDir), "utf8") : "");
	return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
}

function writeAbandoned(heroDir: string, names: Set<string>) {
	mkdirSync(dirname(abandonedFile(heroDir)), { recursive: true });
	writeFileSync(abandonedFile(heroDir), JSON.stringify([...names].sort()) + "\n");
}

/** The report branches fetched now: remote-tracking refs `--write` keeps with `--prune`. */
async function reportRefs(heroDir: string): Promise<string[]> {
	const r = await git(heroDir, ["for-each-ref", "--format=%(refname)", `refs/remotes/origin/${REPORT_BRANCH}`]);
	return r.code === 0 ? r.stdout.split("\n").filter(Boolean) : [];
}

/**
 * The report branches as origin last had them, read with no network (`due` never reaches out): the remote-tracking
 * refs `--write` fetches with `--prune` (so a branch deleted on origin is gone after its next run), less those `--write`
 * last found abandoned, and less one whose report is a cadence old or more (`every` days before `now`): a report that
 * never merged in a cadence doesn't stand for the period.
 */
async function pendingReportRefs(heroDir: string, now: number, every: number): Promise<string[]> {
	const skip = readAbandoned(heroDir);
	const out: string[] = [];
	for (const ref of await reportRefs(heroDir)) {
		if (skip.has(ref.slice("refs/remotes/origin/".length))) continue;
		const found = await newestOn(heroDir, [ref]).catch(() => null);
		if (found && (atDay(day(now)) - atDay(found.assessed)) / DAY >= every) continue;
		out.push(ref);
	}
	return out;
}

/** The newest `katy:assessment` doc on any of `refs`, by `meta.assessed`. */
async function newestOn(heroDir: string, refs: readonly string[]): Promise<Newest | null> {
	let best: Newest | null = null;
	for (const ref of refs) {
		if ((await git(heroDir, ["rev-parse", "-q", "--verify", `${ref}^{commit}`])).code !== 0) continue;
		const r = await git(heroDir, ["grep", "-l", "-E", "^kind:[[:space:]]*(katy:)?assessment[[:space:]]*$", ref, "--", "kb"]);
		for (const hit of r.stdout.split("\n").filter(Boolean)) {
			const path = hit.slice(ref.length + 1);
			const text = (await git(heroDir, ["show", `${ref}:${path}`])).stdout;
			const assessed = metaValue(text, "meta.assessed");
			if (!assessed || !isDay(assessed)) continue;
			if (best && best.assessed >= assessed) continue;
			// The repos it assessed, then those it couldn't read: the next assessment tries them all again.
			// Read from the front matter only: the findings' text can't add a repo to the next assessment.
			const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
			const assessedRepos = [...(/^ {2}repos:[ \t]*\r?\n((?: {4}- .*\r?\n?)+)/m.exec(head)?.[1] ?? "").matchAll(/^ {4}- "?([^"\r\n]+?)"?[ \t]*$/gm)].map((m) => m[1]!);
			// Those it couldn't read, but for those whose repo doc was gone: they are dropped, not tried again.
			const gone = DROPPED.map((code) => UNREAD[code]);
			const unreadRepos = [...head.matchAll(/^ {4}- repo: "?([^"\r\n]+?)"?[ \t]*\r?\n {6}why: "?([^"\r\n]*?)"?[ \t]*$/gm)].filter((m) => !gone.includes(m[2]! as never)).map((m) => m[1]!);
			const repos = [...new Set([...assessedRepos, ...unreadRepos])];
			best = { id: top(text, "id") ?? "", path, assessed, repos, until: metaValue(text, "meta.baseline.until"), ref };
		}
	}
	return best;
}

export type DueItem = {
	kind: "assessment"; due: boolean; every: number; last: { id: string; path: string; assessed: string } | null; ageDays: number | null; run: string; write: string;
	/** With KATY.md's section: the branch reports land on (and the effort it is, if one), the past reports its section there lists, katy's performance, and what the section says that katy couldn't read. */
	target?: { branch: string; effort: string | null; fetched: boolean };
	reports?: ReportLink[];
	performance?: Performance | null;
	warnings?: string[];
};

/**
 * Whether the quality assessment is due: none yet, or the newest is `every` days old (EVERY_DAYS, or the section's
 * cadence). Reads git only: no fetch, no network.
 */
export async function assessmentDue(heroDir: string, now = Date.now(), quality?: Quality | null): Promise<DueItem> {
	const trunk = await trunkOf(heroDir).catch(() => "main");
	const target = quality ? await targetOf(heroDir, quality.config, trunk).catch(() => ({ branch: trunk, effort: null })) : null;
	let last: Newest | null = null;
	try {
		last = await newestAssessment(heroDir, trunk, target?.branch ?? trunk, { now, every: quality?.config.cadenceDays ?? EVERY_DAYS });
	} catch {
		last = null;
	}
	const every = quality?.config.cadenceDays ?? EVERY_DAYS;
	const age = last ? Math.floor((atDay(day(now)) - atDay(last.assessed)) / DAY) : null;
	const item: DueItem = {
		kind: "assessment", due: age === null || age >= every, every,
		last: last ? { id: last.id, path: last.path, assessed: last.assessed } : null, ageDays: age,
		run: "nosedive katy:assess", write: "nosedive katy:assess --write <file>",
	};
	if (!quality || !target) return item;
	const ref = `refs/remotes/origin/${target.branch}`;
	const fetched = (await git(heroDir, ["rev-parse", "-q", "--verify", `${ref}^{commit}`])).code === 0;
	const reports = fetched ? await reportsOn(heroDir, ref) : [];
	return { ...item, target: { ...target, fetched }, reports, performance: fetched ? await performanceOn(heroDir, ref, reports) : null, warnings: quality.config.warnings };
}

/**
 * The periodic chores katy owns, for onboard and status: the quality assessment only when the hero opted in, by a
 * `## Quality assessment` section in its root KATY.md; none without one.
 */
export async function dueChores(heroDir: string, now = Date.now()): Promise<DueItem[]> {
	const quality = await qualityOf(heroDir).catch(() => null);
	return quality ? [await assessmentDue(heroDir, now, quality)] : [];
}

// ---- KATY.md's section: the opt-in, the parameters, the target branch, the past reports

export type Quality = { config: QualityConfig; /** The section's config text (no Reports list), to copy to a target branch that has none. */ section: string; source: "trunk" | "checkout" };

/**
 * The hero's `## Quality assessment` section: the trunk's fetched KATY.md's (the config every pilot shares), else the
 * checkout's (a hero with no origin, or a section not pushed yet); null when neither has one, so katy doesn't assess.
 */
export async function qualityOf(heroDir: string, trunk?: string): Promise<Quality | null> {
	const t = trunk ?? (await trunkOf(heroDir));
	const onTrunk = await git(heroDir, ["show", `refs/remotes/origin/${t}:KATY.md`]);
	const fromTrunk = onTrunk.code === 0 ? findSection(onTrunk.stdout) : null;
	if (fromTrunk) return { config: parseConfig(fromTrunk), section: configText(fromTrunk), source: "trunk" };
	const path = join(heroDir, "KATY.md");
	const local = existsSync(path) ? findSection(readFileSync(path, "utf8")) : null;
	return local ? { config: parseConfig(local), section: configText(local), source: "checkout" } : null;
}

/**
 * The branch reports land on: the section's `Reports to`, an effort's name meaning its branch (an effort root on HEAD,
 * the trunk or an effort branch on origin), else a branch by that name; the trunk without one.
 */
export async function targetOf(heroDir: string, config: QualityConfig, trunk: string): Promise<{ branch: string; effort: string | null }> {
	const want = config.reportsTo;
	if (!want || want === trunk) return { branch: trunk, effort: null };
	const effortRefs = (await out1(heroDir, ["for-each-ref", "--format=%(refname)", "refs/remotes/origin/nosedive/katy/effort/", "refs/remotes/origin/nosedive/effort/"]))?.split("\n").filter(Boolean) ?? [];
	for (const rev of ["HEAD", `refs/remotes/origin/${trunk}`, ...effortRefs]) {
		if ((await git(heroDir, ["rev-parse", "-q", "--verify", `${rev}^{commit}`])).code !== 0) continue;
		const hit = (await effortsAt(heroDir, rev).catch(() => [])).find((e) => e.name === want);
		// An effort doc's branch is checked as the section's own value is: no `HEAD`, full ref or glob.
		if (hit && branchName(hit.branch) === hit.branch) return { branch: hit.branch, effort: hit.name };
	}
	return { branch: want, effort: null };
}

/** The past reports a ref's KATY.md section lists, newest first, read with git: no checkout of that branch. */
export async function reportsOn(heroDir: string, ref: string): Promise<ReportLink[]> {
	const r = await git(heroDir, ["show", `${ref}:KATY.md`]);
	return r.code === 0 ? parseReports(findSection(r.stdout)) : [];
}

// ---- headline numbers: what katy reads of its own performance

/** One headline number: this period's, and the baseline's per 14 days. */
export type Pair = { period: number | null; baseline: number | null };
export const HEADLINE = ["merged", "revertsPer100", "fixesPer100", "catchesPer100", "hoursRed", "overruled"] as const;
export type Headline = Record<(typeof HEADLINE)[number], Pair>;
/** Whether more is better (merged), worse (reverts, fixes, hours red, overruled), or neither (catches: the checks did their job, but there was a break to catch). */
const BETTER: Record<(typeof HEADLINE)[number], 1 | -1 | 0> = { merged: 1, revertsPer100: -1, fixesPer100: -1, catchesPer100: 0, hoursRed: -1, overruled: -1 };

/** The report's headline: every repo's newest window summed against the baseline's per 14 days, rates from summed counts. */
export function headlineOf(p: Pull): Headline {
	const spanDays = (span: Span) => (atDay(span.to) - atDay(span.from)) / DAY;
	const baseScale = (() => {
		const d = (atDay(p.baseline.until) - atDay(p.baseline.from)) / DAY;
		return d > 0 ? EVERY_DAYS / d : 1;
	})();
	const last = p.windows[p.windows.length - 1];
	const periodScale = last && spanDays(last) >= 7 ? EVERY_DAYS / spanDays(last) : 1;
	const sum = (pick: (m: Metrics) => number | null, which: "baseline" | "period") => {
		const xs = p.repos.map((r) => (which === "baseline" ? r.baseline : r.windows[r.windows.length - 1])).map((m) => (m ? pick(m) : null)).filter((x): x is number => x !== null);
		return xs.length ? xs.reduce((a, b) => a + b, 0) : null;
	};
	const rate = (pick: (m: Metrics) => number | null, which: "baseline" | "period") => {
		// Only repos that have both the count and merged PRs: a rate never mixes a repo's n/a in.
		const rows = p.repos.map((r) => (which === "baseline" ? r.baseline : r.windows[r.windows.length - 1])).filter((m): m is Metrics => !!m && m.merged !== null && pick(m) !== null);
		const merged = rows.reduce((a, m) => a + m.merged!, 0);
		return rows.length ? (merged ? round1((100 * rows.reduce((a, m) => a + pick(m)!, 0)) / merged) : 0) : null;
	};
	const scaled = (n: number | null, k: number) => (n === null ? null : round1(n * k));
	const pair = (pick: (m: Metrics) => number | null, per100: boolean): Pair => per100
		? { period: rate(pick, "period"), baseline: rate(pick, "baseline") }
		: { period: scaled(sum(pick, "period"), periodScale), baseline: scaled(sum(pick, "baseline"), baseScale) };
	return {
		merged: pair((m) => m.merged, false),
		revertsPer100: pair((m) => m.reverts, true),
		fixesPer100: pair((m) => m.fixes, true),
		catchesPer100: pair((m) => m.checkCatches, true),
		hoursRed: pair((m) => m.hoursRed, false),
		overruled: p.katy ? { period: scaled(p.katy.windows[p.katy.windows.length - 1]?.overruled ?? null, periodScale), baseline: scaled(p.katy.baseline.overruled, baseScale) } : { period: null, baseline: null },
	};
}

/** A report doc's `meta.headline`, as `--write` writes it (one JSON mapping per line); null without one. */
export function readHeadline(text: string): Headline | null {
	const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
	const block = /^ {2}headline:[ \t]*\r?\n((?: {4}\S.*(?:\r?\n|$))+)/m.exec(head)?.[1];
	if (!block) return null;
	const out = {} as Headline;
	for (const key of HEADLINE) {
		const v = parseJson<Pair>(new RegExp(`^ {4}${key}: (\\{.*\\})[ \t]*$`, "m").exec(block)?.[1] ?? "");
		const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
		out[key] = { period: num(v?.period), baseline: num(v?.baseline) };
	}
	return out;
}

export type Trend = { metric: (typeof HEADLINE)[number]; series: (number | null)[]; baseline: number | null; last: number | null; vs: "better" | "worse" | "flat" | "up" | "down" | "n/a" };
export type Performance = {
	last: { assessed: string; path: string; partial: boolean; headline: Headline } | null;
	/** Each headline number across the listed reports, oldest first, the last said against the baseline. */
	trend: Trend[];
	/** Listed reports the target branch doesn't hold (a typo, a dropped doc). */
	missing: string[];
	say: string;
};

/** Up to this many past reports make the trend. */
export const TREND_REPORTS = 6;

/** The last report's headline and the trend across the listed reports, read with git from `ref`. */
export async function performanceOn(heroDir: string, ref: string, reports: readonly ReportLink[]): Promise<Performance | null> {
	if (!reports.length) return null;
	const read: { link: ReportLink; headline: Headline | null; partial: boolean }[] = [];
	const missing: string[] = [];
	for (const link of reports.slice(0, TREND_REPORTS)) {
		const r = await git(heroDir, ["show", `${ref}:${link.path}`]);
		if (r.code !== 0) {
			missing.push(link.path);
			continue;
		}
		read.push({ link, headline: readHeadline(r.stdout), partial: /^ {2}partial:[ \t]*true[ \t]*$/m.test(r.stdout) });
	}
	const withNumbers = read.filter((x) => x.headline);
	const newest = withNumbers[0];
	if (!newest) return { last: null, trend: [], missing, say: "The listed reports hold no headline numbers yet (written before katy:assess wrote them): the next report starts the trend." };
	const series = [...withNumbers].reverse();
	const trend: Trend[] = HEADLINE.map((metric) => {
		const xs = series.map((x) => x.headline![metric].period);
		const last = newest.headline![metric].period;
		const baseline = newest.headline![metric].baseline;
		let vs: Trend["vs"] = "n/a";
		if (last !== null && baseline !== null) {
			const flat = Math.abs(last - baseline) <= Math.max(0.1 * Math.abs(baseline), 0.05);
			const up = last > baseline;
			vs = flat ? "flat" : BETTER[metric] === 0 ? (up ? "up" : "down") : (up === (BETTER[metric] === 1) ? "better" : "worse");
		}
		return { metric, series: xs, baseline, last, vs };
	});
	const word = (t: Trend) => `${t.metric} ${t.last} vs ${t.baseline} (${t.vs})`;
	const said = trend.filter((t) => t.vs !== "n/a");
	return {
		last: { assessed: newest.link.assessed, path: newest.link.path, partial: newest.partial, headline: newest.headline! },
		trend, missing,
		say: `Last report ${newest.link.assessed}${newest.partial ? " (partial)" : ""}, against the baseline per 14 days: ${said.length ? said.map(word).join("; ") : "no number to compare"}.`,
	};
}

/** The day katy came to the hero: the first commit of its `katy` repo doc, else of KATY.md; null with neither. */
export async function katySince(heroDir: string): Promise<string | null> {
	const katy = repoDocs(heroDir).find((r) => r.name === "katy");
	for (const path of [katy?.path, "KATY.md"]) {
		if (!path) continue;
		const out = await out1(heroDir, ["log", "--diff-filter=A", "--format=%cs", "--reverse", "HEAD", "--", path]);
		const first = out?.split("\n")[0]?.trim();
		if (first && isDay(first)) return first;
	}
	return null;
}

// ---- the pull

export type RepoResult = {
	repo: string; id: string; provider: "gh" | "az"; trunk: string;
	baseline: Metrics; windows: Metrics[];
	/** This period's (the newest window's) reverts and follow-up fixes: links to the repo's own PRs. */
	links: { reverts: string[]; followUpFixes: string[] };
	notes: string[];
};
/** A repo the pull couldn't read: `code` is what the report says; `why`, the detail, is for katy only. */
export type UnreadRepo = { repo: string; why: string; code: Unread };
export type Pull = {
	assessed: string; every: number; baseline: { from: string; until: string }; windows: Span[]; period: Span;
	repos: RepoResult[]; unread: UnreadRepo[];
	katy: { baseline: KatyMetrics; windows: KatyMetrics[] } | null;
	/** Origins (normalized) the write-up may link to: the assessed repos' and the hero's own. */
	hosts: string[];
	/** Set when the time budget ran out: a repo it didn't start is unread (`budget`), a slice it didn't read is n/a. */
	partial?: boolean;
};

/** Repos read at once. */
export const CONCURRENCY = 3;

export type PullOpts = {
	now?: number; repos?: string[]; baselineUntil?: string; sources?: { gh: QualitySource; az: QualitySource }; run?: Runner;
	/** KATY.md's section (read from git when left out; null for none). */
	quality?: Quality | null;
	/** A line on what the pull reads now: katy:assess writes it to stderr. */
	progress?: (line: string) => void;
	/** The time budget, ms (the section's, else 8 minutes). */
	budgetMs?: number;
	concurrency?: number;
};

export function draftDir(hero: Hero) {
	return join(hero.local, "katy", "assess");
}

/** Runs the pull: every repo read (or listed as unread), each window's metrics, kept as the draft `--write` renders. */
export async function pull(hero: Hero, opts: PullOpts = {}): Promise<Pull & { draft: string }> {
	const now = opts.now ?? Date.now();
	const dir = draftDir(hero);
	const sources = opts.sources ?? { gh: ghSource(opts.run), az: azSource(opts.run, join(dir, "cache")) };
	const quality = opts.quality !== undefined ? opts.quality : await qualityOf(hero.dir).catch(() => null);
	const trunk = await trunkOf(hero.dir).catch(() => "main");
	const target = quality ? await targetOf(hero.dir, quality.config, trunk).catch(() => null) : null;
	const newest = await newestAssessment(hero.dir, trunk, target?.branch ?? trunk).catch(() => null);
	const progress = opts.progress ?? (() => {});
	const all = repoDocs(hero.dir);
	const ownUrl = await out1(hero.dir, ["config", "--get", "remote.origin.url"]);
	const own = norm(ownUrl);
	const unread: UnreadRepo[] = [];
	let chosen: RepoDoc[];
	// --repos, else the section's Repos, else the newest assessment's, else every implementation repo doc.
	const named = opts.repos?.length ? opts.repos : quality?.config.repos?.length ? quality.config.repos : null;
	if (named) {
		chosen = [];
		for (const want of named) {
			const hit = all.find((r) => r.name === want || r.id === want);
			if (hit) chosen.push(hit);
			else unread.push({ repo: want, why: UNREAD["no-doc"], code: "no-doc" });
		}
	} else if (newest?.repos.length) {
		chosen = newest.repos.flatMap((name) => all.find((r) => r.name === name) ?? (unread.push({ repo: name, why: UNREAD["doc-gone"], code: "doc-gone" }), []));
	} else {
		const capes = capeRepos(hero.dir);
		chosen = all.filter((r) => r.origin && norm(r.origin) !== own && !capes.has(r.id));
	}
	const until = opts.baselineUntil ?? quality?.config.adopted ?? newest?.until ?? (await katySince(hero.dir));
	if (!until || !isDay(until)) throw new KatyError("katy can't tell when it came to this hero (no katy repo doc or KATY.md in its history): give --baseline-until <YYYY-MM-DD>, the day pilots began relying on katy.", 400, "invalid");
	if (atDay(until) > now) throw new KatyError(`--baseline-until ${until} is in the future.`, 400, "invalid");
	const baseline: Span = { from: day(atDay(until) - BASELINE_DAYS * DAY), to: until };
	const windows = windowsFor(until, now);
	const since = atDay(baseline.from) - EVERY_DAYS * DAY;
	const planned = await plannedBranches(hero.dir, since);
	const hosts = new Set<string>();
	// Up to CONCURRENCY repos at once, each said on stderr as it starts and ends, until the time budget runs out (by the
	// wall clock): a repo not started by then is unread (`budget`); one under way stops at its next slice, and what it
	// didn't read reads n/a. Results keep the list's order.
	const budgetMs = opts.budgetMs ?? quality?.config.budgetMs ?? DEFAULT_BUDGET_MS;
	const started = Date.now();
	const ctl: PullCtl = { progress, deadline: started + budgetMs };
	const slots: ({ ok: RepoResult } | { unread: UnreadRepo } | null)[] = chosen.map(() => null);
	let partial = false;
	let next = 0;
	const secs = () => Math.round((Date.now() - started) / 1000);
	const lanes = Math.max(1, Math.min(opts.concurrency ?? CONCURRENCY, chosen.length));
	progress(`katy:assess: ${chosen.length} repo${chosen.length === 1 ? "" : "s"}, ${lanes} at a time, budget ${Math.round(budgetMs / 1000)}s; baseline ${baseline.from}..${until}, ${windows.length} window${windows.length === 1 ? "" : "s"}`);
	const worker = async () => {
		for (let i = next++; i < chosen.length; i = next++) {
			const repo = chosen[i]!;
			const source = sourceFor(repo.origin, sources);
			if (!("read" in source)) {
				slots[i] = { unread: { repo: repo.name, ...source } };
				continue;
			}
			if (late(ctl)) {
				partial = true;
				progress(`${repo.name}: not started, the budget ran out (${secs()}s)`);
				slots[i] = { unread: { repo: repo.name, why: UNREAD.budget, code: "budget" } };
				continue;
			}
			progress(`${repo.name} (${source.name}): reading (${secs()}s)`);
			const read = await source.read(repo, since, [baseline, ...windows], ctl);
			if (!read.ok) {
				progress(`${repo.name}: unread, ${read.code} (${secs()}s)`);
				slots[i] = { unread: { repo: repo.name, why: read.why, code: read.code } };
				continue;
			}
			if (read.data.partial) partial = true;
			progress(`${repo.name}: ${read.data.partial ? "partly read, the budget ran out" : "read"} (${secs()}s)`);
			const per = windows.map((w) => metricsOf(read.data, w, planned, now));
			slots[i] = { ok: {
				repo: repo.name, id: repo.id, provider: source.name, trunk: read.data.trunk,
				// Plan to merge is katy-era only: the baseline gets no dives' plans (a hero's dives may predate katy).
				baseline: metricsOf(read.data, baseline, new Map(), now).metrics, windows: per.map((p) => p.metrics),
				links: per[per.length - 1]?.links ?? { reverts: [], followUpFixes: [] }, notes: read.data.notes,
			} };
		}
	};
	await Promise.all(Array.from({ length: lanes }, worker));
	const repos: RepoResult[] = [];
	chosen.forEach((repo, i) => {
		const slot = slots[i];
		if (slot && "ok" in slot) {
			hosts.add(norm(repo.origin));
			repos.push(slot.ok);
		} else if (slot) unread.push(slot.unread);
	});
	progress(`katy:assess: done in ${secs()}s, ${repos.length} read, ${unread.length} unread${partial ? ", partial" : ""}`);
	let katy: Pull["katy"] = null;
	try {
		const text = readFileSync(join(hero.local, "katy", "log.jsonl"), "utf8");
		katy = { baseline: katyMetrics(text, baseline), windows: windows.map((w) => katyMetrics(text, w)) };
	} catch { /* no log here */ }
	const result: Pull = {
		assessed: day(now), every: quality?.config.cadenceDays ?? EVERY_DAYS, baseline: { from: baseline.from, until }, windows, period: windows[windows.length - 1] ?? { from: until, to: day(now) },
		repos, unread, katy, hosts: [...hosts, ...(parseOrigin(ownUrl) && !hosts.has(own) ? [own] : [])],
		...(partial ? { partial } : {}),
	};
	mkdirSync(dir, { recursive: true });
	const draft = join(dir, `${result.assessed}.json`);
	writeFileSync(draft, JSON.stringify(result, null, "\t") + "\n");
	writeFileSync(join(dir, "latest.json"), JSON.stringify({ draft, at: now }) + "\n");
	return { ...result, draft };
}

// ---- what the report may say

/** Patterns no report may hold: keys, tokens, private keys, connection strings, password assignments, JWTs. */
const SECRET: [RegExp, string][] = [
	[/-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/, "a private key"],
	[/\bglpat-[A-Za-z0-9_-]{20,}/, "a GitLab token"],
	[/\b[0-9a-f]{32}\b/i, "a 32-hex key"],
	[/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/, "a GitHub token"],
	[/\bxox[abposr]-[A-Za-z0-9-]{10,}/, "a Slack token"],
	[/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, "an AWS key"],
	[/\bAIza[0-9A-Za-z_-]{35}\b/, "a Google API key"],
	[/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/, "an API key"],
	[/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "a JWT"],
	[/(?:AccountKey|SharedAccessKey|SharedAccessSignature|sig)=[A-Za-z0-9%+/=]{16,}/i, "a connection string or SAS"],
	[/\b(?:password|passwd|pwd|secret|token|api[_-]?key|client[_-]?secret)\b\s*[:=]\s*\S+/i, "a credential assignment"],
	[/\b(?:Bearer|Basic|token)\s+(?=[A-Za-z0-9._~+/=-]*\d)[A-Za-z0-9._~+/=-]{16,}/i, "an authorization header"],
	[/[A-Za-z0-9+/_=-]{40,}/, "a long high-entropy string"],
];
const LONG = "a long high-entropy string";

const safeDecode = (part: string) => {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
};

/** A line percent-decoded, as far as it decodes: `password%3Dhunter2` is still a password. */
const decoded = (line: string) => {
	try {
		return decodeURIComponent(line);
	} catch {
		return line.replace(/%([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
	}
};

/** The cape's own hint links, which a report may hold in its Unread section: katy:pr's "install gh" hint. */
export const CAPE_LINKS: readonly string[] = ["https://cli.github.com"];

/**
 * Anything a markdown renderer may turn into a link: a URL of any scheme in any case (`HTTPS://`, `ftp://`), a bare
 * `www.` host, and a scheme-relative `//host` in a link target or at a word's start.
 */
/**
 * A text's markdown link destinations, each at its offset: `[x](dest)` and `![x](dest)` (a line break allowed after
 * `](`, the destination read with balanced parentheses as CommonMark reads it), `[x]: dest` (in a list item or quote
 * too, a line break allowed after the colon) and `<scheme:dest>`.
 */
function destinations(text: string): { dest: string; at: number }[] {
	const out: { dest: string; at: number }[] = [];
	const read = (from: number) => {
		if (text[from] === "<") {
			const close = text.indexOf(">", from);
			return text.slice(from + 1, close < 0 ? undefined : close);
		}
		let depth = 0;
		let end = from;
		for (; end < text.length; end++) {
			const c = text[end]!;
			if (/\s/.test(c)) break;
			if (c === "\\") { end++; continue; }
			if (c === "(") depth++;
			else if (c === ")") { if (depth === 0) break; depth--; }
		}
		return text.slice(from, end);
	};
	for (const m of text.matchAll(/\]\([ \t]*\n?[ \t]*/g)) out.push({ dest: read(m.index! + m[0].length), at: m.index! });
	for (const m of text.matchAll(/^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+|>[ \t]*)*\[[^\]\n]+\]:[ \t]*\n?[ \t]*/gm)) out.push({ dest: read(m.index! + m[0].length), at: m.index! });
	for (const m of text.matchAll(/<([a-z][a-z0-9+.-]*:[^>\s]*)>/gi)) out.push({ dest: m[1]!, at: m.index! });
	// A reference definition whose label the pattern above can't bound (an escaped `]`, a label over two lines): any
	// `]:` followed by what reads as a link (a scheme, `/`, `\`, `www.`) is a destination too.
	for (const m of text.matchAll(/\]:[ \t]*\n?[ \t]*(?=[a-z][a-z0-9+.-]*:|[/\\]|www\.)/gi)) out.push({ dest: read(m.index! + m[0].length), at: m.index! });
	return out.filter((one) => one.dest);
}

const LINK = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s)>\]"']+|(?<![a-z0-9.-])www\.[^\s)>\]"']+|(?:^|[\s(<"'=_*~])\/\/[^\s/)>\]"']+[^\s)>\]"']*/gi;

export type Unsafe = { line: number; why: string };

/**
 * Why a write-up can't go in a report anyone may see, line by line: a secret-like string (or one katy redacts), an email
 * address, a code block, a block quote, a link to anywhere but the assessed repos (and the cape's own hint links), or too long.
 */
export function unsafeLines(text: string, allowed: { hosts: readonly string[]; secrets?: readonly string[]; long?: boolean }): Unsafe[] {
	const out: Unsafe[] = [];
	if (text.length > MAX_WRITEUP) out.push({ line: 0, why: `it is ${text.length} characters, over ${MAX_WRITEUP}: keep findings short` });
	// The assessed repos' own owner, project and repo names: a long one in a link to it is no key.
	const names = new Set(allowed.hosts.flatMap((host) => host.replace(/^[a-z]+:/, "").split("/")));
	// A lone CR ends a line too, as markdown reads it: every check sees the lines as they render.
	text = text.replace(/\r\n?/g, "\n");
	const lines = text.split("\n");
	// Link destinations are read over the whole text (one may start on the line after `](`), as it renders.
	const rendered = lines.map((raw) => raw.replace(/\\([!-/:-@[-`{-~])/g, "$1")).join("\n");
	const reported = new Map<number, Set<string>>();
	for (const { dest, at } of destinations(rendered)) {
		if (dest.startsWith("#") || linkAllowed(dest, allowed.hosts) || CAPE_LINKS.includes(dest.replace(/[.,;:]+$/, ""))) continue;
		const n = rendered.slice(0, at).split("\n").length;
		const seen = reported.get(n) ?? new Set<string>();
		if (seen.has(dest)) continue;
		reported.set(n, seen.add(dest));
		out.push({ line: n, why: `it links to ${dest.slice(0, 80)}, not one of the assessed repos or the hero` });
	}
	lines.forEach((raw, i) => {
		const n = i + 1;
		// Checked as it renders: markdown drops a backslash before punctuation (`https\://`, `ghp\_`, `password\=`).
		const line = raw.replace(/\\([!-/:-@[-`{-~])/g, "$1");
		// The secret checks read the whole line, links included (a token in a URL's path or query is still a token), and its
		// percent-decoded form. Only a commit's 40- or 64-hex sha in a link to an assessed repo is spared the length check.
		// In a link to an assessed repo the length check reads each path segment on its own (a long repo path isn't a key).
		const shas = line.replace(/\bhttps:\/\/[^\s)>\]]+/gi, (url) => (linkAllowed(url, allowed.hosts) ? url.replace(/\/commits?\/(?:[0-9a-f]{64}|[0-9a-f]{40})(?![0-9A-Za-z])/g, "/commit/sha").split("/").filter((part) => !names.has(safeDecode(part).toLowerCase())).join(" ") : url));
		const seen = new Set<string>();
		for (const form of [raw, line, decoded(line)]) {
			for (const [re, what] of SECRET) {
				if (seen.has(what) || (what === LONG && (allowed.long === false || /^\s*[-=_*]+\s*$/.test(form))) || !re.test(what === LONG ? (form === line ? shas : decoded(shas)) : form)) continue;
				seen.add(what);
				out.push({ line: n, why: `it looks like ${what}` });
			}
		}
		for (const secret of allowed.secrets ?? []) if (secret.length >= 8 && (line.includes(secret) || decoded(line).includes(secret))) out.push({ line: n, why: "it holds a secret katy redacts" });
		if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(line) || /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(decoded(line))) out.push({ line: n, why: "it holds an email address" });
		// A list item's marker doesn't hide a fence or a quote: `- > ...` renders as a quote.
		const item = line.replace(/^\s*(?:(?:[-*+]|\d+[.)])\s+)+/, "");
		// An indented code block: 4 or more columns in, after a blank line (or first), and not a list item.
		const indented = /^(?: {4,}| {0,3}\t)\s*\S/.test(line) && (i === 0 || !lines[i - 1]!.trim()) && !/^\s+(?:[-*+]|\d+[.)])\s/.test(line);
		if (/^\s*(?:```|~~~)/.test(item) || indented) out.push({ line: n, why: "it is code: findings are prose, counts and links" });
		if (/^\s*>/.test(item)) out.push({ line: n, why: "it quotes: no PR, comment or chat text goes in a report" });
		// Raw HTML can link or load anything (`<a href>`, `<img src>`, entity-encoded schemes): findings are markdown only.
		if (/<(?![a-z][a-z0-9+.-]*:)\/?[a-z!][^>]*>|&(?:#x?[0-9a-f]+|[a-z][a-z0-9]*);/i.test(line)) out.push({ line: n, why: "it holds HTML or an HTML entity: findings are markdown prose, counts and links" });
		// Every markdown link destination (inline, reference or autolink) must be a link to an assessed repo, the hero or a
		// cape hint, or an in-page anchor: browsers resolve `http:host`, `/\\host` and `\\\\host` to other hosts.
		const named = reported.get(n) ?? new Set<string>();
		for (const m of line.matchAll(LINK)) {
			const url = m[0].trim().replace(/^[(<]/, "");
			if (!named.has(url) && ![...named].some((dest) => dest.startsWith(url)) && !linkAllowed(url, allowed.hosts) && !CAPE_LINKS.includes(url.replace(/[.,;:]+$/, ""))) out.push({ line: n, why: `it links to ${url.slice(0, 80)}, not one of the assessed repos or the hero` });
		}
	});
	return out;
}

/** A URL to one of the assessed repos (by normalized origin): their PRs, runs, commits. */
export function linkAllowed(url: string, hosts: readonly string[]): boolean {
	// Scheme and host in any case are the same place: `HTTPS://GitHub.com/...` is GitHub's.
	const u = url.replace(/[.,;:]+$/, "").replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, (head) => head.toLowerCase());
	// A dot segment, plain or encoded, can climb out of the repo a browser resolves the link under.
	if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$|[?#])/i.test(u.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, ""))) return false;
	const gh = /^https:\/\/github\.com\/([^/]+)\/([^/#?]+)/.exec(u);
	if (gh) return hosts.includes(`gh:${gh[1]}/${gh[2]}`.toLowerCase());
	const ado = /^https:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_(?:git\/([^/#?]+)|build)/.exec(u);
	if (ado) {
		const [org, project, repo] = [ado[1]!, ado[2]!, ado[3]].map((x) => (x === undefined ? x : safeDecode(x)));
		return repo ? hosts.includes(`ado:${org}/${project}/${repo}`.toLowerCase()) : hosts.some((h) => h.startsWith(`ado:${org}/${project}/`.toLowerCase()));
	}
	return false;
}

// ---- the report

const pct = (n: number | null, of: number | null) => (n === null || of === null ? "n/a" : of ? `${round1((100 * n) / of)}` : "0");
const val = (n: number | null) => (n === null ? "n/a" : String(n));

/** Rows of one repo's table: a label and how to read each Metrics as text. */
/** A count shown per 14 days (`k`, the column's scale): rates read the raw counts, never scaled and rounded ones. */
const n14 = (n: number | null, k: number) => (n === null ? "n/a" : String(round1(n * k)));
const ROWS: [string, (m: Metrics, k: number) => string][] = [
	["Merged PRs", (m, k) => n14(m.merged, k)],
	["Reverts per 100 merged", (m) => pct(m.reverts, m.merged)],
	["Fix PRs per 100 merged", (m) => pct(m.fixes, m.merged)],
	["Follow-up fixes per 100 merged", (m) => pct(m.followUpFixes, m.merged)],
	["Trunk CI runs failed (of runs)", (m, k) => (m.trunkRuns === null ? "n/a" : `${n14(m.trunkFailed, k)} of ${n14(m.trunkRuns, k)}`)],
	["Trunk red spells", (m, k) => n14(m.redSpells, k)],
	["Trunk hours red", (m, k) => n14(m.hoursRed, k)],
	["Review rounds per PR", (m) => val(m.reviewRounds)],
	["Reviewer comments per PR", (m) => val(m.reviewerComments)],
	["PR CI catches per 100 merged", (m) => pct(m.checkCatches, m.merged)],
	["Median hours open to merge", (m) => val(m.openToMerge)],
	["Median hours plan to merge (dives)", (m, k) => (m.planToMerge === null ? "n/a" : `${m.planToMerge} (${n14(m.planned, k)})`)],
];

const KATY_ROWS: [string, (m: KatyMetrics, k: number) => string][] = [
	["Pilot messages", (m, k) => n14(m.pilotMessages, k)],
	["Questions katy asked", (m, k) => n14(m.questions, k)],
	["Recommendations overruled", (m, k) => n14(m.overruled, k)],
	["Approvals denied", (m, k) => n14(m.denied, k)],
	["Proposals declined", (m, k) => n14(m.declined, k)],
	["Messages retracted", (m, k) => n14(m.retracted, k)],
	["Moot catches", () => "not logged"],
];

const short = (s: Span) => `${s.from.slice(5)}..${s.to.slice(5)}`;

function table<T>(rows: [string, (m: T, k: number) => string][], baseline: T, windows: T[], spans: Span[], scales: { baseline: number; windows: number[] }): string {
	const head = ["", "Baseline per 14 days", ...spans.map((s, i) => (i === spans.length - 1 ? `**${short(s)}**` : short(s)))];
	const lines = [`| ${head.join(" | ")} |`, `| ${head.map((_, i) => (i ? "---:" : "---")).join(" | ")} |`];
	for (const [label, get] of rows) lines.push(`| ${[label, get(baseline, scales.baseline), ...windows.map((w, i) => get(w, scales.windows[i] ?? 1))].join(" | ")} |`);
	return lines.join("\n");
}

const prLink = (url: string) => `[#${/(\d+)\/?$/.exec(url)?.[1] ?? "?"}](${url})`;

/** The report doc: front matter of katy's `katy:assessment` kind, katy's findings, then the cape's numbers. */
export function renderReport(p: Pull, writeUp: string, ids: { id: string; heroRoot: string | null }): { path: string; name: string; text: string } {
	const name = `quality-${p.assessed}`;
	const baseDays = (atDay(p.baseline.until) - atDay(p.baseline.from)) / DAY;
	// A shorter oldest window (7 to 13 days) is shown per 14 days too; one under 7 days (a first report, the day katy
	// came) is shown as it is: a few hours times 14 would say nothing.
	const spanDays = (span: Span | undefined) => (span ? (atDay(span.to) - atDay(span.from)) / DAY : EVERY_DAYS);
	const scales = { baseline: baseDays > 0 ? EVERY_DAYS / baseDays : 1, windows: p.windows.map((w) => (spanDays(w) >= 7 ? EVERY_DAYS / spanDays(w) : 1)) };
	const repos = p.repos.map((r) => r.repo);
	const merged = p.repos.reduce((n, r) => n + (r.windows[r.windows.length - 1]?.merged ?? 0), 0);
	// Unread repos by their code's fixed text only; a name no repo doc has is no repo of the hero's, so it is left out.
	const unread = p.unread.filter((u) => !NOT_A_REPO.includes(u.code)).map((u) => ({ repo: u.repo, why: (u.code && UNREAD[u.code]) || "it couldn't be read" }));
	const gist = `Quality assessment ${p.period.from}..${p.period.to} of ${repos.length ? repos.join(", ") : "no readable repo"}: ${merged} merged PR${merged === 1 ? "" : "s"} this period against the pre-katy baseline ${p.baseline.from}..${p.baseline.until}`;
	const fm = [
		"---", "kind: katy:assessment", `id: ${ids.id}`, `name: ${name}`, `gist: ${JSON.stringify(gist)}`, "meta:",
		`  assessed: "${p.assessed}"`, `  every: ${p.every}`,
		"  period:", `    from: "${p.period.from}"`, `    to: "${p.period.to}"`,
		"  baseline:", `    from: "${p.baseline.from}"`, `    until: "${p.baseline.until}"`,
		...(repos.length ? ["  repos:", ...repos.map((r) => `    - ${JSON.stringify(r)}`)] : ["  repos: []"]),
		...(unread.length ? ["  unread:", ...unread.flatMap((u) => [`    - repo: ${JSON.stringify(u.repo)}`, `      why: ${JSON.stringify(u.why)}`])] : []),
		// The headline numbers katy reads back on onboard, as its performance and trend: one JSON mapping per line.
		"  headline:", ...Object.entries(headlineOf(p)).map(([k, v]) => `    ${k}: ${JSON.stringify(v)}`),
		...(p.partial ? ["  partial: true"] : []),
		...(ids.heroRoot ? ["links:", `  - ${ids.heroRoot}:`, "      rel: assesses"] : []),
		"---",
	];
	const body = [
		"", `# Quality assessment ${p.period.from} to ${p.period.to}`, "",
		"## Findings", "", writeUp.trim() || "- No findings written.", "",
		"## Numbers", "",
		...(p.partial ? ["Partial: the pull's time budget ran out, so what it didn't read reads n/a and a repo it didn't start is under Unread.", ""] : []),
		`Each column is a 14-day window since katy came (the last, in bold, this period), against the ${BASELINE_DAYS} days before ${p.baseline.until}, its counts (and a shorter first window's) shown per 14 days so the columns compare. Counts and rates only; n/a where the host can't say. Pulled by \`katy:assess\`, defined in the \`katy:assessment\` kind's About.`,
	];
	for (const r of p.repos) {
		body.push("", `### ${r.repo} (${r.provider}, ${r.trunk})`, "", table(ROWS, r.baseline, r.windows, p.windows, scales));
		const links = [
			r.links.reverts.length ? `reverts ${r.links.reverts.map(prLink).join(", ")}` : "",
			r.links.followUpFixes.length ? `follow-up fixes ${r.links.followUpFixes.map(prLink).join(", ")}` : "",
		].filter(Boolean);
		if (links.length) body.push("", `This period: ${links.join("; ")}.`);
		for (const note of r.notes) body.push("", `- ${note}`);
	}
	if (p.katy) body.push("", "### Pilot corrections of katy (from the katy log on the machine that pulled: its pilot's, not every pilot's)", "", table(KATY_ROWS, p.katy.baseline, p.katy.windows, p.windows, scales));
	body.push("", "## Unread", "", ...(unread.length ? unread.map((u) => `- ${u.repo}: ${u.why}`) : ["- None: every repo was read."]), "");
	return { path: `kb/${ids.id}.md`, name, text: [...fm, ...body].join("\n") };
}

// ---- --write

export type WriteResult = {
	id: string; path: string; name: string; trunk: string; commit: string | null; pushed: boolean; retried: boolean; text?: string;
	/**
	 * The branch the report landed on, and the effort it is, if one: KATY.md's section's target, or, for the trunk (the
	 * default), a branch of its own (`nosedive/katy/assess/<day>`) whose PR into the trunk lands it, as `into` says.
	 */
	branch: string; effort: string | null;
	/** The trunk, when the report goes into it by PR from `branch`; null when the target is a branch of its own. */
	into: string | null;
	/** Set when this run made the branch, from the trunk's tip. */
	created?: boolean;
	/** KATY.md as the commit leaves it on `branch`, when the section is there to link the report from (dry run: as it would). */
	katyMd?: string;
	/** Set when this period already has its report (written by an earlier run or another machine): nothing new is written. */
	existing?: { id: string; path: string; assessed: string };
};

/** This period's report, if `ref` already holds one: an assessment under `every` days from `assessed`, older or newer (another machine's later pull). */
async function periodReport(heroDir: string, ref: string, assessed: string, every = EVERY_DAYS): Promise<Newest | null> {
	const last = await newestOn(heroDir, [ref]);
	if (!last) return null;
	const age = (atDay(assessed) - atDay(last.assessed)) / DAY;
	return Math.abs(age) < every ? last : null;
}

/** The report's item in KATY.md's Reports list: its day, its link, and its headline in a few words. */
export function reportItem(p: Pull, doc: { path: string; name: string }): string {
	const h = headlineOf(p);
	const n = (x: number | null) => (x === null ? "n/a" : String(x));
	return `${p.assessed}: [${doc.name}](${doc.path}), ${n(h.merged.period)} merged PRs, reverts ${n(h.revertsPer100.period)} per 100 (baseline ${n(h.revertsPer100.baseline)}), trunk hours red ${n(h.hoursRed.period)} (baseline ${n(h.hoursRed.baseline)})${p.partial ? ", partial" : ""}`;
}

/** The hero's primary root, as a key its docs link it by. */
function heroRoot(heroDir: string): string | null {
	// The root core picks (the one the config's id names, else the first, in any list form), as the path the config gives.
	try {
		const config = readFileSync(join(heroDir, ".nosedive", "config.yaml"), "utf8");
		const quid = primaryRoot(config);
		if (!quid) return null;
		return new RegExp(`([^\\s"'{},:\\[\\]]*${quid}\\.md)`, "i").exec(config)?.[1] ?? null;
	} catch {
		return null;
	}
}

/**
 * The pilot's git identity, else katy's own, so a checkout with no configured user commits as katy, never as git's
 * implicit identity (the machine's account and host name, on a trunk anyone may see).
 */
async function identity(dir: string): Promise<string[]> {
	const set = async (key: string) => Boolean((await out1(dir, ["config", "--get", key]))?.trim()) || Boolean(process.env[key === "user.email" ? "GIT_AUTHOR_EMAIL" : "GIT_AUTHOR_NAME"]);
	if ((await set("user.email")) && (await set("user.name"))) return [];
	return ["-c", "user.name=katy", "-c", "user.email=katy@katy.invalid"];
}

/** The newest draft the pull kept, or a `missing` failure saying to pull first. */
export function latestDraft(hero: Hero, now = Date.now()): Pull {
	const dir = draftDir(hero);
	const pointer = parseJson<{ draft?: string; at?: number }>(existsSync(join(dir, "latest.json")) ? readFileSync(join(dir, "latest.json"), "utf8") : "");
	if (!pointer?.draft || !existsSync(pointer.draft)) throw new KatyError("No pull to write up: run katy:assess first.", 404, "missing");
	if (typeof pointer.at === "number" && now - pointer.at > DRAFT_TTL) throw new KatyError("The last pull is over two days old: run katy:assess again, then write it up.", 409, "stale");
	const p = parseJson<Pull>(readFileSync(pointer.draft, "utf8"));
	if (!p || !Array.isArray(p.repos)) throw new KatyError(`${pointer.draft} isn't a pull: run katy:assess again.`, 409, "stale");
	return p;
}

/**
 * Commits the report, `root(hero): quality report …`, on its target branch: the branch KATY.md's section names (`Reports
 * to`, a branch or an effort's), or for the trunk (the default) a branch of its own, `nosedive/katy/assess/<day>`, whose
 * PR into the trunk lands it (`into`; katy:assess opens it): the trunk itself is never pushed, since a hero's trunk may
 * refuse direct pushes. A branch is made from the trunk's tip when origin has none. A report for this period already on
 * another such branch, its PR not merged yet, is `existing` too. With the section, the same commit puts the report's dated
 * link first in the target branch's KATY.md section's Reports list (the trunk's section copied there when that KATY.md
 * has none): the trunk's section is the config, the links live with the reports. Origin's tips are fetched first; if the
 * target (or the trunk) already holds this period's report, that one is returned as `existing` and nothing is written.
 * Built with git plumbing (the pilot's checkout, branch and index untouched), pushed, never forced. A rejected push is
 * rebuilt on the fetched new tip and pushed once more; then it fails `rejected`. A refusal fails `refused`.
 */
export async function writeReport(hero: Hero, writeUp: string, opts: { now?: number; dryRun?: boolean; secrets?: readonly string[]; quality?: Quality | null; abandoned?: (branch: string, target: string) => Promise<boolean | null> } = {}): Promise<WriteResult> {
	const now = opts.now ?? Date.now();
	const p = latestDraft(hero, now);
	const bad = unsafeLines(writeUp, { hosts: p.hosts, ...(opts.secrets ? { secrets: opts.secrets } : {}) });
	if (bad.length) throw Object.assign(new KatyError(`The write-up can't go in a report anyone may see: ${bad.map((b) => (b.line ? `line ${b.line}: ${b.why}` : b.why)).join("; ")}. Keep it to counts, trends, findings and links to the assessed repos.`, 400, "unsafe"), { details: { lines: bad } });
	const id = uuid7(now);
	const doc = renderReport(p, writeUp, { id, heroRoot: heroRoot(hero.dir) });
	// The rendered doc holds the cape's own text and links too: checked as a whole, so nothing slips in through a repo name.
	// The length check was the write-up's (above): the cape's own rendering (a long repo name in a heading) is spared it.
	const whole = unsafeLines(doc.text.replace(/^---[\s\S]*?\n---\n/, ""), { hosts: p.hosts, long: false, ...(opts.secrets ? { secrets: opts.secrets } : {}) }).filter((b) => b.line && !/characters/.test(b.why));
	if (whole.length) throw Object.assign(new KatyError(`The report can't be written: ${whole.map((b) => `line ${b.line}: ${b.why}`).join("; ")}.`, 400, "unsafe"), { details: { lines: whole } });
	const trunk = await trunkOf(hero.dir);
	const quality = opts.quality !== undefined ? opts.quality : await qualityOf(hero.dir, trunk).catch(() => null);
	const target = quality ? await targetOf(hero.dir, quality.config, trunk) : { branch: trunk, effort: null };
	// Never the trunk itself (it may refuse direct pushes): a report for it goes up on its own branch, its PR into it.
	const into = target.branch === trunk ? trunk : null;
	// A report branch whose newest PR was abandoned is never built on nor counted. The PR host says so live when it can (a
	// reopened PR counts again); its last word is recorded per machine, so `due` skips it too without the network, and
	// an entry whose branch is gone from origin is dropped. A dry run records nothing.
	const known = readAbandoned(hero.dir);
	const save = () => {
		if (!opts.dryRun) writeAbandoned(hero.dir, known);
	};
	if (into && !opts.dryRun) {
		await git(hero.dir, ["fetch", "-q", "--prune", "origin", `+refs/heads/${REPORT_BRANCH}*:refs/remotes/origin/${REPORT_BRANCH}*`]);
		const up = new Set((await reportRefs(hero.dir)).map((r) => r.slice("refs/remotes/origin/".length)));
		const before = known.size;
		for (const b of [...known]) if (!up.has(b)) known.delete(b);
		if (known.size !== before) save();
	}
	const isAbandoned = async (b: string): Promise<boolean> => {
		const live = opts.abandoned ? await opts.abandoned(b, trunk).catch(() => null) : null;
		if (live === null) return known.has(b);
		if (live !== known.has(b)) {
			if (live) known.add(b);
			else known.delete(b);
			save();
		}
		return live;
	};
	// The day's own branch, or, its PR abandoned, the next free suffix (`<day>-2`, …).
	let branch = target.branch;
	if (into) for (let n = 1; ; n++) if (!(await isAbandoned((branch = n === 1 ? reportBranch(p.assessed) : `${reportBranch(p.assessed)}-${n}`)))) break;
	const effort = target.effort;
	const every = quality?.config.cadenceDays ?? EVERY_DAYS;
	const item = reportItem(p, doc);
	const base = { id, path: doc.path, name: doc.name, trunk, branch, effort, into };
	/** This period's report found already, on `where` (the branch it is on, or the trunk): nothing new is written. */
	const already = (found: Newest, where: string, commit: string | null, retried: boolean): WriteResult => ({ ...base, branch: where, ...(where === trunk ? { into: null } : {}), id: found.id, path: found.path, name: `quality-${found.assessed}`, commit, pushed: false, retried, existing: { id: found.id, path: found.path, assessed: found.assessed } });
	/**
	 * This period's report waiting on another report branch (its PR into the trunk not merged yet), with the branch, as
	 * origin's report branches were last fetched (each run fetches them with `--prune` first; a dry run reads the last
	 * fetch); a branch whose PR was abandoned is skipped, its report never landing.
	 */
	const pending = async (): Promise<{ found: Newest; on: string } | null> => {
		if (!into) return null;
		const refs = await git(hero.dir, ["for-each-ref", "--format=%(refname)", `refs/remotes/origin/${REPORT_BRANCH}`]);
		for (const ref of refs.stdout.split("\n").filter((r) => r && r !== `refs/remotes/origin/${branch}`)) {
			const name = ref.slice("refs/remotes/origin/".length);
			if (await isAbandoned(name)) continue;
			const found = await periodReport(hero.dir, ref, p.assessed, every).catch(() => null);
			if (found) return { found, on: name };
		}
		return null;
	};
	/** KATY.md at `rev` with the report's link, or undefined when there is no section to link from. */
	const katyAt = async (rev: string) => {
		const shown = await git(hero.dir, ["show", `${rev}:KATY.md`]);
		// Only the trunk's section is copied to a branch that has none: a section only in the pilot's checkout isn't the
		// hero's config yet, and --write never publishes it.
		return quality ? addReport(shown.code === 0 ? shown.stdout : null, item, quality.source === "trunk" ? quality.section : null) ?? undefined : undefined;
	};
	if (opts.dryRun) {
		const ref = `refs/remotes/origin/${branch}`;
		const has = (await git(hero.dir, ["rev-parse", "-q", "--verify", `${ref}^{commit}`])).code === 0;
		const found = (has ? await periodReport(hero.dir, ref, p.assessed, every).catch(() => null) : null) ?? (await periodReport(hero.dir, `refs/remotes/origin/${trunk}`, p.assessed, every).catch(() => null)) ?? (await pending())?.found;
		const katyMd = await katyAt(has ? ref : `refs/remotes/origin/${trunk}`).catch(() => undefined);
		return { ...base, commit: null, pushed: false, retried: false, text: doc.text, ...(katyMd ? { katyMd } : {}), ...(found ? { existing: { id: found.id, path: found.path, assessed: found.assessed } } : {}) };
	}
	const shownUnread = p.unread.filter((u) => !NOT_A_REPO.includes(u.code)).length;
	let retried = false;
	for (let attempt = 0; attempt < 2; attempt++) {
		const fetched = await git(hero.dir, ["fetch", "-q", "origin", `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`]);
		if (fetched.code !== 0) throw new KatyError(`couldn't fetch origin's ${trunk}: ${why(fetched)}`, 503, "offline");
		const trunkTip = (await out1(hero.dir, ["rev-parse", `refs/remotes/origin/${trunk}`]))!;
		// Origin's report branches, pruned: one deleted on origin is gone here, for `pending` and for `due`, which reads
		// this last fetch and never the network.
		if (into) await git(hero.dir, ["fetch", "-q", "--prune", "origin", `+refs/heads/${REPORT_BRANCH}*:refs/remotes/origin/${REPORT_BRANCH}*`]);
		let tip = trunkTip;
		let create = false;
		if (branch !== trunk) {
			// The target on origin, or none yet: then it is made from the trunk's tip by the push below, never forced.
			const listed = await git(hero.dir, ["ls-remote", "--exit-code", "origin", `refs/heads/${branch}`]);
			if (listed.code === 2) create = true;
			else if (listed.code !== 0) throw new KatyError(`couldn't read origin's ${branch}: ${why(listed)}`, 503, "offline");
			else {
				const got = await git(hero.dir, ["fetch", "-q", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
				if (got.code !== 0) throw new KatyError(`couldn't fetch origin's ${branch}: ${why(got)}`, 503, "offline");
				tip = (await out1(hero.dir, ["rev-parse", `refs/remotes/origin/${branch}`]))!;
			}
		}
		// Idempotent per period: a second run, or another machine's, finds this period's report on the target (or the
		// trunk, where reports went before a target was named) and writes none.
		// The trunk first: a report merged there (by any merge) is on the trunk, and gets no PR again.
		const onTrunk = await periodReport(hero.dir, trunkTip, p.assessed, every);
		if (onTrunk) return already(onTrunk, trunk, trunkTip, retried);
		// Not on the trunk: a report on the branch is said to be there, never on the trunk (even one merged, then removed).
		const onTarget = tip !== trunkTip ? await periodReport(hero.dir, tip, p.assessed, every) : null;
		if (onTarget) return already(onTarget, branch, tip, retried);
		const waiting = await pending();
		if (waiting) return already(waiting.found, waiting.on, null, retried);
		const katyMd = await katyAt(tip);
		const tree = await editTree(hero.dir, tip, [{ path: doc.path, text: doc.text }, ...(katyMd ? [{ path: "KATY.md", text: katyMd }] : [])]);
		// `root(hero)`: a hero's trunk may take only `feat(<feat>)` and `root(hero|<effort>)` subjects.
		const message = `root(hero): quality report ${p.period.from}..${p.period.to}\n\n${p.repos.length} repo${p.repos.length === 1 ? "" : "s"} against the baseline ${p.baseline.from}..${p.baseline.until}${shownUnread ? `; ${shownUnread} unread` : ""}${p.partial ? "; partial (the pull's time budget ran out)" : ""}.${katyMd ? " Linked from KATY.md's Quality assessment section." : ""}\n`;
		const made = await git(hero.dir, [...(await identity(hero.dir)), "commit-tree", tree, "-p", tip], message);
		if (made.code !== 0) throw new KatyError(`couldn't commit the report: ${why(made)}`, 500, "error");
		const commit = made.stdout.trim();
		const push = await git(hero.dir, ["push", "-q", "origin", `${commit}:refs/heads/${branch}`]);
		if (push.code === 0) {
			await git(hero.dir, ["update-ref", "--no-deref", `refs/remotes/origin/${branch}`, commit]);
			return { ...base, commit, pushed: true, retried, ...(create ? { created: true } : {}), ...(katyMd ? { katyMd } : {}) };
		}
		const failure = pushFailure(push.stderr);
		if (failure === "refused") throw new KatyError(`origin refused the report's push to ${branch}: ${why(push)}. Ask the pilot to let katy push to ${branch} (a branch policy or permission), or to push ${commit} themselves.`, 403, "refused");
		if (failure === "offline") throw new KatyError(`couldn't reach origin to push the report: ${why(push)}`, 503, "offline");
		retried = true;
	}
	throw new KatyError(`origin's ${branch} moved on twice while katy pushed the report: run katy:assess --write again.`, 409, "rejected");
}

// ---- the command

type Params = Record<string, unknown>;
const param = (params: Params, name: string): unknown => params[name] ?? params[name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())];

/** `katy:assess`: the pull (`--repos`, `--baseline-until`), or `--write <file>`, katy's write-up committed as the report. */
export async function assessCommand(params: Params, env: { cwd: string; hero: Hero; now?: () => number; run?: Runner; progress?: (line: string) => void }): Promise<Record<string, unknown>> {
	const now = env.now?.() ?? Date.now();
	// Opt-in: a hero assesses only with a `## Quality assessment` section in its root KATY.md.
	const quality = await qualityOf(env.hero.dir).catch(() => null);
	if (!quality) throw Object.assign(new KatyError(`katy's quality assessment is opt-in: add a "## Quality assessment" section to the hero's root KATY.md (commit it to the trunk so every pilot shares it), then run katy:assess again. Each item is optional: ${Object.entries(TEMPLATE_HELP).map(([k, v]) => `${k}, ${v}`).join("; ")}. A template:\n\n${TEMPLATE}`, 409, "opt-in"), { details: { template: TEMPLATE, help: TEMPLATE_HELP } });
	const write = param(params, "write");
	if (typeof write === "string" && write) {
		const file = isAbsolute(write) ? write : resolve(env.cwd, write);
		let text: string;
		try {
			text = readFileSync(file, "utf8");
		} catch (error) {
			throw new KatyError(`can't read the write-up ${file}: ${(error as Error).message}`, 400, "read");
		}
		const dryRun = param(params, "dry-run") === true || param(params, "dry-run") === "true";
		const chosen = dryRun ? null : await heroProvider(env.hero, { cwd: env.cwd, ...(env.run ? { run: env.run } : {}) });
		const abandoned = chosen?.provider ? chosen.provider.abandoned.bind(chosen.provider) : undefined;
		const written = await writeReport(env.hero, text, { now, dryRun, secrets: secretsOf(env.hero), quality, ...(abandoned ? { abandoned } : {}) });
		const warnings = quality.config.warnings.length ? { warnings: quality.config.warnings } : {};
		// A report for the trunk reaches it by PR from its own branch; a draft, never published or merged by katy. Opened
		// for a report already on such a branch too, so a PR that failed to open on an earlier run is opened now.
		const opened = chosen && written.into && (written.pushed || written.existing) ? await openPr(chosen, written.branch, written.into, `root(hero): katy's quality report (${written.name})`, `Katy's quality report, \`${written.path}\`${written.katyMd ? ", linked from KATY.md's Reports" : ""}.\n\nMerge as ${written.into}'s branch policy says (rebase and fast-forward where it allows only that).\n\nOpened by \`katy:assess --write\`.`) : null;
		const prSay = !opened ? "" : opened.action === "failed" ? `; its PR into ${written.into} couldn't be opened (${opened.hint}): open one from ${written.branch}` : `; its PR into ${written.into}: ${opened.url ?? opened.id ?? "open"}`;
		if (written.existing) return { written, ...(opened ? { reportPr: opened } : {}), ...warnings, say: `This period's quality report is already on ${written.branch}: ${written.existing.path} (${written.existing.assessed})${prSay}. Nothing new was written; bring its findings to the pilot.` };
		if (!written.pushed) return { written, ...warnings };
		return { written, ...(opened ? { reportPr: opened } : {}), ...warnings, say: `Quality report ${written.path} is on ${written.branch}${written.created ? ` (made from ${written.trunk})` : ""} (${written.commit?.slice(0, 7)})${written.katyMd ? ", linked from KATY.md's Reports there" : ""}${prSay}: bring its findings to the pilot.` };
	}
	// `--repos a,b` (or a list over rpc): repo docs' names or ids.
	const raw = param(params, "repos");
	const repos = (Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(",") : []).map((r) => r.trim()).filter(Boolean);
	const until = param(params, "baseline-until");
	if (until !== undefined && (typeof until !== "string" || !isDay(until))) throw new KatyError("--baseline-until takes a day, YYYY-MM-DD.", 400, "invalid");
	const result = await pull(env.hero, { now, quality, ...(repos.length ? { repos } : {}), ...(typeof until === "string" ? { baselineUntil: until } : {}), ...(env.run ? { run: env.run } : {}), ...(env.progress ? { progress: env.progress } : {}) });
	return { ...result, ...(quality.config.warnings.length ? { warnings: quality.config.warnings } : {}), next: `write the findings (trends, findings, suggestions: prose, counts and links to these repos only) to a file, then nosedive katy:assess --write <file>` };
}
