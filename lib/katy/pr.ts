import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { basename, extname } from "node:path";
import { KatyError } from "./channel.ts";
import { git, why } from "./gitx.ts";

// The PR provider (goal katy-pr-provider; decision team-parts-are-providers): katy reaches hero and feat PRs through one
// interface, with gh for a GitHub origin and az repos for an Azure DevOps one, chosen by the origin's URL (overridable).
// A missing or logged-out CLI is a status with a hint, never a thrown error, so an app keeps working without it.

/**
 * Runs a CLI (tests pass a fake): a missing CLI is code ENOENT, a timeout TIMEOUT (`timeoutMs`, else 30 s, kills it).
 * `input` goes to its stdin: a PR body rides there, never argv, which Windows caps at 32767 characters in all.
 */
export type Runner = (cmd: string, args: string[], opts?: { timeoutMs?: number; input?: string }) => Promise<{ code: number | string; stdout: string; stderr: string }>;

export const runCmd: Runner = (cmd, args, opts) =>
	new Promise((done) => {
		const child = execFile(cmd, args, { timeout: opts?.timeoutMs ?? 30_000, windowsHide: true, maxBuffer: 1 << 22, env: { ...process.env, AZURE_CORE_ONLY_SHOW_ERRORS: "1", GH_PROMPT_DISABLED: "1" } }, (e, stdout, stderr) => {
			const err = e as (NodeJS.ErrnoException & { killed?: boolean }) | null;
			const code: number | string = !err ? 0 : err.code === "ENOENT" ? "ENOENT" : err.killed ? "TIMEOUT" : typeof err.code === "number" ? err.code : 1;
			done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
		});
		// A CLI that exits before reading its stdin must not fail the run: its exit code says what happened.
		child.stdin?.on("error", () => {});
		child.stdin?.end(opts?.input ?? "");
	});

export type Origin = { host: "ado"; org: string; project: string; repo: string } | { host: "github"; owner: string; repo: string; hostname?: string };

/** An origin URL's Azure DevOps org, project and repo, or GitHub owner and repo; null for anything else. */
export function parseOrigin(url: string | null | undefined): Origin | null {
	const u = (url ?? "").trim().replace(/\.git$/, "");
	const dec = (x: string) => {
		try {
			return decodeURIComponent(x);
		} catch {
			return x;
		}
	};
	// scp-style (`git@ssh.dev.azure.com:v3/...`) or ssh:// (`ssh://org@vs-ssh.visualstudio.com/v3/...`, as team heroes clone).
	let m = u.match(/^(?:ssh:\/\/)?(?:[^@/]+@)?(?:vs-ssh\.visualstudio\.com|ssh\.dev\.azure\.com)(?::|(?::\d+)?\/)v3\/([^/]+)\/([^/]+)\/([^/]+)$/);
	if (m) return { host: "ado", org: dec(m[1]!), project: dec(m[2]!), repo: dec(m[3]!) };
	m = u.match(/^https?:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/?#]+)/);
	if (m) return { host: "ado", org: dec(m[1]!), project: dec(m[2]!), repo: dec(m[3]!) };
	m = u.match(/^https?:\/\/(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/?#]+)/);
	if (m) return { host: "ado", org: dec(m[1]!), project: dec(m[2]!), repo: dec(m[3]!) };
	m = u.match(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https?:\/\/(?:[^@/]+@)?github\.com\/)([^/]+)\/([^/]+)$/);
	if (m) return { host: "github", owner: m[1]!, repo: m[2]! };
	return null;
}

/** Any `host/owner/repo` URL as GitHub's, for a GitHub Enterprise origin when the provider is set to gh. */
export function anyGithub(url: string): Origin | null {
	const u = url.trim().replace(/\.git$/, "");
	const m = u.match(/^(?:[^@/]+@([^:/]+):|(?:ssh|https?):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/)([^/]+)\/([^/]+)$/);
	if (!m) return null;
	const hostname = m[1] ?? m[2]!;
	return { host: "github", owner: m[3]!, repo: m[4]!, ...(hostname === "github.com" ? {} : { hostname }) };
}

/**
 * The hero's origin as az and gh are asked about it: the raw `remote.origin.url`, before any `url.<base>.insteadOf`
 * rewrite (`git remote get-url` applies those). Null with no origin.
 */
export async function originUrl(dir: string): Promise<string | null> {
	const r = await git(dir, ["config", "--get", "remote.origin.url"]);
	return r.code === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

/** Where a file on a branch opens on the origin's host: GitHub's blob view, or Azure DevOps's file view. */
export function docUrl(origin: Origin, branch: string, path: string): string {
	const file = path.replace(/^\/+/, "");
	if (origin.host === "ado") {
		const at = `https://dev.azure.com/${encodeURIComponent(origin.org)}/${encodeURIComponent(origin.project)}/_git/${encodeURIComponent(origin.repo)}`;
		return `${at}?path=${encodeURIComponent(`/${file}`)}&version=GB${encodeURIComponent(branch)}`;
	}
	const enc = (s: string) => s.split("/").map(encodeURIComponent).join("/");
	return `https://${origin.hostname ?? "github.com"}/${origin.owner}/${origin.repo}/blob/${enc(branch)}/${enc(file)}`;
}

/**
 * Where a file on a branch opens from a PR description: its page (`docUrl`) at `fragment`, the heading the link names
 * (`#<fragment>` on both hosts: Azure DevOps documents no other heading parameter for a file URL), its `query` kept;
 * or, with `raw`, its
 * bytes for an image: GitHub's blob URL with `?raw=true`. Azure DevOps has no image URL here (null: the image stays
 * as written): its items API serves a file's bytes only with a format its docs don't list for that (`$format` takes
 * json or zip), and nothing confirms a PR description renders it.
 */
export function docLink(origin: Origin, branch: string): (path: string, o?: { fragment?: string; query?: string; raw?: boolean }) => string | null {
	return (path, o = {}) => {
		const url = docUrl(origin, branch, path);
		// A link's own query (`plain=1`) is kept: after GitHub's blob URL, or after Azure DevOps's own `?path=…`.
		const query = o.query ? `${origin.host === "github" ? "?" : "&"}${o.query}` : "";
		if (o.raw) return origin.host === "github" ? `${url}?${o.query ? `${o.query}&` : ""}raw=true` : null;
		return `${url}${query}${o.fragment ? `#${o.fragment}` : ""}`;
	};
}

export type PrState = "open" | "merged" | "closed";
export type Pr = { status: "open" | "none" | "unknown"; id?: string; title?: string; body?: string; draft?: boolean; url?: string; branch?: string; target?: string; hint?: string; provider?: string; checkedAt: string };
/** One PR read by its id. */
export type PrInfo = { id: string; state: PrState; title: string; body: string; draft: boolean; url: string; branch: string; target: string };
/** What a host says about one PR, for the ready check: raw facts, each null where the host would not say. */
export type Facts = {
	id: string; url: string; state: PrState; draft: boolean; head: string; target: string; body: string;
	ci: "success" | "failure" | "pending" | "none" | null; dco: "success" | "failure" | "pending" | "none" | null;
	behind: number | null; mergeable: "clean" | "conflict" | "blocked" | "unknown";
};
/**
 * The PR from a branch into any target, in any state (`byBranch`): an open one first, else the newest. `head` is the
 * commit the host has as its head ("" when it doesn't say), so a copy of the branch can tell whether the PR moved on.
 */
export type BranchPr = { status: "found"; id: string; state: PrState; url: string; target: string; head: string } | { status: "none" } | { status: "unknown"; hint: string };
export type Done = { ok: true; id?: string; url?: string } | { ok: false; hint: string };
export type Attached = { name: string; url: string; markdown: string; reused?: boolean };

/** What katy asks of a PR host. Every method answers, never throws, but `upload`, which throws with the fix. */
export interface PrProvider {
	readonly name: "gh" | "az";
	readonly origin: Origin;
	/** The open PR from `branch` into `target`: `none` when there's none, `unknown` with a hint when the CLI can't say. */
	find(branch: string, target: string): Promise<Pr>;
	/** The whole description of a PR (a list may cut it). */
	description(id: string): Promise<{ ok: true; body: string } | { ok: false; hint: string }>;
	/** A PR by its id, open or not. */
	get(id: string): Promise<{ ok: true; pr: PrInfo } | { ok: false; hint: string }>;
	/** Whether a PR from `branch` into `target` merged: null when the CLI can't say. */
	merged(branch: string, target: string): Promise<{ merged: boolean | null; id?: string; hint?: string }>;
	/** Whether a PR from `branch` into `target` was closed unmerged (abandoned): null when the CLI can't say. */
	abandoned(branch: string, target: string): Promise<boolean | null>;
	/** The PR from `branch` into any target, in any state: an open one first, else the newest; `unknown` when the CLI can't say. */
	byBranch(branch: string): Promise<BranchPr>;
	/**
	 * The merged PR whose head is exactly the commit `sha`, under any branch name: `none` when there's none, `unknown` when
	 * the CLI can't say (offline, logged out, rate-limited, timed out after HEAD_LOOKUP_MS). gh only: az has no such lookup.
	 */
	mergedByHead?(sha: string): Promise<BranchPr>;
	/** A PR's state, head, checks, mergeability and how far it is behind its target, read only (the ready check). */
	facts(id: string): Promise<{ ok: true; facts: Facts } | { ok: false; hint: string }>;
	/** Opens a draft PR. */
	create(branch: string, target: string, title: string, body: string): Promise<Done>;
	/** Sets an open PR's title and description. */
	update(id: string, title: string, body: string): Promise<Done>;
	/** Uploads a file to the PR for its description; throws with a hint where the host has no way to. */
	upload(id: string, file: string, bytes: Buffer): Promise<Attached>;
}

const login = (name: "gh" | "az") => (name === "az" ? "run az login (and az extension add -n azure-devops)" : "run gh auth login");
const missing = (name: "gh" | "az") => (name === "az" ? "the az CLI isn't installed: install it, then az extension add -n azure-devops" : "the gh CLI isn't installed: install it (https://cli.github.com), then gh auth login");

/** A failed CLI call as a hint: not installed, logged out, timed out, or what it said. */
export function cliHint(name: "gh" | "az", r: { code: number | string; stderr: string }): string {
	if (r.code === "ENOENT") return missing(name);
	if (r.code === "TIMEOUT") return `${name} timed out`;
	const loggedOut = /az login|not logged in|auth login|authenticat|credentials|unauthori[sz]ed|TF400813/i.test(r.stderr);
	return loggedOut ? `${name} isn't logged in: ${login(name)}` : `${name} failed: ${why(r).slice(0, 200)}`;
}

/** What a failed write says: not installed, logged out or timed out as cliHint, else the CLI's own last line. */
const said = (name: "gh" | "az", r: { code: number | string; stderr: string }) => {
	const h = cliHint(name, r);
	return h.startsWith(`${name} failed: `) ? why(r).slice(0, 200) : h;
};

async function call(run: Runner, cmd: string, args: string[], opts?: { input?: string; timeoutMs?: number }) {
	try {
		return await (opts ? run(cmd, args, opts) : run(cmd, args));
	} catch (e) {
		return { code: 1 as number | string, stdout: "", stderr: (e as Error).message };
	}
}

/** Many checks as one: any failure fails, else any pending is pending; none at all, or only skipped ones, is none. */
function roll(all: string[]): "success" | "failure" | "pending" | "none" {
	const states = all.filter((s) => s !== "skipped");
	return states.includes("failure") ? "failure" : states.includes("pending") ? "pending" : states.length ? "success" : "none";
}

function parseJson<T>(text: string): T | undefined {
	try {
		return JSON.parse(text || "null") as T;
	} catch {
		return undefined;
	}
}

/** A branch's PR among `list` (any state, any target): an open one first, else the newest by id; none for an empty list. */
function branchPr(list: (PrInfo & { head: string })[]): BranchPr {
	const byId = [...list].sort((a, b) => Number(b.id) - Number(a.id));
	const p = byId.find((each) => each.state === "open") ?? byId[0];
	return p ? { status: "found", id: p.id, state: p.state, url: p.url, target: p.target, head: p.head } : { status: "none" };
}

/** How long a merged-PR-by-head lookup may take (an audit row's second look): past it, the row stays as it was. */
export const HEAD_LOOKUP_MS = 10_000;
/** How many PRs holding the commit that lookup reads (one page): a full page with none merged at it is unknown, never none. */
export const HEAD_LOOKUP_LIMIT = 100;

/** Azure DevOps's resource id, for an az access token to its REST API. */
export const ADO_RESOURCE = "499b84ac-1321-427f-aa17-267ca6975798";
const IMAGE = new Set([".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"]);
/** The attachment's name: the file's, made URL-safe, after a short hash of its bytes, so a new version never clashes. */
export const attachmentName = (file: string, bytes: Buffer) => `${createHash("sha256").update(bytes).digest("hex").slice(0, 8)}-${basename(file).replace(/[^\w.-]+/g, "-")}`;
/** The markdown that shows it: an image for an image, else a link (a clip opens from it). */
export const attachmentMarkdown = (name: string, url: string) => (IMAGE.has(extname(name).toLowerCase()) ? `![${name}](${url})` : `[${name}](${url})`);

/** gh, for a GitHub origin (github.com, or a GitHub Enterprise host with `--hostname`'s `HOST/OWNER/REPO`). */
export function ghProvider(origin: Extract<Origin, { host: "github" }>, run: Runner = runCmd): PrProvider {
	const repo = origin.hostname ? `${origin.hostname}/${origin.owner}/${origin.repo}` : `${origin.owner}/${origin.repo}`;
	// gh api takes the host apart from the path: `--hostname` for a GitHub Enterprise origin, none for github.com.
	const host = origin.hostname ? ["--hostname", origin.hostname] : [];
	const info = (p: Record<string, unknown>): PrInfo => ({
		id: String(p.number ?? ""),
		state: p.state === "MERGED" ? "merged" : p.state === "CLOSED" ? "closed" : "open",
		title: String(p.title ?? ""),
		body: String(p.body ?? ""),
		draft: p.isDraft === true,
		url: String(p.url ?? ""),
		branch: String(p.headRefName ?? ""),
		target: String(p.baseRefName ?? ""),
	});
	return {
		name: "gh",
		origin,
		async find(branch, target) {
			const base = { checkedAt: new Date().toISOString(), branch, target, provider: "gh" };
			const r = await call(run, "gh", ["pr", "list", "--repo", repo, "--head", branch, "--base", target, "--state", "open", "--json", "number,title,body,isDraft,url", "--limit", "5"]);
			if (r.code !== 0) return { status: "unknown", ...base, hint: cliHint("gh", r) };
			const list = parseJson<Record<string, unknown>[]>(r.stdout);
			if (!Array.isArray(list)) return { status: "unknown", ...base, hint: "gh printed something that isn't JSON" };
			const p = list[0];
			if (!p) return { status: "none", ...base, hint: `no open PR from ${branch} into ${target}` };
			return { status: "open", ...base, id: String(p.number ?? ""), title: String(p.title ?? ""), body: String(p.body ?? ""), draft: p.isDraft === true, url: String(p.url ?? "") };
		},
		async description(id) {
			const got = await this.get(id);
			return got.ok ? { ok: true, body: got.pr.body } : got;
		},
		async get(id) {
			const r = await call(run, "gh", ["pr", "view", id, "--repo", repo, "--json", "number,title,body,isDraft,url,state,headRefName,baseRefName"]);
			if (r.code !== 0) return { ok: false, hint: /no pull requests? found|could not resolve/i.test(r.stderr) ? `no PR ${id} in ${repo}` : cliHint("gh", r) };
			const p = parseJson<Record<string, unknown>>(r.stdout);
			return p && typeof p === "object" ? { ok: true, pr: info(p) } : { ok: false, hint: "gh printed something that isn't JSON" };
		},
		async facts(id) {
			const r = await call(run, "gh", ["pr", "view", id, "--repo", repo, "--json", "number,url,state,isDraft,headRefOid,baseRefName,body,mergeable,mergeStateStatus,statusCheckRollup"]);
			if (r.code !== 0) return { ok: false, hint: /no pull requests? found|could not resolve/i.test(r.stderr) ? `no PR ${id} in ${repo}` : cliHint("gh", r) };
			const p = parseJson<Record<string, unknown>>(r.stdout);
			if (!p || typeof p !== "object") return { ok: false, hint: "gh printed something that isn't JSON" };
			const i = info(p);
			const head = String(p.headRefOid ?? "");
			const checks = Array.isArray(p.statusCheckRollup) ? (p.statusCheckRollup as Record<string, unknown>[]) : [];
			const one = (c: Record<string, unknown>) => {
				// A check run's status and conclusion, or a commit status's state.
				const v = String(c.state ?? (c.status === "COMPLETED" ? c.conclusion : "PENDING")).toUpperCase();
				// Skipped or neutral is no run: it neither passes nor fails (all skipped rolls up as none).
				return v === "SUCCESS" ? "success" : /^(NEUTRAL|SKIPPED)$/.test(v) ? "skipped" : /^(PENDING|EXPECTED|QUEUED|IN_PROGRESS|WAITING|REQUESTED|)$/.test(v) ? "pending" : "failure";
			};
			const isDco = (c: Record<string, unknown>) => /^dco$/i.test(String(c.name ?? c.context ?? ""));
			let behind: number | null = null;
			if (i.state === "open" && head && i.target) {
				const cmp = await call(run, "gh", ["api", ...host, `repos/${origin.owner}/${origin.repo}/compare/${i.target.split("/").map(encodeURIComponent).join("/")}...${head}`, "--jq", ".behind_by"]);
				const n = Number(cmp.stdout.trim());
				if (cmp.code === 0 && cmp.stdout.trim() !== "" && Number.isInteger(n)) behind = n;
			}
			const m = String(p.mergeable ?? "");
			const state = String(p.mergeStateStatus ?? "");
			// mergeStateStatus: BEHIND, DRAFT and UNSTABLE are their own checks (behind, draft, CI), so the merge itself is
			// clean; UNKNOWN, or any value not listed here, is unknown (a blocker), never clean.
			const merge = m === "CONFLICTING" || state === "DIRTY" ? "conflict" : m !== "MERGEABLE" ? "unknown" : state === "BLOCKED" ? "blocked" : /^(CLEAN|HAS_HOOKS|UNSTABLE|BEHIND|DRAFT)$/.test(state) ? "clean" : "unknown";
			return { ok: true, facts: { id: i.id, url: i.url, state: i.state, draft: i.draft, head, target: i.target, body: i.body, ci: roll(checks.filter((c) => !isDco(c)).map(one)), dco: roll(checks.filter(isDco).map(one)), behind, mergeable: merge } };
		},
		async merged(branch, target) {
			const r = await call(run, "gh", ["pr", "list", "--repo", repo, "--head", branch, "--base", target, "--state", "merged", "--json", "number", "--limit", "1"]);
			if (r.code !== 0) return { merged: null, hint: cliHint("gh", r) };
			const list = parseJson<{ number?: number }[]>(r.stdout);
			if (!Array.isArray(list)) return { merged: null, hint: "gh printed something that isn't JSON" };
			return list[0] ? { merged: true, id: String(list[0].number ?? "") } : { merged: false };
		},
		async abandoned(branch, target) {
			// Only the newest PR from the branch counts: a newer open (or merged) one beats an older one closed unmerged.
			const r = await call(run, "gh", ["pr", "list", "--repo", repo, "--head", branch, "--base", target, "--state", "all", "--json", "number,state", "--limit", "20"]);
			if (r.code !== 0) return null;
			const list = parseJson<{ number?: number; state?: string }[]>(r.stdout);
			if (!Array.isArray(list)) return null;
			const newest = [...list].sort((a, b) => (b.number ?? 0) - (a.number ?? 0))[0];
			return newest ? newest.state === "CLOSED" : false;
		},
		async byBranch(branch) {
			// Open ones first, asked for apart, so an older open PR is never lost behind 20 newer closed ones.
			for (const state of ["open", "all"]) {
				const r = await call(run, "gh", ["pr", "list", "--repo", repo, "--head", branch, "--state", state, "--json", "number,state,url,headRefName,baseRefName,headRefOid", "--limit", "20"]);
				if (r.code !== 0) return { status: "unknown", hint: cliHint("gh", r) };
				const list = parseJson<Record<string, unknown>[]>(r.stdout);
				if (!Array.isArray(list)) return { status: "unknown", hint: "gh printed something that isn't JSON" };
				const got = branchPr(list.map((p) => ({ ...info(p), head: String(p.headRefOid ?? "") })));
				if (got.status === "found" || state === "all") return got;
			}
			return { status: "none" };
		},
		async mergedByHead(sha) {
			// A full object id (SHA-1, or SHA-256), checked before it reaches the API path.
			if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha)) return { status: "unknown", hint: `${sha} isn't a full commit id` };
			// The commit's PRs through the REST API (not the search API, whose rate limit is a few dozen a minute). It lists
			// any PR holding the commit: only a merged one whose head it is counts.
			const r = await call(run, "gh", ["api", ...host, `repos/${origin.owner}/${origin.repo}/commits/${sha}/pulls?per_page=${HEAD_LOOKUP_LIMIT}`], { timeoutMs: HEAD_LOOKUP_MS });
			// A commit the host doesn't have is in no PR.
			if (r.code !== 0) return /No commit found for SHA/i.test(`${r.stdout}\n${r.stderr}`) ? { status: "none" } : { status: "unknown", hint: cliHint("gh", r) };
			const list = parseJson<Record<string, unknown>[]>(r.stdout);
			if (!Array.isArray(list)) return { status: "unknown", hint: "gh printed something that isn't JSON" };
			const ref = (p: Record<string, unknown>, side: "head" | "base") => (p[side] ?? {}) as { sha?: unknown; ref?: unknown };
			const got = branchPr(list.filter((p) => p.merged_at && ref(p, "head").sha === sha).map((p) => ({ id: String(p.number ?? ""), state: "merged" as const, title: String(p.title ?? ""), body: "", draft: false, url: String(p.html_url ?? ""), branch: String(ref(p, "head").ref ?? ""), target: String(ref(p, "base").ref ?? ""), head: sha })));
			// A full page with no match may hide one past it: can't say, never none.
			return got.status === "none" && list.length >= HEAD_LOOKUP_LIMIT ? { status: "unknown", hint: `over ${HEAD_LOOKUP_LIMIT} PRs hold ${sha.slice(0, 12)}, none of the first its merged head` } : got;
		},
		async create(branch, target, title, body) {
			const r = await call(run, "gh", ["pr", "create", "--repo", repo, "--head", branch, "--base", target, "--title", title, "--body-file", "-", "--draft"], { input: body });
			if (r.code !== 0) return { ok: false, hint: `gh couldn't create the PR: ${said("gh", r)}` };
			const url = r.stdout.trim().split("\n").pop() ?? "";
			return { ok: true, url, id: url.match(/\/pull\/(\d+)/)?.[1] ?? "" };
		},
		async update(id, title, body) {
			// The REST API, not `gh pr edit`: that one reads the PR's Projects (classic) cards over GraphQL, which GitHub has
			// deprecated, and fails. The title and body go as JSON on stdin, so the body never rides argv.
			const r = await call(run, "gh", ["api", ...host, "-X", "PATCH", `repos/${origin.owner}/${origin.repo}/pulls/${encodeURIComponent(id)}`, "--input", "-", "--silent"], { input: JSON.stringify({ title, body }) });
			return r.code === 0 ? { ok: true, id } : { ok: false, hint: `gh couldn't update PR ${id}: ${said("gh", r)}` };
		},
		async upload() {
			throw new Error("GitHub has no API to attach a file to a PR: commit the image to the branch and link it, or paste it in the PR's page");
		},
	};
}

/** az repos, for an Azure DevOps origin. Its PR list cuts a description at 400 characters: `description` reads it whole. */
export function azProvider(origin: Extract<Origin, { host: "ado" }>, run: Runner = runCmd, fetcher: typeof fetch = fetch): PrProvider {
	const org = `https://dev.azure.com/${origin.org}`;
	const web = (id: string) => `https://dev.azure.com/${encodeURIComponent(origin.org)}/${encodeURIComponent(origin.project)}/_git/${encodeURIComponent(origin.repo)}/pullrequest/${id}`;
	const info = (p: Record<string, unknown>): PrInfo => {
		const id = String(p.pullRequestId ?? "");
		return {
			id,
			state: p.status === "completed" ? "merged" : p.status === "abandoned" ? "closed" : "open",
			title: String(p.title ?? ""),
			body: String(p.description ?? ""),
			draft: p.isDraft === true,
			url: web(id),
			branch: String(p.sourceRefName ?? "").replace(/^refs\/heads\//, ""),
			target: String(p.targetRefName ?? "").replace(/^refs\/heads\//, ""),
		};
	};
	const list = (branch: string, target: string, status: string, top: string) => ["repos", "pr", "list", "--organization", org, "--project", origin.project, "--repository", origin.repo, "--source-branch", branch, "--target-branch", target, "--status", status, "--top", top, "-o", "json"];
	return {
		name: "az",
		origin,
		async find(branch, target) {
			const base = { checkedAt: new Date().toISOString(), branch, target, provider: "az" };
			const r = await call(run, "az", list(branch, target, "active", "5"));
			if (r.code !== 0) return { status: "unknown", ...base, hint: cliHint("az", r) };
			const all = parseJson<Record<string, unknown>[]>(r.stdout);
			if (!Array.isArray(all)) return { status: "unknown", ...base, hint: "az printed something that isn't JSON" };
			const p = all[0];
			if (!p) return { status: "none", ...base, hint: `no open PR from ${branch} into ${target}` };
			const i = info(p);
			return { status: "open", ...base, id: i.id, title: i.title, body: i.body, draft: i.draft, url: i.url };
		},
		async description(id) {
			const r = await call(run, "az", ["repos", "pr", "show", "--organization", org, "--id", id, "--query", "description", "-o", "json"]);
			if (r.code !== 0) return { ok: false, hint: `az couldn't read PR ${id}'s description: ${cliHint("az", r)}` };
			const v = parseJson<unknown>(r.stdout);
			return v === undefined ? { ok: false, hint: `az printed PR ${id}'s description as something that isn't JSON` } : { ok: true, body: String(v ?? "") };
		},
		async get(id) {
			const r = await call(run, "az", ["repos", "pr", "show", "--organization", org, "--id", id, "-o", "json"]);
			if (r.code !== 0) return { ok: false, hint: /does not exist|not found|TF401180/i.test(r.stderr) ? `no PR ${id} in ${origin.project}/${origin.repo}` : cliHint("az", r) };
			const p = parseJson<Record<string, unknown>>(r.stdout);
			return p && typeof p === "object" ? { ok: true, pr: info(p) } : { ok: false, hint: "az printed something that isn't JSON" };
		},
		async facts(id) {
			const r = await call(run, "az", ["repos", "pr", "show", "--organization", org, "--id", id, "-o", "json"]);
			if (r.code !== 0) return { ok: false, hint: /does not exist|not found|TF401180/i.test(r.stderr) ? `no PR ${id} in ${origin.project}/${origin.repo}` : cliHint("az", r) };
			const p = parseJson<Record<string, unknown>>(r.stdout);
			if (!p || typeof p !== "object") return { ok: false, hint: "az printed something that isn't JSON" };
			const i = info(p);
			const head = String((p.lastMergeSourceCommit as { commitId?: string } | undefined)?.commitId ?? "");
			// Build policies are CI; a policy or build named DCO is the sign-off check. No policy at all is none.
			const pol = await call(run, "az", ["repos", "pr", "policy", "list", "--organization", org, "--id", id, "-o", "json"]);
			const evals = pol.code === 0 ? parseJson<Record<string, unknown>[]>(pol.stdout) : undefined;
			const named = (e: Record<string, unknown>) => String((e.configuration as { type?: { displayName?: string }; settings?: { displayName?: string } } | undefined)?.settings?.displayName ?? "") + " " + String((e.configuration as { type?: { displayName?: string } } | undefined)?.type?.displayName ?? "");
			const one = (e: Record<string, unknown>) => (e.status === "approved" || e.status === "notApplicable" ? "success" : e.status === "rejected" || e.status === "broken" ? "failure" : "pending");
			const builds = Array.isArray(evals) ? evals.filter((e) => /build/i.test(named(e))) : [];
			let behind: number | null = null;
			if (i.state === "open" && head && i.target) {
				const diff = await call(run, "az", ["devops", "invoke", "--organization", org, "--area", "git", "--resource", "diffs", "--route-parameters", `project=${origin.project}`, `repositoryId=${origin.repo}`, "--query-parameters", `baseVersion=${i.target}`, "baseVersionType=branch", `targetVersion=${head}`, "targetVersionType=commit", "--api-version", "7.1", "--query", "behindCount", "-o", "json"]);
				const n = Number(diff.stdout.trim());
				if (diff.code === 0 && diff.stdout.trim() !== "" && Number.isInteger(n)) behind = n;
			}
			const merge = String(p.mergeStatus ?? "");
			return { ok: true, facts: { id: i.id, url: i.url, state: i.state, draft: i.draft, head, target: i.target, body: i.body, ci: Array.isArray(evals) ? roll(builds.filter((e) => !/dco/i.test(named(e))).map(one)) : null, dco: Array.isArray(evals) ? roll(builds.filter((e) => /dco/i.test(named(e))).map(one)) : null, behind, mergeable: merge === "conflicts" ? "conflict" : merge === "succeeded" ? "clean" : "unknown" } };
		},
		async merged(branch, target) {
			const r = await call(run, "az", list(branch, target, "completed", "1"));
			if (r.code !== 0) return { merged: null, hint: cliHint("az", r) };
			const all = parseJson<Record<string, unknown>[]>(r.stdout);
			if (!Array.isArray(all)) return { merged: null, hint: "az printed something that isn't JSON" };
			return all[0] ? { merged: true, id: String(all[0].pullRequestId ?? "") } : { merged: false };
		},
		async abandoned(branch, target) {
			const r = await call(run, "az", list(branch, target, "all", "20"));
			if (r.code !== 0) return null;
			const all = parseJson<{ pullRequestId?: number; status?: string }[]>(r.stdout);
			if (!Array.isArray(all)) return null;
			const newest = [...all].sort((a, b) => (b.pullRequestId ?? 0) - (a.pullRequestId ?? 0))[0];
			return newest ? newest.status === "abandoned" : false;
		},
		async byBranch(branch) {
			// Active ones first, asked for apart, so an older active PR is never lost behind 20 newer completed ones.
			for (const status of ["active", "all"]) {
				const r = await call(run, "az", ["repos", "pr", "list", "--organization", org, "--project", origin.project, "--repository", origin.repo, "--source-branch", branch, "--status", status, "--top", "20", "-o", "json"]);
				if (r.code !== 0) return { status: "unknown", hint: cliHint("az", r) };
				const all = parseJson<Record<string, unknown>[]>(r.stdout);
				if (!Array.isArray(all)) return { status: "unknown", hint: "az printed something that isn't JSON" };
				const got = branchPr(all.map((p) => ({ ...info(p), head: String((p.lastMergeSourceCommit as { commitId?: string } | undefined)?.commitId ?? "") })));
				if (got.status === "found" || status === "all") return got;
			}
			return { status: "none" };
		},
		async create(branch, target, title, body) {
			// No merge strategy is set: the trunk's branch policy decides it. A hero whose trunk refuses direct pushes may allow
			// rebase and fast-forward only, where a squash on completion is refused; katy:push already makes the branch one
			// commit per feat, each `feat(<feat>): ...` or `root(...): ...`, so a rebase lands them as they are. Katy never
			// completes a PR itself; were it to, it would complete with --merge-strategy rebase, never squash.
			const r = await call(run, "az", ["repos", "pr", "create", "--organization", org, "--project", origin.project, "--repository", origin.repo, "--source-branch", branch, "--target-branch", target, "--title", title, "--description", body, "--draft", "true", "-o", "json"]);
			if (r.code !== 0) return { ok: false, hint: `az couldn't create the PR: ${said("az", r)}` };
			const v = parseJson<{ pullRequestId?: number }>(r.stdout);
			const id = String(v?.pullRequestId ?? "");
			return { ok: true, id, url: id ? web(id) : "" };
		},
		async update(id, title, body) {
			const r = await call(run, "az", ["repos", "pr", "update", "--organization", org, "--id", id, "--title", title, "--description", body, "-o", "json"]);
			return r.code === 0 ? { ok: true, id } : { ok: false, hint: `az couldn't update PR ${id}: ${said("az", r)}` };
		},
		async upload(id, file, bytes) {
			const tok = await call(run, "az", ["account", "get-access-token", "--resource", ADO_RESOURCE, "--query", "accessToken", "-o", "tsv"]);
			if (tok.code !== 0 || !tok.stdout.trim()) throw new Error(`az has no Azure DevOps token (run az login): ${why(tok)}`);
			const name = attachmentName(file, bytes);
			const at = `https://dev.azure.com/${encodeURIComponent(origin.org)}/${encodeURIComponent(origin.project)}/_apis/git/repositories/${encodeURIComponent(origin.repo)}/pullRequests/${id}/attachments/${encodeURIComponent(name)}`;
			const r = await fetcher(`${at}?api-version=7.1`, { method: "POST", headers: { Authorization: `Bearer ${tok.stdout.trim()}`, "Content-Type": "application/octet-stream" }, body: new Uint8Array(bytes) });
			if (r.status === 409) return { name, url: at, markdown: attachmentMarkdown(name, at), reused: true };
			if (!r.ok) throw new Error(`Azure DevOps refused the attachment: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
			const v = (await r.json()) as { url?: string };
			const url = v.url || at;
			return { name, url, markdown: attachmentMarkdown(name, url) };
		},
	};
}

export type ProviderChoice = { provider: PrProvider } | { provider: null; hint: string };

/**
 * The provider for an origin URL: `gh` for GitHub, `az` for Azure DevOps, by the URL, unless `override` names one (a
 * GitHub Enterprise host, read as `host/owner/repo`). Null with a hint for anything else.
 */
export function providerFor(url: string | null, opts: { override?: string | null; run?: Runner; fetch?: typeof fetch } = {}): ProviderChoice {
	if (!url) return { provider: null, hint: "the hero has no origin remote" };
	const o = parseOrigin(url);
	const want = opts.override?.trim() || null;
	if (want && want !== "gh" && want !== "az") return { provider: null, hint: `pr-provider ${want} isn't one katy knows: gh or az` };
	if (want === "gh" || (!want && o?.host === "github")) {
		const g = o?.host === "github" ? o : anyGithub(url);
		return g && g.host === "github" ? { provider: ghProvider(g, opts.run) } : { provider: null, hint: `origin ${url} isn't a host/owner/repo URL gh can use` };
	}
	if (want === "az" || (!want && o?.host === "ado")) return o?.host === "ado" ? { provider: azProvider(o, opts.run, opts.fetch) } : { provider: null, hint: `origin ${url} isn't an Azure DevOps URL az can use` };
	return { provider: null, hint: "origin is neither Azure DevOps nor GitHub (set katy: pr-provider: gh|az in .nosedive/local/config.yaml for another host)" };
}

// A PR's URL, read once for every reader (watches, ready-check, an effort's work PRs): beside parseOrigin, so the PR
// readers depend on this module and never on one another (katy#340).

/** A PR on GitHub (github.com or an Enterprise host) or Azure DevOps, by what gh or az needs to reach it. */
export type PrRef =
	| { host: "github"; hostname: string; owner: string; repo: string; number: number }
	| { host: "ado"; org: string; project: string; repo: string; number: number };

const positive = (text: string | undefined) => {
	const n = Number(text);
	return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const decode = (text: string) => {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
};

/** The GitHub Enterprise hosts the pilot trusts katy to read PRs on (`KATY_GH_HOSTS`, comma-separated), lowercased. */
export const trustedHosts = (env: NodeJS.ProcessEnv = process.env): string[] => (env.KATY_GH_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

/**
 * A PR's own URL, as katy reads one (a watch, `katy:pr --ready-check`); refused `invalid` for anything else, and
 * `untrusted-host` for a GitHub host that is neither github.com nor one `KATY_GH_HOSTS` names. GitHub:
 * `https://<host>/<owner>/<repo>/pull/<n>`, with any tab, query or fragment after it. Azure DevOps:
 * `https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<n>` or `https://<org>.visualstudio.com/...`.
 * `pr` is the canonical URL (no fragment, no query), `url` the URL as given, for what else it carries.
 */
export function parsePrUrl(input: string, env: NodeJS.ProcessEnv = process.env): { pr: string; ref: PrRef; url: URL } {
	let url: URL;
	try {
		url = new URL(input.trim());
	} catch {
		throw new KatyError(`A PR is named by its URL (GitHub or Azure DevOps), not ${JSON.stringify(input.slice(0, 200))}.`, 400, "invalid");
	}
	if (url.protocol !== "https:") throw new KatyError("A PR's URL is https.", 400, "invalid");
	const parts = url.pathname.split("/").filter(Boolean).map(decode);
	// Each name goes into a gh api path or an az route parameter: one decoded into a slash, a dot segment, a control or a
	// leading dash (an option) could reach another endpoint, so it is refused.
	if (parts.some((part) => /[/\\\u0000-\u001f\u007f?#]/.test(part) || part === "." || part === ".." || part.startsWith("-"))) {
		throw new KatyError(`A PR's URL names its owner, project and repo plainly, not ${JSON.stringify(input.slice(0, 200))}.`, 400, "invalid");
	}
	const host = url.hostname.toLowerCase();
	const ado = host === "dev.azure.com" ? { org: parts[0], rest: parts.slice(1) } : host.endsWith(".visualstudio.com") ? { org: host.slice(0, -".visualstudio.com".length), rest: parts[0]?.toLowerCase() === "defaultcollection" ? parts.slice(1) : parts } : null;
	if (ado) {
		const [project, git, repo, kind, n] = ado.rest;
		const number = positive(n);
		// An org is one plain name (letters, digits, dashes): a dotted `<a.b>.visualstudio.com` subdomain names none.
		if (!ado.org || !/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(ado.org) || !project || git !== "_git" || !repo || kind?.toLowerCase() !== "pullrequest" || !number) throw new KatyError(`An Azure DevOps PR's URL is https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>, not ${JSON.stringify(input.slice(0, 200))}.`, 400, "invalid");
		const pr = `https://dev.azure.com/${encodeURIComponent(ado.org)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}/pullrequest/${number}`;
		return { pr, ref: { host: "ado", org: ado.org, project, repo, number }, url };
	}
	const [owner, repo, kind, n] = parts;
	const number = positive(n);
	if (!owner || !repo || kind !== "pull" || !number) throw new KatyError(`A GitHub PR's URL is https://<host>/<owner>/<repo>/pull/<number>, not ${JSON.stringify(input.slice(0, 200))}.`, 400, "invalid");
	// gh sends a GitHub Enterprise token (GH_ENTERPRISE_TOKEN) to whatever --hostname it is given: only github.com and the
	// Enterprise hosts the pilot trusts (KATY_GH_HOSTS, comma-separated) are read.
	if (host !== "github.com" && !trustedHosts(env).includes(host)) throw new KatyError(`katy reads PRs only on github.com, Azure DevOps and the GitHub Enterprise hosts KATY_GH_HOSTS names, not ${host}.`, 400, "untrusted-host");
	return { pr: `https://${host}/${owner}/${repo}/pull/${number}`, ref: { host: "github", hostname: host, owner, repo, number }, url };
}
