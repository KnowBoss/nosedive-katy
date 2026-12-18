import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renameBusySync } from "./busy-rename.ts";
import { ID, KatyError, UNSORTED_THREAD, type KatyChannel } from "./channel.ts";
import { chatText } from "./hooks.ts";
import type { Hero } from "./hero.ts";
import { cliHint, runCmd, type Runner } from "./pr.ts";
import { secretsOf } from "./state.ts";

// PR watches (katy-rpc 1.27.0, nosedive-katy#247): katy asks someone a question on a PR (a reviewer, its owner) and hears
// the answer. A watch names a PR comment thread (or a whole PR) on GitHub or Azure DevOps and the katy thread it belongs
// to; a named app's katy:rpc (the long-lived process: brij) polls each watch through gh or az, as katy's other PR reads
// do, and turns each new reply into a `pr-reply` item in that katy thread for katy's next wait. A whole GitHub PR's watch
// hears its reviews too (approved, changes requested, commented, dismissed; nosedive-katy#193). Pure code: no model reads
// or writes anything here. The store keeps no comment text, only where each watch stands.

/** How often a watch is checked while replies come: every 5 minutes. */
export const WATCH_INTERVAL_MS = 5 * 60_000;
/** The longest wait between two checks of a quiet watch: the interval doubles per quiet check up to this. */
export const WATCH_MAX_INTERVAL_MS = 30 * 60_000;
/** How long a watch lives unless its PR closes first: 3 days. */
export const WATCH_DAYS = 3;
/** The longest a watch may be asked to live. */
export const WATCH_MAX_DAYS = 30;
/** How often a named app's rpc looks for due watches (KATY_PR_WATCH_TICK_MS overrides it, for tests). */
export const WATCH_TICK_MS = 60_000;
/** The most watches katy keeps at once. */
export const MAX_WATCHES = 50;
/** An excerpt's length in code points: enough to tell what the reply says, no more (the issue: store no more text than needed). */
export const EXCERPT = 280;
/** The most replies one check of one watch turns into items: the rest wait for the next check. */
export const MAX_REPLIES = 10;

/** A PR on GitHub (github.com or an Enterprise host) or Azure DevOps, by what gh or az needs to reach it. */
export type PrRef =
	| { host: "github"; hostname: string; owner: string; repo: string; number: number }
	| { host: "ado"; org: string; project: string; repo: string; number: number };
/**
 * The comment thread a watch follows: on GitHub a review comment's thread (`review`, its root comment's id) or the PR's
 * conversation after one comment (`issue-comment`, GitHub's conversation has no threads); on Azure DevOps a discussion
 * thread (`ado`). Null: every comment on the PR.
 */
export type CommentThread = { kind: "review" | "issue-comment" | "ado"; id: string };
export type PrWatch = {
	id: string;
	/** The PR's own URL, canonical (no fragment, no query). */
	pr: string;
	ref: PrRef;
	thread: CommentThread | null;
	/** The katy thread the replies go to. */
	katyThread: string;
	/** Who katy asked there (a login, a unique name or a display name), or null. */
	asked: string | null;
	/** Who opened the comment thread, read when the watch was made: their own follow-ups are katy's or the pilot's, never a reply. */
	opener: string | null;
	createdAt: string;
	expiresAt: string;
	lastCheckedAt: string | null;
	nextCheckAt: string;
	/** Checks in a row that found nothing new: the backoff's exponent. */
	quiet: number;
	/**
	 * The newest comment seen, per stream: GitHub's conversation (`issues`) and review comments (`pulls`) each by id (each
	 * stream's ids only grow, but the two are numbered apart), a whole GitHub PR's reviews (`reviews`) by when each was
	 * submitted, then id (a review's id is given when it is started, so a review left pending a while would sort before
	 * one submitted meanwhile), Azure DevOps's (`ado`) by published time. A stream with no entry has had no comment seen
	 * yet; a whole GitHub PR's watch stored before reviews were read has no `reviews` entry, and its next check takes every
	 * review there as seen, so it never replays old ones.
	 */
	lastSeen: Record<string, string>;
	/** How many replies the watch has turned into items. */
	replies: number;
	/** Why the last check failed (gh or az's hint), until one succeeds; katy is told once when checks start failing. */
	lastError?: string;
};
/** Which of a host's comment lists a comment comes from: its order is compared only within it. */
export type Stream = "issues" | "pulls" | "reviews" | "ado";
/** A GitHub review's state as a reply item names it. */
export type ReviewState = "approved" | "changes requested" | "commented" | "dismissed";
const REVIEW_STATES: Record<string, ReviewState> = { APPROVED: "approved", CHANGES_REQUESTED: "changes requested", COMMENTED: "commented", DISMISSED: "dismissed" };
/** One comment as a host reports it, reduced to what a reply item needs. */
/**
 * `author` is the name a reply shows; `who` is the account it is matched by (the person asked, the opener): a GitHub login,
 * or an Azure DevOps unique name, never a display name, which two accounts may share. `id` is the host's id when `order`
 * is not it (a review's). A review carries its `review` state; a diff comment its file `path` and `line`.
 */
export type Comment = { stream: Stream; order: string; id?: string; author: string; who: string; body: string; url: string; at: string; thread: string | null; review?: ReviewState; path?: string; line?: number };

const store = (dir: string) => join(dir, "pr-watches.json");
const lockDir = (dir: string) => join(dir, "pr-watches.lock");

/**
 * The watches as stored, oldest first; none for a missing file. A store that can't be read or isn't a list of watches is
 * refused `broken`, never read as empty, so no add, drop or poll ever writes over the watches it holds; it stays as it is
 * for the pilot to mend or remove.
 */
export function readWatches(dir: string): PrWatch[] {
	let text: string;
	try {
		text = readFileSync(store(dir), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw new KatyError(`katy can't read its PR watches (${store(dir)}): ${(error as Error).message}`, 500, "broken");
	}
	let raw: { watches?: unknown } | null = null;
	try {
		raw = JSON.parse(text) as { watches?: unknown };
	} catch { /* below */ }
	if (!raw || typeof raw !== "object" || !Array.isArray(raw.watches)) throw new KatyError(`katy's PR watches (${store(dir)}) aren't a list of watches: mend or remove the file; katy changes nothing until then.`, 500, "broken");
	return (raw.watches as PrWatch[]).filter((w) => w && typeof w.id === "string" && typeof w.pr === "string" && w.ref && typeof w.katyThread === "string").map(upgrade);
}

/** Writes the store whole: a temp file beside it, renamed over it, so a reader never sees half of it. */
function writeWatches(dir: string, watches: PrWatch[]) {
	mkdirSync(dir, { recursive: true });
	const tmp = join(dir, `.pr-watches.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
	try {
		writeFileSync(tmp, `${JSON.stringify({ watches }, null, "\t")}\n`, { mode: 0o600 });
		renameBusySync(tmp, store(dir));
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Runs `work` holding the store's lock (a directory, made atomically): every change to the store reads it, changes it and
 * writes it under the lock, so the CLI, an app's rpc and a second app's poller never lose each other's change. A lock
 * older than 30 s is a dead holder's and is taken over; one held past 5 s fails `busy`.
 */
export async function withWatchLock<T>(dir: string, work: () => Promise<T> | T): Promise<T> {
	mkdirSync(dir, { recursive: true });
	const lock = lockDir(dir);
	const deadline = Date.now() + 5_000;
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			try {
				if (Date.now() - statSync(lock).mtimeMs > 30_000) rmdirSync(lock);
			} catch { /* gone meanwhile */ }
			if (Date.now() > deadline) throw new KatyError("katy's PR watches are being changed by another process: try again shortly.", 503, "busy");
			await sleep(25);
		}
	}
	try {
		return await work();
	} finally {
		try {
			rmdirSync(lock);
		} catch { /* taken over as stale */ }
	}
}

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

/**
 * A PR's URL (`parsePrUrl`), and the comment thread it or `--thread` names, as a watch takes them. On GitHub the URL's
 * fragment names it, `#discussion_r<id>` (a review comment's thread) or `#issuecomment-<id>` (the conversation after
 * that comment); on Azure DevOps `discussionId=<id>` in its query. `--thread` names the thread instead:
 * `discussion_r<id>`, `r<id>` or a bare id (a review comment) or `issuecomment-<id>` on GitHub, a thread id on Azure
 * DevOps.
 */
export function parseWatchUrl(input: string, threadParam = "", env: NodeJS.ProcessEnv = process.env): { pr: string; ref: PrRef; thread: CommentThread | null } {
	const { pr, ref, url } = parsePrUrl(input, env);
	const given = threadParam.trim();
	if (ref.host === "ado") {
		const raw = given || url.searchParams.get("discussionId") || "";
		if (raw && !positive(raw)) throw new KatyError(`An Azure DevOps comment thread is named by its number, not ${JSON.stringify(raw.slice(0, 80))}.`, 400, "invalid");
		return { pr, ref, thread: raw ? { kind: "ado", id: String(positive(raw)) } : null };
	}
	const raw = given || url.hash.replace(/^#/, "");
	let thread: CommentThread | null = null;
	if (raw) {
		const review = /^(?:discussion_r|r)?(\d+)$/.exec(raw);
		const issue = /^issuecomment-(\d+)$/.exec(raw);
		if (review && positive(review[1])) thread = { kind: "review", id: review[1]! };
		else if (issue && positive(issue[1])) thread = { kind: "issue-comment", id: issue[1]! };
		// Any other fragment (a review's, a file's) names no comment thread: the whole PR is watched, unless --thread said one.
		else if (given) throw new KatyError(`A GitHub comment thread is discussion_r<id> (a review comment's) or issuecomment-<id>, not ${JSON.stringify(given.slice(0, 80))}.`, 400, "invalid");
	}
	return { pr, ref, thread };
}

/** Where a watch's thread opens: the PR's page at its comment. */
export function threadUrl(w: Pick<PrWatch, "pr" | "thread">): string {
	if (!w.thread) return w.pr;
	if (w.thread.kind === "ado") return `${w.pr}?discussionId=${w.thread.id}`;
	return `${w.pr}#${w.thread.kind === "review" ? `discussion_r${w.thread.id}` : `issuecomment-${w.thread.id}`}`;
}

/** The comment thread as an item names it: `discussion_r<id>`, `issuecomment-<id>`, or Azure DevOps's thread id; null for the whole PR. */
const threadName = (t: CommentThread | null) => (!t ? null : t.kind === "review" ? `discussion_r${t.id}` : t.kind === "issue-comment" ? `issuecomment-${t.id}` : t.id);

/** A host answer read as JSON, or undefined. */
function json<T>(text: string): T | undefined {
	try {
		return JSON.parse(text) as T;
	} catch {
		return undefined;
	}
}

/** JSON lines (gh's `--jq` prints one value per line), each parsed; undefined when any line isn't JSON. */
function lines<T>(text: string): T[] | undefined {
	const out: T[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		const value = json<T>(line);
		if (value === undefined) return undefined;
		out.push(value);
	}
	return out;
}

type Ghc = { id: number; user: string | null; body: string | null; url: string | null; at: string | null; reply: number | null; path?: string | null; line?: number | null };
// A diff comment's line is where it stands now, else (the diff moved on) where it was written; a conversation comment has neither.
const GH_COMMENT = "{id: .id, user: .user.login, body: .body, url: .html_url, at: .created_at, reply: .in_reply_to_id, path: .path, line: (.line // .original_line)}";
type Ghr = { id: number; user: string | null; state: string | null; body: string | null; url: string | null; at: string | null };
const GH_REVIEW = "{id: .id, user: .user.login, state: .state, body: .body, url: .html_url, at: .submitted_at}";

/** What one check reads: the PR's state, and its comments in the watch's scope, oldest first. */
export type Read = { ok: true; state: "open" | "closed" | "merged"; comments: Comment[] } | { ok: false; hint: string };

async function call(run: Runner, cmd: string, args: string[]) {
	try {
		return await run(cmd, args, { timeoutMs: 30_000 });
	} catch (error) {
		return { code: 1 as number | string, stdout: "", stderr: (error as Error).message };
	}
}

async function readGithub(ref: Extract<PrRef, { host: "github" }>, thread: CommentThread | null, run: Runner): Promise<Read> {
	const base = `repos/${ref.owner}/${ref.repo}`;
	const host = ref.hostname === "github.com" ? [] : ["--hostname", ref.hostname];
	const pr = await call(run, "gh", ["api", ...host, `${base}/pulls/${ref.number}`, "--jq", "{state: .state, merged: .merged}"]);
	if (pr.code !== 0) return { ok: false, hint: /not found|404/i.test(pr.stderr) ? `no PR ${ref.number} in ${ref.owner}/${ref.repo}` : cliHint("gh", pr) };
	const facts = json<{ state?: string; merged?: boolean }>(pr.stdout.trim());
	if (!facts) return { ok: false, hint: "gh printed something that isn't JSON" };
	const state = facts.merged ? "merged" : facts.state === "closed" ? "closed" : "open";
	const read = async <T>(path: string, shape: string): Promise<{ all: T[] } | { hint: string }> => {
		const r = await call(run, "gh", ["api", ...host, "--paginate", `${base}/${path}?per_page=100`, "--jq", `.[] | ${shape}`]);
		if (r.code !== 0) return { hint: cliHint("gh", r) };
		const all = lines<T>(r.stdout);
		return all ? { all } : { hint: "gh printed something that isn't JSON" };
	};
	const scopes = !thread ? ["issues", "pulls"] : thread.kind === "review" ? ["pulls"] : ["issues"];
	const comments: Comment[] = [];
	for (const scope of scopes) {
		const got = await read<Ghc>(`${scope === "issues" ? "issues" : "pulls"}/${ref.number}/comments`, GH_COMMENT);
		if ("hint" in got) return { ok: false, hint: got.hint ?? "gh failed" };
		for (const c of got.all) {
			if (!Number.isSafeInteger(c.id)) continue;
			// A review thread is its root comment and every reply to it; the conversation, every comment from the one named on.
			if (thread?.kind === "review" && String(c.id) !== thread.id && String(c.reply ?? "") !== thread.id) continue;
			if (thread?.kind === "issue-comment" && c.id < Number(thread.id)) continue;
			const author = c.user ?? "";
			const own = scope === "pulls" ? `discussion_r${c.reply ?? c.id}` : null;
			const where = scope === "pulls" && typeof c.path === "string" && c.path ? { path: c.path, ...(Number.isSafeInteger(c.line) && c.line! > 0 ? { line: c.line! } : {}) } : {};
			comments.push({ stream: scope === "issues" ? "issues" : "pulls", order: String(c.id), author, who: author, body: c.body ?? "", url: c.url ?? "", at: c.at ?? "", thread: thread ? threadName(thread) : own, ...where });
		}
	}
	// A whole PR's reviews too (an approval, changes requested), as their own stream: a review comment's thread or the
	// conversation after one comment has none.
	if (!thread) {
		const got = await read<Ghr>(`pulls/${ref.number}/reviews`, GH_REVIEW);
		if ("hint" in got) return { ok: false, hint: got.hint ?? "gh failed" };
		for (const r of got.all) {
			// Own keys only: a state the host makes up (`toString`, `constructor`) names no review.
			const review = typeof r.state === "string" && Object.hasOwn(REVIEW_STATES, r.state) ? REVIEW_STATES[r.state] : undefined;
			// A pending review is its author's draft, not yet said; it comes once submitted.
			if (!Number.isSafeInteger(r.id) || !review || !r.at || Number.isNaN(Date.parse(r.at))) continue;
			// A "commented" review with no words of its own is the wrapper GitHub makes for diff comments and their replies:
			// those come as review comments, with their file and line. Changes requested, approved or dismissed counts bare.
			if (review === "commented" && !(r.body ?? "").trim()) continue;
			const at = new Date(r.at).toISOString();
			const author = r.user ?? "";
			comments.push({ stream: "reviews", order: `${at} ${String(r.id).padStart(20, "0")}`, id: String(r.id), author, who: author, body: r.body ?? "", url: r.url ?? "", at: r.at, thread: null, review });
		}
	}
	// Oldest first by when each was written; ids order only within one stream (conversation and review comments are numbered apart).
	comments.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.stream === b.stream ? (a.stream === "reviews" ? (a.order < b.order ? -1 : a.order > b.order ? 1 : 0) : Number(a.order) - Number(b.order)) : 0));
	// A whole PR has no opener to leave out, but katy's own comments and reviews are posted as gh's account there (the
	// pilot's): they are never a reply. A thread's watch leaves out its opener instead, and needs its anchor, so keeps all.
	if (!thread) {
		const me = await viewer(ref.hostname, run);
		if ("hint" in me) return { ok: false, hint: me.hint };
		return { ok: true, state, comments: comments.filter((c) => !wroteBy(c, me.login)) };
	}
	return { ok: true, state, comments };
}

/** gh's own login per host, per runner (one lookup a process for the real gh): read once it is known, never cached on failure. */
const viewers = new WeakMap<Runner, Map<string, string>>();
async function viewer(hostname: string, run: Runner): Promise<{ login: string } | { hint: string }> {
	const known = viewers.get(run)?.get(hostname);
	if (known) return { login: known };
	const r = await call(run, "gh", ["api", ...(hostname === "github.com" ? [] : ["--hostname", hostname]), "user", "--jq", ".login"]);
	const login = r.stdout.trim();
	// gh's account is unknown: a read that might echo katy's own comments back fails, as any other gh failure does.
	if (r.code !== 0 || !login) return { hint: r.code !== 0 ? cliHint("gh", r) : "gh named no account" };
	if (!viewers.has(run)) viewers.set(run, new Map());
	viewers.get(run)!.set(hostname, login);
	return { login };
}

type AdoComment = { id?: number; author?: { displayName?: string; uniqueName?: string }; content?: string; commentType?: string; publishedDate?: string; isDeleted?: boolean };
type AdoThread = { id?: number; comments?: AdoComment[]; isDeleted?: boolean };

async function readAdo(ref: Extract<PrRef, { host: "ado" }>, thread: CommentThread | null, run: Runner, pr: string): Promise<Read> {
	const org = `https://dev.azure.com/${encodeURIComponent(ref.org)}`;
	const show = await call(run, "az", ["repos", "pr", "show", "--organization", org, "--id", String(ref.number), "--query", "status", "-o", "json"]);
	if (show.code !== 0) return { ok: false, hint: /does not exist|not found|TF401180/i.test(show.stderr) ? `no PR ${ref.number} in ${ref.project}/${ref.repo}` : cliHint("az", show) };
	const status = json<string>(show.stdout.trim());
	if (typeof status !== "string") return { ok: false, hint: "az printed something that isn't JSON" };
	const state = status === "completed" ? "merged" : status === "abandoned" ? "closed" : "open";
	const route = ["--route-parameters", `project=${ref.project}`, `repositoryId=${ref.repo}`, `pullRequestId=${ref.number}`, ...(thread ? [`threadId=${thread.id}`] : [])];
	const r = await call(run, "az", ["devops", "invoke", "--organization", org, "--area", "git", "--resource", "pullRequestThreads", ...route, "--api-version", "7.1", "-o", "json"]);
	if (r.code !== 0) return { ok: false, hint: /does not exist|not found|TF401180|TF401181/i.test(r.stderr) && thread ? `no comment thread ${thread.id} on PR ${ref.number}` : cliHint("az", r) };
	const body = json<AdoThread & { value?: AdoThread[] }>(r.stdout);
	if (!body || typeof body !== "object") return { ok: false, hint: "az printed something that isn't JSON" };
	const threads = thread ? [body] : Array.isArray(body.value) ? body.value : [];
	const comments: Comment[] = [];
	for (const t of threads) {
		if (t.isDeleted || !Array.isArray(t.comments)) continue;
		for (const c of t.comments) {
			// Text comments only: a system comment (a vote, a push, a status change) is no one's reply.
			if (c.isDeleted || (c.commentType && c.commentType !== "text") || !c.publishedDate || Number.isNaN(Date.parse(c.publishedDate))) continue;
			comments.push({ stream: "ado", order: new Date(c.publishedDate).toISOString(), author: c.author?.displayName || c.author?.uniqueName || "", who: c.author?.uniqueName ?? "", body: c.content ?? "", url: `${pr}?discussionId=${t.id ?? ""}`, at: c.publishedDate, thread: String(t.id ?? "") });
		}
	}
	comments.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
	return { ok: true, state, comments };
}

/** Reads a watch's PR: its state and the comments in its scope, through gh or az. Never throws: a failure is a hint. */
export function readPr(w: Pick<PrWatch, "ref" | "thread" | "pr">, run: Runner): Promise<Read> {
	return w.ref.host === "github" ? readGithub(w.ref, w.thread, run) : readAdo(w.ref, w.thread, run, w.pr);
}

/** Whether `comment` was written by account `who` (a GitHub login or an Azure DevOps unique name, any case, a leading @ dropped). */
export function wroteBy(comment: Pick<Comment, "who">, who: string | null): boolean {
	const want = (who ?? "").trim().replace(/^@/, "").toLowerCase();
	return Boolean(want) && comment.who.trim().replace(/^@/, "").toLowerCase() === want;
}

/** Whether `c` comes after the newest comment seen in its stream: a larger GitHub id, a later review or Azure DevOps time. */
const unseen = (c: Comment, seen: Record<string, string>) => {
	const last = seen[c.stream];
	return last === undefined || (c.stream === "ado" || c.stream === "reviews" ? c.order > last : Number(c.order) > Number(last));
};

/** Whether `w` reads a whole GitHub PR's reviews: its `reviews` cursor starts empty ("" comes before every review), seen as of when it was made. */
const readsReviews = (w: Pick<PrWatch, "ref" | "thread">) => w.ref.host === "github" && !w.thread;

/** `seen` moved past each of `comments`, per stream. */
function seenPast(seen: Record<string, string>, comments: readonly Comment[]): Record<string, string> {
	const out = { ...seen };
	for (const c of comments) if (unseen(c, out)) out[c.stream] = c.order;
	return out;
}

/** A store's watch in the current shape: an older one's single `lastSeen` (a string or null, one stream) as a record. */
function upgrade(w: PrWatch): PrWatch {
	const raw = w.lastSeen as unknown;
	if (raw && typeof raw === "object" && !Array.isArray(raw)) return w;
	const stream: Stream = w.ref?.host === "ado" ? "ado" : w.thread?.kind === "issue-comment" ? "issues" : "pulls";
	return { ...w, lastSeen: typeof raw === "string" ? { [stream]: raw } : {} };
}

/** A reply's words cut to EXCERPT code points on one line, credentials and the hero's secrets redacted. */
export function excerpt(body: string, secrets: readonly string[] = []): string {
	const flat = chatText(body, secrets).replace(/\s+/g, " ").trim();
	const points = [...flat];
	return points.length > EXCERPT ? `${points.slice(0, EXCERPT - 1).join("")}…` : flat;
}

/** The wait before a watch's next check, after `quiet` quiet checks in a row: 5, 10, 20, then 30 minutes. */
export function nextWait(quiet: number, base = WATCH_INTERVAL_MS): number {
	return Math.min(WATCH_MAX_INTERVAL_MS, base * 2 ** Math.min(Math.max(quiet, 0), 6));
}

/** A watch as katy:watch-pr lists it. */
export function watchView(w: PrWatch, titles: ReadonlyMap<string, string | undefined> = new Map()) {
	return {
		id: w.id, pr: w.pr, host: w.ref.host, number: w.ref.number, thread: threadName(w.thread), threadUrl: threadUrl(w), katyThread: w.katyThread,
		katyThreadTitle: titles.get(w.katyThread) ?? null, asked: w.asked, createdAt: w.createdAt, expiresAt: w.expiresAt, lastCheckedAt: w.lastCheckedAt,
		nextCheckAt: w.nextCheckAt, replies: w.replies, ...(w.lastError ? { lastError: w.lastError } : {}),
	};
}
export type WatchView = ReturnType<typeof watchView>;

/** The runner a watch reads through: the caller's, else gh and az themselves, unless KATY_PR_WATCH_RUN=off (tests) makes every call fail. */
export function watchRunner(run: Runner | undefined, env: NodeJS.ProcessEnv = process.env): Runner {
	if (run) return run;
	if (env.KATY_PR_WATCH_RUN === "off") return async (cmd) => ({ code: "ENOENT", stdout: "", stderr: `${cmd} is off for katy's PR watches (KATY_PR_WATCH_RUN=off)` });
	return runCmd;
}

/** The open katy threads by id, with their titles: a watch's katy thread must be one. */
async function openThreads(channel: KatyChannel): Promise<Map<string, string | undefined>> {
	return new Map((await channel.threads()).filter((t) => t.state !== "deleted").map((t) => [t.id, t.title]));
}

/**
 * Adds a watch (katy:watch-pr <url> --katy-thread <id>): the PR and comment thread `url` and `thread` name, replies to go
 * to `katyThread`, which must be a thread katy has (not deleted). It reads the PR once now, through gh or az: what is
 * there already is seen (only later replies count), the thread's opener is recorded (their own follow-ups are no reply),
 * and a PR that can't be read, or is closed, is refused. The same PR, thread and katy thread again answers the watch that
 * exists (`existing`), so an app's resend adds nothing.
 */
export async function addWatch(channel: KatyChannel, o: { url: string; thread?: string; katyThread: string; asked?: string; days?: number; run?: Runner; now?: () => number; env?: NodeJS.ProcessEnv }) {
	const parsed = parseWatchUrl(o.url, o.thread ?? "", o.env ?? process.env);
	if (!ID.test(o.katyThread)) throw new KatyError("--katy-thread names a katy thread by its id.", 400, "invalid");
	const days = o.days ?? WATCH_DAYS;
	if (!Number.isFinite(days) || days <= 0 || days > WATCH_MAX_DAYS) throw new KatyError(`--days takes more than 0 and at most ${WATCH_MAX_DAYS} days.`, 400, "invalid");
	const asked = (o.asked ?? "").trim().replace(/^@/, "").slice(0, 120) || null;
	const titles = await openThreads(channel);
	if (!titles.has(o.katyThread) || o.katyThread === UNSORTED_THREAD) throw new KatyError(`katy has no thread ${o.katyThread} to send the replies to: name one of its threads (katy:thread lists them).`, 404, "no-thread");
	const same = (w: PrWatch) => w.pr === parsed.pr && threadName(w.thread) === threadName(parsed.thread) && w.katyThread === o.katyThread;
	const had = readWatches(channel.dir).find(same);
	if (had) return { watch: watchView(had, titles), existing: true };
	const run = watchRunner(o.run, o.env);
	const read = await readPr({ ...parsed }, run);
	if (!read.ok) throw new KatyError(`katy couldn't read ${parsed.pr}, so it watches nothing: ${read.hint}.`, 502, "unreachable");
	if (read.state !== "open") throw new KatyError(`${parsed.pr} is ${read.state}: there is nothing to watch.`, 409, "closed");
	// A named thread must be there: its first comment is the one named (a review thread's root, the conversation's anchor),
	// whose author is the opener; never a later commenter's, whose answers would then pass for the opener's own.
	const anchor = read.comments.find((c) => c.order === parsed.thread?.id && (parsed.thread.kind === "ado" || c.stream === (parsed.thread.kind === "review" ? "pulls" : "issues")));
	if (parsed.thread && parsed.thread.kind !== "ado" && !anchor) throw new KatyError(`${parsed.pr} has no comment ${threadName(parsed.thread)}.`, 404, "no-comment-thread");
	if (parsed.thread?.kind === "ado" && !read.comments.length) throw new KatyError(`${parsed.pr} has no comment thread ${threadName(parsed.thread)}.`, 404, "no-comment-thread");
	const now = o.now?.() ?? Date.now();
	const watch: PrWatch = {
		id: randomUUID(), pr: parsed.pr, ref: parsed.ref, thread: parsed.thread, katyThread: o.katyThread, asked,
		opener: !parsed.thread ? null : (anchor ?? read.comments[0])?.who || null,
		createdAt: new Date(now).toISOString(), expiresAt: new Date(now + days * 86_400_000).toISOString(), lastCheckedAt: new Date(now).toISOString(),
		nextCheckAt: new Date(now + nextWait(0)).toISOString(), quiet: 0, lastSeen: seenPast(readsReviews(parsed) ? { reviews: "" } : {}, read.comments), replies: 0,
	};
	return withWatchLock(channel.dir, () => {
		const all = readWatches(channel.dir);
		const raced = all.find(same);
		if (raced) return { watch: watchView(raced, titles), existing: true };
		if (all.length >= MAX_WATCHES) throw new KatyError(`katy keeps at most ${MAX_WATCHES} PR watches: drop one first (katy:watch-pr --drop <watch>).`, 409, "too-many");
		writeWatches(channel.dir, [...all, watch]);
		return { watch: watchView(watch, titles), existing: false };
	});
}

/** Drops a watch by its id (or the first 8 characters of it); `missing` when there is none. */
export async function dropWatch(channel: KatyChannel, id: string) {
	const want = id.trim().toLowerCase();
	if (!/^[0-9a-f-]{8,36}$/.test(want)) throw new KatyError("--drop names a watch by its id (katy:watch-pr --list shows them).", 400, "invalid");
	return withWatchLock(channel.dir, () => {
		const all = readWatches(channel.dir);
		const hits = all.filter((w) => w.id === want || (want.length < 36 && w.id.startsWith(want)));
		if (hits.length !== 1) throw new KatyError(hits.length ? `More than one watch starts ${want}: give its whole id.` : `katy has no PR watch ${want}.`, hits.length ? 400 : 404, hits.length ? "invalid" : "missing");
		writeWatches(channel.dir, all.filter((w) => w !== hits[0]));
		return { dropped: watchView(hits[0]!) };
	});
}

/** The watches, oldest first, each with its katy thread's title. */
export async function listWatches(channel: KatyChannel) {
	const titles = await openThreads(channel);
	return { watches: readWatches(channel.dir).map((w) => watchView(w, titles)), interval: WATCH_INTERVAL_MS / 60_000, maxInterval: WATCH_MAX_INTERVAL_MS / 60_000 };
}

export type Ended = { id: string; pr: string; reason: "expired" | "closed" | "merged" | "thread-deleted" };
export type CheckReport = { checked: number; replies: number; ended: Ended[]; failed: number };

/**
 * One round of the poller: each watch past its expiry, or whose katy thread was deleted, is dropped; each due watch
 * (`nextCheckAt` passed, or every one with `force`) has its PR read through gh or az outside any lock. A reply is a
 * comment after the newest one seen, not written by the thread's opener: each becomes a `pr-reply` item in the watch's
 * katy thread naming the PR, the comment thread, the author and an excerpt, and whether the author is the person asked;
 * a review its state, a diff comment its file and line.
 * Under the store's lock the watch is written only if no other poller moved it meanwhile (its `lastSeen` is still the one
 * this round read from), so two apps' pollers never post a reply twice. A quiet check doubles the wait to the next one
 * (5, 10, 20, then 30 minutes); a reply sets it back to 5. A PR that closed or merged ends its watch after its last replies.
 */
export async function checkWatches(hero: Hero, channel: KatyChannel, o: { run?: Runner; now?: () => number; force?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<CheckReport> {
	const clock = () => o.now?.() ?? Date.now();
	const report: CheckReport = { checked: 0, replies: 0, ended: [], failed: 0 };
	const start = readWatches(channel.dir);
	if (!start.length) return report;
	const run = watchRunner(o.run, o.env);
	const states = new Map((await channel.threads()).map((t) => [t.id, t.state]));
	const secrets = secretsOf(hero);
	type Outcome = { from: string; read: Read; at: number };
	const outcomes = new Map<string, Outcome>();
	const cursor = (w: PrWatch) => JSON.stringify(w.lastSeen);
	let ending = false;
	for (const w of start) {
		const now = clock();
		if (Date.parse(w.expiresAt) <= now || states.get(w.katyThread) === "deleted") {
			ending = true;
			continue;
		}
		if (!o.force && Date.parse(w.nextCheckAt) > now) continue;
		outcomes.set(w.id, { from: cursor(w), read: await readPr(w, run), at: clock() });
	}
	// Nothing due and nothing ended: the store stays as it is, unwritten.
	if (!outcomes.size && !ending) return report;
	await withWatchLock(channel.dir, async () => {
		const kept: PrWatch[] = [];
		// The replies the log already holds, by watch and comment: a reply posted by a round that died before it saved its
		// cursor is never posted again.
		let posted: Set<string> | null = null;
		const delivered = async () => (posted ??= new Set((await channel.events()).flatMap((e) => (e.kind === "signal" && e.type === "pr-reply" && e.data.watch && e.data.comment ? [`${e.data.watch} ${e.data.comment}`] : []))));
		// Ended (expired, closed, merged) or failing: katy hears it once, in the watch's thread, so a watch never ends silently.
		// Never in a thread katy closed: a notice would reopen it for nothing.
		const notice = async (w: PrWatch, event: "ended" | "failing", data: Record<string, string>) => states.get(w.katyThread) === "resolved" ? undefined :
			channel.prWatchNote(w.katyThread, { watch: w.id, pr: w.pr, commentThread: threadName(w.thread) ?? "", event, ...data }).catch(() => undefined);
		for (const w of readWatches(channel.dir)) {
			const now = clock();
			if (Date.parse(w.expiresAt) <= now || states.get(w.katyThread) === "deleted") {
				const deleted = states.get(w.katyThread) === "deleted";
				report.ended.push({ id: w.id, pr: w.pr, reason: deleted ? "thread-deleted" : "expired" });
				if (!deleted) await notice(w, "ended", { reason: "expired" });
				continue;
			}
			const out = outcomes.get(w.id);
			// Not checked this round, or another poller moved it since: as it stands.
			if (!out || out.from !== cursor(w)) {
				kept.push(w);
				continue;
			}
			report.checked++;
			const checkedAt = new Date(out.at).toISOString();
			if (!out.read.ok) {
				report.failed++;
				const quiet = w.quiet + 1;
				const hint = out.read.hint.slice(0, 300);
				if (!w.lastError) await notice(w, "failing", { hint });
				kept.push({ ...w, lastCheckedAt: checkedAt, quiet, nextCheckAt: new Date(out.at + nextWait(quiet)).toISOString(), lastError: hint });
				continue;
			}
			// A whole GitHub PR's watch stored before reviews were read starts its reviews from now: every review there is seen.
			const seeding = readsReviews(w) && w.lastSeen.reviews === undefined;
			const fresh = out.read.comments.filter((c) => unseen(c, w.lastSeen) && !(seeding && c.stream === "reviews"));
			const answers = fresh.filter((c) => !wroteBy(c, w.opener));
			const replies = answers.slice(0, MAX_REPLIES);
			// The newest seen moves past every comment read (the opener's own too), except replies past the cap and what
			// follows them: they come next round.
			const capped = answers.length > MAX_REPLIES;
			let seen = seenPast(w.lastSeen, capped ? fresh.slice(0, fresh.indexOf(replies[replies.length - 1]!) + 1) : fresh);
			if (seeding) seen = seenPast({ ...seen, reviews: "" }, out.read.comments.filter((c) => c.stream === "reviews"));
			for (const c of replies) {
				const comment = `${c.stream}:${c.id ?? c.order}`;
				const done = replies.length ? await delivered() : new Set<string>();
				if (done.has(`${w.id} ${comment}`)) continue;
				await channel.prReply(w.katyThread, {
					watch: w.id, comment, pr: w.pr, commentThread: c.thread ?? "", author: c.author || "someone", excerpt: excerpt(c.body, secrets) || "(no text)",
					url: c.url, asked: w.asked ?? "", fromAsked: wroteBy(c, w.asked) ? "true" : "false",
					...(c.review ? { review: c.review } : {}), ...(c.path ? { path: excerpt(c.path, secrets) } : {}), ...(c.path && c.line ? { line: String(c.line) } : {}),
				});
				done.add(`${w.id} ${comment}`);
				report.replies++;
			}
			const { lastError: _gone, ...rest } = w;
			const quiet = replies.length ? 0 : w.quiet + 1;
			const next: PrWatch = { ...rest, lastCheckedAt: checkedAt, lastSeen: seen, replies: w.replies + replies.length, quiet, nextCheckAt: new Date(out.at + (capped ? 0 : nextWait(quiet))).toISOString() };
			if (out.read.state !== "open" && !capped) {
				report.ended.push({ id: w.id, pr: w.pr, reason: out.read.state });
				await notice(w, "ended", { reason: out.read.state });
				continue;
			}
			kept.push(next);
		}
		writeWatches(channel.dir, kept);
	});
	return report;
}

/**
 * The poller a named app's katy:rpc runs (lib/katy/rpc.ts): a round every `tickMs` (a minute) that checks only the
 * watches that are due, one round at a time. It stops with the rpc.
 */
export function startWatchPoller(hero: Hero, channel: KatyChannel, o: { run?: Runner; tickMs?: number; env?: NodeJS.ProcessEnv; onRound?: (report: CheckReport) => void } = {}): () => void {
	let running = false;
	const timer = setInterval(() => {
		if (running) return;
		running = true;
		void checkWatches(hero, channel, { ...(o.run ? { run: o.run } : {}), ...(o.env ? { env: o.env } : {}) })
			.then((report) => o.onRound?.(report), () => undefined)
			.finally(() => { running = false; });
	}, o.tickMs ?? WATCH_TICK_MS);
	timer.unref();
	return () => clearInterval(timer);
}
