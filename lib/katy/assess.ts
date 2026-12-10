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

// Katy's quality assessment (goal katy-quality-assessment; Dan Stace, 2026-12-09): every 14 days, whether relying on katy
// improves the hero's implementation repos, against a pre-katy baseline from their own history. The pull is a script, no
// model: merged PRs, trunk CI and PR CI through gh or az (as katy:pr picks them by origin), the hero's git and katy's own
// log. What it keeps, prints and commits is counts, rates, trends and links to the repos' own PRs: titles, bodies,
// comments, file paths, authors and branch names are read in memory to classify, then dropped. `--write` commits katy's
// report as one doc, alone, on the hero's trunk, built on origin's tip with git plumbing (the pilot's checkout untouched),
// never forced.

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
const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(atDay(text));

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

export interface QualitySource {
	readonly name: "gh" | "az";
	/** `spans`: the ranges to read, each queried on its own where the host can (gh), so no cap spans the whole history. */
	read(repo: RepoDoc, since: number, spans?: readonly Span[]): Promise<Read>;
}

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
const isBot = (who: unknown) => (who as { is_bot?: boolean })?.is_bot === true || BOT.test(String((who as { login?: string })?.login ?? ""));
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
		async read(repo, since, spans) {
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
			for (const chunk of chunks) {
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
				for (const chunk of chunks) {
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
			return { ok: true, data: { trunk, prs, trunkRuns, prRuns, notes, capped } };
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
		async read(repo, since, spans) {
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
			for (const chunk of chunks) {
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
			for (let i = 0; i < ids.length; i += 6) await Promise.all(ids.slice(i, i + 6).map(async (id) => counted.set(id, await threads(id))));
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
				for (const chunk of chunks) {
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
			return { ok: true, data: { trunk, prs, trunkRuns, prRuns, notes, capped } };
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
 * it: the union of the workflows' red spells (each from its first failed run's end until a green run's end, or on)
 * clipped to the window and to now, so a trunk already red going in counts there, and never more than the window.
 */
export function trunkHealth(runs: readonly RunRecord[] | null, span: Span, now = Infinity) {
	if (!runs) return { trunkRuns: null, trunkFailed: null, redSpells: null, hoursRed: null };
	// A spell still red is counted until now, not to the window's end (the newest window ends tomorrow).
	const [start, spanEnd] = range(span);
	const end = Math.min(spanEnd, now);
	const within = runs.filter((r) => inSpan(span, r.at));
	const byFlow = new Map<string, RunRecord[]>();
	for (const r of [...runs].filter((r) => r.ok !== null).sort((a, b) => a.at - b.at)) byFlow.set(r.workflow, [...(byFlow.get(r.workflow) ?? []), r]);
	const all = [...runs].filter((r) => r.ok !== null && Number.isFinite(r.at)).sort((a, b) => a.at - b.at);
	let spells = 0;
	const reds: [number, number][] = [];
	for (const list of byFlow.values()) {
		for (let i = 0; i < list.length; i++) {
			const r = list[i]!;
			if (r.ok !== false || (i > 0 && list[i - 1]!.ok === false) || !Number.isFinite(r.end)) continue;
			if (inSpan(span, r.at)) spells++;
			const green = list.slice(i + 1).find((n) => n.ok === true);
			// With no green run since, a workflow that never ran again while a new one (one that never ran before) did was
			// renamed or replaced: its spell ends at the new one's first run. One that is simply still red (a nightly, a
			// path-filtered job, while others run) runs on until now.
			const last = list[list.length - 1]!;
			const after = green ? null : all.find((n) => n.workflow !== r.workflow && n.at > last.end && !all.some((o) => o.workflow === n.workflow && o.at <= last.end));
			// One that went silent for a whole period while the trunk kept running (disabled, deleted, or a path-filtered
			// job) isn't known to be red past that: its spell ends EVERY_DAYS after its last run.
			const silent = !green && !after && all.some((n) => n.workflow !== r.workflow && n.at > last.end + EVERY_DAYS * DAY) ? last.end + EVERY_DAYS * DAY : null;
			const stop = green ? green.end : after ? after.at : silent ?? end;
			reds.push([Math.max(r.end, start), Math.min(stop, end)]);
		}
	}
	// The trunk is red while any workflow is: the spells' union, so parallel workflows never count an hour twice.
	let red = 0;
	let reach = -Infinity;
	for (const [from, to] of reds.filter(([from, to]) => to > from).sort((a, b) => a[0] - b[0])) {
		const begin = Math.max(from, reach);
		if (to > begin) red += to - begin;
		reach = Math.max(reach, to);
	}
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

/** The newest `katy:assessment` doc on the trunk's fetched tip and on HEAD, by `meta.assessed`; null with none. */
export async function newestAssessment(heroDir: string, trunk?: string): Promise<Newest | null> {
	const t = trunk ?? (await trunkOf(heroDir));
	return newestOn(heroDir, [`refs/remotes/origin/${t}`, "HEAD"]);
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

export type DueItem = { kind: "assessment"; due: boolean; every: number; last: { id: string; path: string; assessed: string } | null; ageDays: number | null; run: string; write: string };

/** Whether the quality assessment is due: none yet, or the newest is EVERY_DAYS old. Reads git only: no fetch, no network. */
export async function assessmentDue(heroDir: string, now = Date.now()): Promise<DueItem> {
	let last: Newest | null = null;
	try {
		last = await newestAssessment(heroDir);
	} catch {
		last = null;
	}
	const age = last ? Math.floor((atDay(day(now)) - atDay(last.assessed)) / DAY) : null;
	return {
		kind: "assessment", due: age === null || age >= EVERY_DAYS, every: EVERY_DAYS,
		last: last ? { id: last.id, path: last.path, assessed: last.assessed } : null, ageDays: age,
		run: "nosedive katy:assess", write: "nosedive katy:assess --write <file>",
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
};

export type PullOpts = { now?: number; repos?: string[]; baselineUntil?: string; sources?: { gh: QualitySource; az: QualitySource }; run?: Runner };

export function draftDir(hero: Hero) {
	return join(hero.local, "katy", "assess");
}

/** Runs the pull: every repo read (or listed as unread), each window's metrics, kept as the draft `--write` renders. */
export async function pull(hero: Hero, opts: PullOpts = {}): Promise<Pull & { draft: string }> {
	const now = opts.now ?? Date.now();
	const dir = draftDir(hero);
	const sources = opts.sources ?? { gh: ghSource(opts.run), az: azSource(opts.run, join(dir, "cache")) };
	const newest = await newestAssessment(hero.dir).catch(() => null);
	const all = repoDocs(hero.dir);
	const ownUrl = await out1(hero.dir, ["config", "--get", "remote.origin.url"]);
	const own = norm(ownUrl);
	const unread: UnreadRepo[] = [];
	let chosen: RepoDoc[];
	if (opts.repos?.length) {
		chosen = [];
		for (const want of opts.repos) {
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
	const until = opts.baselineUntil ?? newest?.until ?? (await katySince(hero.dir));
	if (!until || !isDay(until)) throw new KatyError("katy can't tell when it came to this hero (no katy repo doc or KATY.md in its history): give --baseline-until <YYYY-MM-DD>, the day pilots began relying on katy.", 400, "invalid");
	if (atDay(until) > now) throw new KatyError(`--baseline-until ${until} is in the future.`, 400, "invalid");
	const baseline: Span = { from: day(atDay(until) - BASELINE_DAYS * DAY), to: until };
	const windows = windowsFor(until, now);
	const since = atDay(baseline.from) - EVERY_DAYS * DAY;
	const planned = await plannedBranches(hero.dir, since);
	const repos: RepoResult[] = [];
	const hosts = new Set<string>();
	for (const repo of chosen) {
		const source = sourceFor(repo.origin, sources);
		if (!("read" in source)) {
			unread.push({ repo: repo.name, ...source });
			continue;
		}
		const read = await source.read(repo, since, [baseline, ...windows]);
		if (!read.ok) {
			unread.push({ repo: repo.name, why: read.why, code: read.code });
			continue;
		}
		hosts.add(norm(repo.origin));
		const per = windows.map((w) => metricsOf(read.data, w, planned, now));
		repos.push({
			repo: repo.name, id: repo.id, provider: source.name, trunk: read.data.trunk,
			// Plan to merge is katy-era only: the baseline gets no dives' plans (a hero's dives may predate katy).
			baseline: metricsOf(read.data, baseline, new Map(), now).metrics, windows: per.map((p) => p.metrics),
			links: per[per.length - 1]?.links ?? { reverts: [], followUpFixes: [] }, notes: read.data.notes,
		});
	}
	let katy: Pull["katy"] = null;
	try {
		const text = readFileSync(join(hero.local, "katy", "log.jsonl"), "utf8");
		katy = { baseline: katyMetrics(text, baseline), windows: windows.map((w) => katyMetrics(text, w)) };
	} catch { /* no log here */ }
	const result: Pull = {
		assessed: day(now), every: EVERY_DAYS, baseline: { from: baseline.from, until }, windows, period: windows[windows.length - 1] ?? { from: until, to: day(now) },
		repos, unread, katy, hosts: [...hosts, ...(parseOrigin(ownUrl) && !hosts.has(own) ? [own] : [])],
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
		...(ids.heroRoot ? ["links:", `  - ${ids.heroRoot}:`, "      rel: assesses"] : []),
		"---",
	];
	const body = [
		"", `# Quality assessment ${p.period.from} to ${p.period.to}`, "",
		"## Findings", "", writeUp.trim() || "- No findings written.", "",
		"## Numbers", "",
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
	/** Set when this period already has its report (written by an earlier run or another machine): nothing new is written. */
	existing?: { id: string; path: string; assessed: string };
};

/** This period's report, if `ref` already holds one: an assessment under EVERY_DAYS from `assessed`, older or newer (another machine's later pull). */
async function periodReport(heroDir: string, ref: string, assessed: string): Promise<Newest | null> {
	const last = await newestOn(heroDir, [ref]);
	if (!last) return null;
	const age = (atDay(assessed) - atDay(last.assessed)) / DAY;
	return Math.abs(age) < EVERY_DAYS ? last : null;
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
 * Commits the report as one doc, alone, on the hero's trunk: origin's tip fetched (if it already holds this period's report,
 * one under EVERY_DAYS old, that one is returned as `existing` and nothing is written), the doc added with git plumbing (the
 * pilot's checkout, branch and index untouched), pushed, never forced. A rejected push is rebuilt on the fetched new tip
 * and pushed once more; then it fails `rejected`. A refusal (a branch policy, no permission) fails `refused`.
 */
export async function writeReport(hero: Hero, writeUp: string, opts: { now?: number; dryRun?: boolean; secrets?: readonly string[] } = {}): Promise<WriteResult> {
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
	const already = (found: Newest, commit: string | null, retried: boolean): WriteResult => ({ id: found.id, path: found.path, name: `quality-${found.assessed}`, trunk, commit, pushed: false, retried, existing: { id: found.id, path: found.path, assessed: found.assessed } });
	if (opts.dryRun) {
		const found = await periodReport(hero.dir, `refs/remotes/origin/${trunk}`, p.assessed).catch(() => null);
		return { id, path: doc.path, name: doc.name, trunk, commit: null, pushed: false, retried: false, text: doc.text, ...(found ? { existing: { id: found.id, path: found.path, assessed: found.assessed } } : {}) };
	}
	const shownUnread = p.unread.filter((u) => !NOT_A_REPO.includes(u.code)).length;
	const message = `katy(assess): quality report ${p.period.from}..${p.period.to}\n\n${p.repos.length} repo${p.repos.length === 1 ? "" : "s"} against the baseline ${p.baseline.from}..${p.baseline.until}${shownUnread ? `; ${shownUnread} unread` : ""}.\n`;
	let retried = false;
	for (let attempt = 0; attempt < 2; attempt++) {
		const fetched = await git(hero.dir, ["fetch", "-q", "origin", `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`]);
		if (fetched.code !== 0) throw new KatyError(`couldn't fetch origin's ${trunk}: ${why(fetched)}`, 503, "offline");
		const tip = (await out1(hero.dir, ["rev-parse", `refs/remotes/origin/${trunk}`]))!;
		// Idempotent per period: a second run, or another machine's, finds this period's report on the tip and writes none.
		const found = await periodReport(hero.dir, tip, p.assessed);
		if (found) return already(found, tip, retried);
		const tree = await editTree(hero.dir, tip, [{ path: doc.path, text: doc.text }]);
		const made = await git(hero.dir, [...(await identity(hero.dir)), "commit-tree", tree, "-p", tip], message);
		if (made.code !== 0) throw new KatyError(`couldn't commit the report: ${why(made)}`, 500, "error");
		const commit = made.stdout.trim();
		const push = await git(hero.dir, ["push", "-q", "origin", `${commit}:refs/heads/${trunk}`]);
		if (push.code === 0) {
			await git(hero.dir, ["update-ref", `refs/remotes/origin/${trunk}`, commit]);
			return { id, path: doc.path, name: doc.name, trunk, commit, pushed: true, retried };
		}
		const failure = pushFailure(push.stderr);
		if (failure === "refused") throw new KatyError(`origin refused the report's push to ${trunk}: ${why(push)}. Ask the pilot to let katy push to ${trunk} (a branch policy or permission), or to push ${commit} themselves.`, 403, "refused");
		if (failure === "offline") throw new KatyError(`couldn't reach origin to push the report: ${why(push)}`, 503, "offline");
		retried = true;
	}
	throw new KatyError(`origin's ${trunk} moved on twice while katy pushed the report: run katy:assess --write again.`, 409, "rejected");
}

// ---- the command

type Params = Record<string, unknown>;
const param = (params: Params, name: string): unknown => params[name] ?? params[name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())];

/** `katy:assess`: the pull (`--repos`, `--baseline-until`), or `--write <file>`, katy's write-up committed as the report. */
export async function assessCommand(params: Params, env: { cwd: string; hero: Hero; now?: () => number; run?: Runner }): Promise<Record<string, unknown>> {
	const now = env.now?.() ?? Date.now();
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
		const written = await writeReport(env.hero, text, { now, dryRun, secrets: secretsOf(env.hero) });
		if (written.existing) return { written, say: `This period's quality report is already on ${written.trunk}: ${written.existing.path} (${written.existing.assessed}). Nothing new was written; bring its findings to the pilot.` };
		return { written, ...(written.pushed ? { say: `Quality report ${written.path} is on ${written.trunk} (${written.commit?.slice(0, 7)}): bring its findings to the pilot.` } : {}) };
	}
	// `--repos a,b` (or a list over rpc): repo docs' names or ids.
	const raw = param(params, "repos");
	const repos = (Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(",") : []).map((r) => r.trim()).filter(Boolean);
	const until = param(params, "baseline-until");
	if (until !== undefined && (typeof until !== "string" || !isDay(until))) throw new KatyError("--baseline-until takes a day, YYYY-MM-DD.", 400, "invalid");
	const result = await pull(env.hero, { now, ...(repos.length ? { repos } : {}), ...(typeof until === "string" ? { baselineUntil: until } : {}), ...(env.run ? { run: env.run } : {}) });
	return { ...result, next: `write the findings (trends, findings, suggestions: prose, counts and links to these repos only) to a file, then nosedive katy:assess --write <file>` };
}
