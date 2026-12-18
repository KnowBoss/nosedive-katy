import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isBot } from "./assess.ts";
import { renameBusySync } from "./busy-rename.ts";
import { HIDDEN, ID, KatyError, openDecidesOf, plainLine, PR_REVIEW_OPTIONS, UNSORTED_THREAD, type KatyChannel, type KatyThread } from "./channel.ts";
import { chatText } from "./hooks.ts";
import type { Hero } from "./hero.ts";
import { cliHint, originUrl, parseOrigin, runCmd, type Runner } from "./pr.ts";
import { frontOf } from "./effort-root.ts";
import { readEfforts } from "./efforts.ts";
import { scopePrs } from "./ensure.ts";
import { out1 } from "./gitx.ts";
import { assignments } from "./roster.ts";
import { pilotByGitEmail, secretsOf } from "./state.ts";

// PR watches (katy-rpc 1.27.0, nosedive-katy#247): katy asks someone a question on a PR (a reviewer, its owner) and hears
// the answer. A watch names a PR comment thread (or a whole PR) on GitHub or Azure DevOps and the katy thread it belongs
// to; a named app's katy:rpc (the long-lived process: brij) polls each watch through gh or az, as katy's other PR reads
// do, and turns each new reply into a `pr-reply` item in that katy thread for katy's next wait. A whole GitHub PR's watch
// hears its reviews too (approved, changes requested, commented, dismissed; nosedive-katy#193). With `--mine on` (katy-rpc
// 1.28.0, nosedive-katy#193) the poller also finds the pilot's own open PRs and keeps a `mine` watch on each, which turns
// a round's new reviews from others into one `pr-review` item for katy's Decide. Pure code: no model reads or writes
// anything here. The store keeps no comment text, only where each watch stands.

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
/** How often the poller looks for the pilot's open PRs, with `--mine on`: every 5 minutes at most. */
export const DISCOVER_EVERY_MS = 5 * 60_000;
/** The most `mine` watches kept at once (apart from the MAX_WATCHES katy asked for): each is polled while its PR is open. */
export const MAX_MINE_WATCHES = 100;
/** The most points one pr-review item lists, and how long each may be. */
const MAX_POINTS = 20;
const POINT_MAX = 140;

/**
 * What a watch is for: `reply`, the answers to something katy asked on a PR (a comment thread, or a whole PR), for
 * `--days`; `mine`, the reviews on one of the pilot's own open PRs, found by `--mine on`, for as long as the PR is open.
 */
export type WatchMode = "reply" | "mine";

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
	/** What the watch is for; a watch stored before modes is a `reply` watch. */
	mode: WatchMode;
	/**
	 * The watch's home: the katy thread its items go to, Decides included; a `mine` watch has none until it first finds a
	 * review, or once its thread is deleted. Null with followers too, until the first item finds or starts the PR's thread.
	 */
	katyThread: string | null;
	/**
	 * The katy threads that follow the watch's PR from elsewhere (katy-rpc 1.28.3, nosedive-katy#276), oldest first: each
	 * gets one `pr-pointer` per round naming the PR and its home thread, never the items themselves. Dropping or deleting
	 * the home passes it to the oldest follower; closing it, to the oldest open one (else the standing PR watches thread).
	 */
	followers: string[];
	/** Who katy asked there (a login, a unique name or a display name), or null. */
	asked: string | null;
	/** Who opened the comment thread, read when the watch was made: their own follow-ups are katy's or the pilot's, never a reply. */
	opener: string | null;
	createdAt: string;
	/** When a `reply` watch ends; null for a `mine` watch, which lives while its PR is open. */
	expiresAt: string | null;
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
 * is not it (a review's). A review carries its `review` state; a diff comment its file `path` and `line`; `bot` is the
 * host's own word that the account is an app's.
 */
export type Comment = { stream: Stream; order: string; id?: string; author: string; who: string; body: string; url: string; at: string; thread: string | null; review?: ReviewState; path?: string; line?: number; bot?: boolean };

const store = (dir: string) => join(dir, "pr-watches.json");
const lockDir = (dir: string) => join(dir, "pr-watches.lock");

/**
 * The watches as stored, oldest first; none for a missing file. A store that can't be read or isn't a list of watches is
 * refused `broken`, never read as empty, so no add, drop or poll ever writes over the watches it holds; it stays as it is
 * for the pilot to mend or remove.
 */
export function readWatches(dir: string): PrWatch[] {
	return readStore(dir).watches;
}

/**
 * Whether `--mine` is on, when the poller last looked for the pilot's open PRs, and what that look passed over (a host
 * never read, a repo gh or az couldn't list, the cap reached), so a failed look never passes for "no open PRs".
 */
export type MineSetting = { on: boolean; discoveredAt: string | null; skipped?: string[] };
const MINE_OFF: MineSetting = { on: false, discoveredAt: null };

/**
 * A katy thread that follows every PR an effort lists (katy:watch-pr --follow-effort, katy-rpc 1.28.3): `prs` are the
 * PRs this follow joined the thread to (only those leave with it: a watch the thread reached already, by its own ask or
 * another follow, is never this follow's), and `closed` those it found closed or merged and passes over, so they are not
 * read again while listed. Each canonical.
 */
export type EffortFollow = { effort: string; katyThread: string; since: string; prs: string[]; closed: string[] };
const urls = (value: unknown) => (Array.isArray(value) ? value.filter((p): p is string => typeof p === "string") : []);

/**
 * Watches a store from before followers holds twice for one PR and comment thread (one per katy thread) folded into one:
 * the first (a mine watch first), its home kept, the others' homes and followers its followers, and each stream's cursor
 * the furthest any had seen, so nothing is posted twice and no PR is read twice a round.
 */
function folded(watches: readonly PrWatch[]): PrWatch[] {
	const out: PrWatch[] = [];
	for (const w of watches) {
		const i = out.findIndex((one) => sameScope(one, w.pr, w.thread));
		if (i < 0) {
			out.push(w);
			continue;
		}
		const [keep, other] = out[i]!.mode === "mine" || w.mode !== "mine" ? [out[i]!, w] : [w, out[i]!];
		const followers = [...new Set([...keep.followers, ...threadsOf(other)])].filter((t) => t !== keep.katyThread).slice(0, MAX_FOLLOWERS);
		const lastSeen = { ...keep.lastSeen };
		for (const [stream, at] of Object.entries(other.lastSeen)) {
			const mine = lastSeen[stream];
			const later = stream === "ado" || stream === "reviews" ? at > (mine ?? "") : Number(at) > Number(mine ?? -1);
			if (mine === undefined || later) lastSeen[stream] = at;
		}
		// The later end: a reply watch with none (an effort's) keeps none; a mine watch keeps the latest a thread asked for.
		const ends = [keep.expiresAt, other.expiresAt];
		const latest = ends.filter((e): e is string => e !== null).sort().at(-1) ?? null;
		const expiresAt = keep.mode === "reply" && ends.includes(null) ? null : latest;
		out[i] = { ...keep, followers, lastSeen, expiresAt, katyThread: keep.katyThread ?? (followers.shift() ?? null) };
	}
	return out;
}
/** The effort follows, and when the poller last read their efforts. */
export type Follows = { list: EffortFollow[]; checkedAt: string | null };
const NO_FOLLOWS: Follows = { list: [], checkedAt: null };

/**
 * The store whole: the watches, the `--mine` setting (off when it has none), the effort follows and the standing PR
 * watches thread (null until a watch first needs it). Refused `broken` as readWatches says.
 */
function readStore(dir: string): { watches: PrWatch[]; mine: MineSetting; follows: Follows; standing: string | null } {
	let text: string;
	try {
		text = readFileSync(store(dir), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { watches: [], mine: MINE_OFF, follows: NO_FOLLOWS, standing: null };
		throw new KatyError(`katy can't read its PR watches (${store(dir)}): ${(error as Error).message}`, 500, "broken");
	}
	let raw: { watches?: unknown; mine?: unknown; follows?: unknown; standing?: unknown } | null = null;
	try {
		raw = JSON.parse(text) as { watches?: unknown };
	} catch { /* below */ }
	if (!raw || typeof raw !== "object" || !Array.isArray(raw.watches)) throw new KatyError(`katy's PR watches (${store(dir)}) aren't a list of watches: mend or remove the file; katy changes nothing until then.`, 500, "broken");
	const watches = folded((raw.watches as PrWatch[]).filter((w) => w && typeof w.id === "string" && typeof w.pr === "string" && w.ref && (typeof w.katyThread === "string" || w.katyThread === null)).map(upgrade));
	const m = raw.mine as Partial<MineSetting> | undefined;
	const skipped = Array.isArray(m?.skipped) ? m.skipped.filter((s): s is string => typeof s === "string").slice(0, 20) : [];
	const mine = m && typeof m === "object" && m.on === true ? { on: true, discoveredAt: typeof m.discoveredAt === "string" ? m.discoveredAt : null, ...(skipped.length ? { skipped } : {}) } : MINE_OFF;
	const f = raw.follows as { list?: unknown; checkedAt?: unknown } | undefined;
	const list = f && typeof f === "object" && Array.isArray(f.list) ? (f.list as EffortFollow[]).filter((e) => e && typeof e.effort === "string" && typeof e.katyThread === "string").map((e) => ({ effort: e.effort, katyThread: e.katyThread, since: typeof e.since === "string" ? e.since : "", prs: urls(e.prs), closed: urls(e.closed) })) : [];
	const follows = { list, checkedAt: f && typeof f === "object" && typeof f.checkedAt === "string" ? f.checkedAt : null };
	const standing = typeof raw.standing === "string" && ID.test(raw.standing) ? raw.standing : null;
	return { watches, mine, follows, standing };
}

/**
 * Writes the store whole: a temp file beside it, renamed over it, so a reader never sees half of it. The `--mine` setting,
 * the effort follows and the standing thread are kept unless given.
 */
function writeWatches(dir: string, watches: PrWatch[], mine?: MineSetting, follows?: Follows, standing?: string | null) {
	if (!mine || !follows || standing === undefined) {
		const stored = readStore(dir);
		mine ??= stored.mine;
		follows ??= stored.follows;
		if (standing === undefined) standing = stored.standing;
	}
	mkdirSync(dir, { recursive: true });
	const tmp = join(dir, `.pr-watches.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
	try {
		writeFileSync(tmp, `${JSON.stringify({ watches, ...(mine.on ? { mine } : {}), ...(follows.list.length ? { follows } : {}), ...(standing ? { standing } : {}) }, null, "\t")}\n`, { mode: 0o600 });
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

type Ghc = { id: number; user: string | null; body: string | null; url: string | null; at: string | null; reply: number | null; path?: string | null; line?: number | null; bot?: boolean | null };
// A diff comment's line is where it stands now, else (the diff moved on) where it was written; a conversation comment has neither.
const GH_COMMENT = "{id: .id, user: .user.login, bot: (.user.type == \"Bot\"), body: .body, url: .html_url, at: .created_at, reply: .in_reply_to_id, path: .path, line: (.line // .original_line)}";
type Ghr = { id: number; user: string | null; state: string | null; body: string | null; url: string | null; at: string | null; bot?: boolean | null };
const GH_REVIEW = "{id: .id, user: .user.login, bot: (.user.type == \"Bot\"), state: .state, body: .body, url: .html_url, at: .submitted_at}";

/** What one check reads: the PR's state (and its title and head commit, when the host says), and its comments in the watch's scope, oldest first. */
export type Read = { ok: true; state: "open" | "closed" | "merged"; title?: string; head?: string; comments: Comment[] } | { ok: false; hint: string };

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
	const pr = await call(run, "gh", ["api", ...host, `${base}/pulls/${ref.number}`, "--jq", "{state: .state, merged: .merged, title: .title, head: .head.sha}"]);
	if (pr.code !== 0) return { ok: false, hint: /not found|404/i.test(pr.stderr) ? `no PR ${ref.number} in ${ref.owner}/${ref.repo}` : cliHint("gh", pr) };
	const facts = json<{ state?: string; merged?: boolean; title?: unknown; head?: unknown }>(pr.stdout.trim());
	if (!facts) return { ok: false, hint: "gh printed something that isn't JSON" };
	const state = facts.merged ? "merged" : facts.state === "closed" ? "closed" : "open";
	const about = { ...(typeof facts.title === "string" ? { title: facts.title } : {}), ...(typeof facts.head === "string" && /^[0-9a-f]{7,64}$/i.test(facts.head) ? { head: facts.head } : {}) };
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
			comments.push({ stream: scope === "issues" ? "issues" : "pulls", order: String(c.id), author, who: author, body: c.body ?? "", url: c.url ?? "", at: c.at ?? "", thread: thread ? threadName(thread) : own, ...where, ...(c.bot === true ? { bot: true } : {}) });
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
			comments.push({ stream: "reviews", order: `${at} ${String(r.id).padStart(20, "0")}`, id: String(r.id), author, who: author, body: r.body ?? "", url: r.url ?? "", at: r.at, thread: null, review, ...(r.bot === true ? { bot: true } : {}) });
		}
	}
	// Oldest first by when each was written; ids order only within one stream (conversation and review comments are numbered apart).
	comments.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.stream === b.stream ? (a.stream === "reviews" ? (a.order < b.order ? -1 : a.order > b.order ? 1 : 0) : Number(a.order) - Number(b.order)) : 0));
	// A whole PR has no opener to leave out, but katy's own comments and reviews are posted as gh's account there (the
	// pilot's): they are never a reply. A thread's watch leaves out its opener instead, and needs its anchor, so keeps all.
	if (!thread) {
		const me = await viewer(ref.hostname, run);
		if ("hint" in me) return { ok: false, hint: me.hint };
		return { ok: true, state, ...about, comments: comments.filter((c) => !wroteBy(c, me.login)) };
	}
	return { ok: true, state, ...about, comments };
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
	const show = await call(run, "az", ["repos", "pr", "show", "--organization", org, "--id", String(ref.number), "--query", "{status: status, title: title, head: lastMergeSourceCommit.commitId}", "-o", "json"]);
	if (show.code !== 0) return { ok: false, hint: /does not exist|not found|TF401180/i.test(show.stderr) ? `no PR ${ref.number} in ${ref.project}/${ref.repo}` : cliHint("az", show) };
	// The PR's status, title and head; a bare status as an older query answered it is read too.
	const shown = json<string | { status?: unknown; title?: unknown; head?: unknown }>(show.stdout.trim());
	const facts = typeof shown === "string" ? { status: shown } : shown && typeof shown === "object" ? shown : undefined;
	const status = facts?.status;
	if (typeof status !== "string") return { ok: false, hint: "az printed something that isn't JSON" };
	const state = status === "completed" ? "merged" : status === "abandoned" ? "closed" : "open";
	const about = { ...(typeof facts?.title === "string" ? { title: facts.title } : {}), ...(typeof facts?.head === "string" && /^[0-9a-f]{7,64}$/i.test(facts.head) ? { head: facts.head } : {}) };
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
	// A whole PR has no opener: az's own account (the pilot's, which posts katy's comments) is left out, as on GitHub.
	if (!thread) {
		const me = await adoViewer(run);
		if ("hint" in me) return { ok: false, hint: me.hint };
		return { ok: true, state, ...about, comments: comments.filter((c) => !wroteBy(c, me.login)) };
	}
	return { ok: true, state, ...about, comments };
}

/** az's own account (its unique name), per runner, read once it is known, as gh's is. */
const adoViewers = new WeakMap<Runner, string>();
async function adoViewer(run: Runner): Promise<{ login: string } | { hint: string }> {
	const known = adoViewers.get(run);
	if (known) return { login: known };
	const r = await call(run, "az", ["account", "show", "--query", "user.name", "-o", "tsv"]);
	const login = r.stdout.trim();
	if (r.code !== 0 || !login) return { hint: r.code !== 0 ? cliHint("az", r) : "az named no account" };
	adoViewers.set(run, login);
	return { login };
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

/**
 * A store's watch in the current shape: an older one's single `lastSeen` (a string or null, one stream) as a record, and
 * a watch stored before modes a `reply` watch.
 */
function upgrade(stored: PrWatch): PrWatch {
	// A watch stored before followers has none; a follower is a katy thread's id, never its home's again.
	const followers = Array.isArray(stored.followers) ? [...new Set(stored.followers.filter((t) => typeof t === "string" && ID.test(t) && t !== stored.katyThread))] : [];
	const w: PrWatch = stored.mode === "mine" ? { ...stored, thread: null, followers } : { ...stored, mode: "reply", followers };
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
		id: w.id, mode: w.mode, pr: w.pr, host: w.ref.host, number: w.ref.number, thread: threadName(w.thread), threadUrl: threadUrl(w), katyThread: w.katyThread,
		katyThreadTitle: (w.katyThread && titles.get(w.katyThread)) ?? null, followers: w.followers.map((id) => ({ id, title: titles.get(id) ?? null })),
		asked: w.asked, createdAt: w.createdAt, expiresAt: w.expiresAt, lastCheckedAt: w.lastCheckedAt,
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
 * A new watch on `parsed`, read just now: every comment there (and a whole GitHub PR's every review) is seen, so only
 * later ones count. A `reply` watch ends after `days`; a `mine` watch has no end but its PR's.
 */
function seeded(parsed: { pr: string; ref: PrRef; thread: CommentThread | null }, comments: readonly Comment[], o: { mode: WatchMode; katyThread: string | null; followers?: string[]; asked: string | null; opener: string | null; now: number; days: number | null }): PrWatch {
	return {
		id: randomUUID(), pr: parsed.pr, ref: parsed.ref, thread: parsed.thread, mode: o.mode, katyThread: o.katyThread, followers: o.followers ?? [], asked: o.asked, opener: o.opener,
		createdAt: new Date(o.now).toISOString(), expiresAt: o.mode === "mine" || o.days === null ? null : new Date(o.now + o.days * 86_400_000).toISOString(), lastCheckedAt: new Date(o.now).toISOString(),
		nextCheckAt: new Date(o.now + nextWait(0)).toISOString(), quiet: 0, lastSeen: seenPast(readsReviews(parsed) ? { reviews: "" } : {}, comments), replies: 0,
	};
}

/**
 * Adds a watch (katy:watch-pr <url> [--katy-thread <id>]): the PR and comment thread `url` and `thread` name, replies
 * to go to `katyThread`, which must be a thread katy has (not deleted); with none, the first reply finds one as a mine
 * watch's review does (placeFor), else starts `PR watch: <ref>: <title>`. It reads the PR once now, through gh or az: what
 * is there already is seen (only later replies count), the thread's opener is recorded (their own follow-ups are no
 * reply), and a PR that can't be read, or is closed, is refused. The same PR, thread and katy thread again answers the
 * watch that exists (`existing`), so an app's resend adds nothing; with no katy thread named, any watch on that PR and
 * comment thread is the same.
 */
export async function addWatch(channel: KatyChannel, o: { url: string; thread?: string; katyThread?: string; asked?: string; days?: number; run?: Runner; now?: () => number; env?: NodeJS.ProcessEnv }) {
	const parsed = parseWatchUrl(o.url, o.thread ?? "", o.env ?? process.env);
	const katyThread = o.katyThread?.trim() || null;
	if (katyThread !== null && !ID.test(katyThread)) throw new KatyError("--katy-thread names a katy thread by its id.", 400, "invalid");
	const days = o.days ?? WATCH_DAYS;
	if (!Number.isFinite(days) || days <= 0 || days > WATCH_MAX_DAYS) throw new KatyError(`--days takes more than 0 and at most ${WATCH_MAX_DAYS} days.`, 400, "invalid");
	const asked = (o.asked ?? "").trim().replace(/^@/, "").slice(0, 120) || null;
	const titles = await openThreads(channel);
	if (katyThread !== null && (!titles.has(katyThread) || katyThread === UNSORTED_THREAD)) throw new KatyError(`katy has no thread ${katyThread} to send the replies to: name one of its threads (katy:thread lists them), or none for a thread of the PR's own.`, 404, "no-thread");
	const now = o.now?.() ?? Date.now();
	const scope = (w: PrWatch) => sameScope(w, parsed.pr, parsed.thread);
	const had = watchFor(readWatches(channel.dir).filter(scope), katyThread);
	// Watched already: one watch per PR and comment thread. A katy thread it doesn't reach yet joins it, as its home when
	// it has none, else as a follower; with none named, or one it reaches, the watch there is the answer.
	if (had && (katyThread === null || threadsOf(had).includes(katyThread))) return { watch: watchView(had, titles), existing: true };
	if (had && katyThread !== null) {
		return withWatchLock(channel.dir, () => {
			const all = readWatches(channel.dir);
			const w = watchFor(all.filter(scope), katyThread);
			if (!w) throw new KatyError(`katy's watch on ${parsed.pr} was dropped meanwhile: add it again.`, 409, "busy");
			if (threadsOf(w).includes(katyThread)) return { watch: watchView(w, titles), existing: true };
			const next = { ...joinThread(w, katyThread, true), expiresAt: askedUntil(w, now, days) };
			writeWatches(channel.dir, all.map((one) => (one === w ? next : one)));
			return { watch: watchView(next, titles), existing: true, joined: next.katyThread === katyThread ? "home" : "follower" };
		});
	}
	const run = watchRunner(o.run, o.env);
	const read = await readPr({ ...parsed }, run);
	if (!read.ok) throw new KatyError(`katy couldn't read ${parsed.pr}, so it watches nothing: ${read.hint}.`, 502, "unreachable");
	if (read.state !== "open") throw new KatyError(`${parsed.pr} is ${read.state}: there is nothing to watch.`, 409, "closed");
	// A named thread must be there: its first comment is the one named (a review thread's root, the conversation's anchor),
	// whose author is the opener; never a later commenter's, whose answers would then pass for the opener's own.
	const anchor = read.comments.find((c) => c.order === parsed.thread?.id && (parsed.thread.kind === "ado" || c.stream === (parsed.thread.kind === "review" ? "pulls" : "issues")));
	if (parsed.thread && parsed.thread.kind !== "ado" && !anchor) throw new KatyError(`${parsed.pr} has no comment ${threadName(parsed.thread)}.`, 404, "no-comment-thread");
	if (parsed.thread?.kind === "ado" && !read.comments.length) throw new KatyError(`${parsed.pr} has no comment thread ${threadName(parsed.thread)}.`, 404, "no-comment-thread");
	const watch = seeded(parsed, read.comments, { mode: "reply", katyThread, asked, opener: !parsed.thread ? null : (anchor ?? read.comments[0])?.who || null, now, days });
	return withWatchLock(channel.dir, () => {
		const all = readWatches(channel.dir);
		const raced = watchFor(all.filter(scope), katyThread);
		if (raced && (katyThread === null || threadsOf(raced).includes(katyThread))) return { watch: watchView(raced, titles), existing: true };
		if (raced && katyThread !== null) {
			const next = { ...joinThread(raced, katyThread, true), expiresAt: askedUntil(raced, now, days) };
			writeWatches(channel.dir, all.map((one) => (one === raced ? next : one)));
			return { watch: watchView(next, titles), existing: true, joined: next.katyThread === katyThread ? "home" : "follower" };
		}
		// A mine watch lives while its PR is open and an effort's while the effort lists it: neither is counted, only the
		// watches katy asked for are capped.
		if (all.filter(askedFor).length >= MAX_WATCHES) throw new KatyError(`katy keeps at most ${MAX_WATCHES} PR watches: drop one first (katy:watch-pr --drop <watch>).`, 409, "too-many");
		writeWatches(channel.dir, [...all, watch]);
		return { watch: watchView(watch, titles), existing: false };
	});
}

/** The most katy threads that may follow one watch besides its home. */
export const MAX_FOLLOWERS = 20;

/** Whether `w` follows the PR and comment thread named: a whole PR's watch, mine or reply, is the same as any other whole PR's. */
const sameScope = (w: PrWatch, pr: string, thread: CommentThread | null) => w.pr === pr && threadName(w.thread) === threadName(thread);

/** Of `watches` on one PR and comment thread (readStore folds a store's duplicates, so at most one), the one `katyThread` joins: one it is in, else a mine watch, else the oldest. */
const watchFor = (watches: readonly PrWatch[], katyThread: string | null) => (katyThread && watches.find((w) => threadsOf(w).includes(katyThread))) || watches.find((w) => w.mode === "mine") || watches[0];

/** Every katy thread a watch reaches: its home, then its followers. */
export const threadsOf = (w: Pick<PrWatch, "katyThread" | "followers">): string[] => [...(w.katyThread ? [w.katyThread] : []), ...w.followers];

/** A watch katy asked for (a reply watch with an end), as the cap counts them: never a mine watch or one only an effort keeps. */
const askedFor = (w: PrWatch) => w.mode === "reply" && w.expiresAt !== null;

/**
 * `w` with `thread` in it: its home when it has none and `asHome`, else a follower (at most MAX_FOLLOWERS: `too-many`).
 * Unchanged when it is there already.
 */
function joinThread(w: PrWatch, thread: string, asHome: boolean): PrWatch {
	if (threadsOf(w).includes(thread)) return w;
	if (asHome && w.katyThread === null) return { ...w, katyThread: thread };
	if (w.followers.length >= MAX_FOLLOWERS) throw new KatyError(`At most ${MAX_FOLLOWERS} katy threads follow one PR watch: drop one first (katy:watch-pr --drop <watch> --katy-thread <id>).`, 409, "too-many");
	return { ...w, followers: [...w.followers, thread] };
}

/** `w` without `thread`: a follower just leaves; the home passes to the oldest follower, or to none. */
function leaveThread(w: PrWatch, thread: string): PrWatch {
	if (w.katyThread !== thread) return { ...w, followers: w.followers.filter((t) => t !== thread) };
	const [next = null, ...rest] = w.followers;
	return { ...w, katyThread: next, followers: rest };
}

/** The title of the standing thread katy keeps open for PR watches whose home closed with no open follower (nosedive-katy#300). */
export const STANDING_TITLE = "PR watches";
const STOP = "To stop one, drop it: katy:watch-pr --drop <watch>, or Drop on /katy.";
const STANDING_INTRO = `I keep this thread open for PR watches whose home thread closed with no other open thread following them: their replies and reviews come here from now on. ${STOP}`;

/** A watch katy moved off a home that closed: to its oldest open follower (`follower`), or to the standing PR watches thread (`standing`). */
export type Moved = { watch: string; pr: string; ref: string; from: string; to: string; via: "follower" | "standing" };
type States = ReadonlyMap<string, KatyThread["state"]>;

/** Where `w` goes when its home closes: its oldest open follower, else null (the standing PR watches thread). */
const followerHome = (w: PrWatch, states: States): string | null => w.followers.find((t) => states.get(t) === "open") ?? null;

/**
 * The standing thread a watch would move to: the stored one, open or closed (a closed one is reopened, so its history
 * stays in one thread), else none (deleted, or never made: a new one is made).
 */
const keptStanding = (standing: string | null, states: States): string | null => {
	const state = standing ? states.get(standing) : undefined;
	return state === "open" || state === "resolved" ? standing : null;
};

/**
 * Moves every PR watch whose home thread closed (nosedive-katy#300): its oldest open follower becomes its home; with none,
 * it moves to the standing `PR watches` thread katy keeps open for this: made when first needed, reopened by katy when
 * it was closed (the pilot's close of it included: its notes say how to stop a watch), and made anew only once it is
 * deleted. The closed home stays as a follower while there is room, so a reopened thread still hears of it. Each thread
 * a watch moved to gets a note from katy naming the watches and the thread each came from, by id (a title may be a PR's
 * words). `only`: just the watches homed on that thread (katy:close's own close); `threads`, the threads as the caller
 * just read them, for the quick look at whether any watch needs moving; the states the move goes by are read again
 * under the watch lock, so a follower that closed meanwhile is never made a home. A watch is never left homed on a
 * closed thread: katy:close moves them at once, and each poller round moves any a close from elsewhere, or one racing
 * the move, left. Throws when the store can't be read or locked: the caller reports it.
 */
export async function moveClosedHomes(channel: KatyChannel, o: { only?: string; threads?: readonly KatyThread[] } = {}): Promise<Moved[]> {
	const closedIn = (states: States) => (w: PrWatch) => w.katyThread !== null && states.get(w.katyThread) === "resolved" && (o.only === undefined || w.katyThread === o.only);
	const first = o.threads ?? (await channel.threads());
	if (!readWatches(channel.dir).some(closedIn(new Map(first.map((t) => [t.id, t.state]))))) return [];
	return withWatchLock(channel.dir, async () => {
		const states: States = new Map((await channel.threads()).map((t) => [t.id, t.state]));
		const closed = closedIn(states);
		const { watches, standing: stored } = readStore(channel.dir);
		let standing = keptStanding(stored, states);
		let reopen = standing !== null && states.get(standing) === "resolved";
		const moved: Moved[] = [];
		const next: PrWatch[] = [];
		for (const w of watches) {
			if (!closed(w)) {
				next.push(w);
				continue;
			}
			const from = w.katyThread!;
			const follower = followerHome(w, states);
			// The standing thread is made (or reopened) before the store is written: a round that dies between leaves an empty
			// or reopened thread, never a watch on a closed home.
			if (!follower && !standing) standing = (await channel.note(STANDING_INTRO, undefined, { title: STANDING_TITLE })).thread;
			if (!follower && reopen) {
				await channel.reopenByKaty(standing!);
				reopen = false;
			}
			const to = follower ?? standing!;
			const rest = w.followers.filter((t) => t !== to && t !== from);
			// A watch homed on the standing thread itself stays there, reopened.
			next.push(to === from ? w : { ...w, katyThread: to, followers: rest.length < MAX_FOLLOWERS ? [...rest, from] : rest });
			moved.push({ watch: w.id, pr: w.pr, ref: prRefName(w.ref), from, to, via: follower ? "follower" : "standing" });
		}
		writeWatches(channel.dir, next, undefined, undefined, standing ?? stored);
		// Then one note per thread moved to (FYI: a lost note loses no watch).
		for (const to of new Set(moved.map((m) => m.to))) {
			const here = moved.filter((m) => m.to === to);
			const lines = here.map((m) => `- ${m.ref} (${m.pr}), watch ${m.watch.slice(0, 8)}${m.from === to ? "" : `, from thread ${m.from}`}`);
			const kept = here.every((m) => m.from === to);
			const head = kept
				? `This thread was closed, so I reopened it: it is where ${here.length === 1 ? "this PR watch reports" : `these ${here.length} PR watches report`} while no other open thread follows ${here.length === 1 ? "it" : "them"}.`
				: `The home thread of ${here.length === 1 ? "this PR watch" : `these ${here.length} PR watches`} closed, so ${here.length === 1 ? "its" : "their"} replies and reviews come here now:`;
			await channel.note([head, ...lines, ...(to === standing ? [STOP] : [])].join("\n"), to).catch(() => undefined);
		}
		return moved;
	});
}

/**
 * Where `w` would go if its home closed now: its oldest open follower, else the standing PR watches thread (`to` null
 * when it would be made). Read only: katy:watch-pr --list shows it per watch, for katy's Sweep proposal.
 */
function onCloseOf(w: PrWatch, states: States, titles: ReadonlyMap<string, string | undefined>, standing: string | null) {
	const follower = followerHome(w, states);
	if (follower) return { to: follower, title: titles.get(follower) ?? null, via: "follower" as const };
	return { to: keptStanding(standing, states), title: STANDING_TITLE, via: "standing" as const };
}

/**
 * When a watch a katy thread asks for (`--days`) ends: its end moves out to it, never in. A reply watch only an effort kept
 * (no end) gets one, so it never outlives the ask once the effort lets it go; a later look joins the effort's thread to a
 * new watch if it still lists the PR. A mine watch never ends by it, but keeps it: `--mine off` turns it back into that
 * reply watch.
 */
function askedUntil(w: PrWatch, now: number, days: number): string {
	const until = new Date(now + days * 86_400_000).toISOString();
	return w.expiresAt !== null && w.expiresAt > until ? w.expiresAt : until;
}

/**
 * Drops a watch by its id (or the first 8 characters of it); `missing` when there is none. With `katyThread`, drops only
 * that thread from it (katy-rpc 1.28.3): a follower leaves; the home passes to the oldest follower. A reply watch left
 * with no thread at all goes; a mine watch stays, to find the PR's thread with its next review. `missing` too when the
 * watch doesn't reach that thread.
 */
export async function dropWatch(channel: KatyChannel, id: string, katyThread?: string) {
	const want = id.trim().toLowerCase();
	if (!/^[0-9a-f-]{8,36}$/.test(want)) throw new KatyError("--drop names a watch by its id (katy:watch-pr --list shows them).", 400, "invalid");
	const thread = katyThread?.trim() || null;
	if (thread !== null && !ID.test(thread)) throw new KatyError("--katy-thread names a katy thread by its id.", 400, "invalid");
	return withWatchLock(channel.dir, () => {
		const all = readWatches(channel.dir);
		const hits = all.filter((w) => w.id === want || (want.length < 36 && w.id.startsWith(want)));
		if (hits.length !== 1) throw new KatyError(hits.length ? `More than one watch starts ${want}: give its whole id.` : `katy has no PR watch ${want}.`, hits.length ? 400 : 404, hits.length ? "invalid" : "missing");
		const hit = hits[0]!;
		if (thread === null) {
			writeWatches(channel.dir, all.filter((w) => w !== hit));
			return { dropped: watchView(hit) };
		}
		if (!threadsOf(hit).includes(thread)) throw new KatyError(`katy's PR watch ${hit.id} doesn't reach katy thread ${thread}.`, 404, "missing");
		const left = leaveThread(hit, thread);
		// No thread left asks for it: a reply watch goes; a mine watch stays, as no one's, and --mine off drops it.
		const gone = left.mode === "reply" && !threadsOf(left).length;
		const kept = left.mode === "mine" && !threadsOf(left).length ? { ...left, expiresAt: null } : left;
		writeWatches(channel.dir, gone ? all.filter((w) => w !== hit) : all.map((w) => (w === hit ? kept : w)));
		return { dropped: watchView(hit), katyThread: thread, watch: gone ? null : watchView(kept) };
	});
}

/**
 * The watches, oldest first, each with its katy thread's title and, for one with a home, where it moves if that home
 * closes (`onClose`: `to` its oldest open follower, else the standing PR watches thread, null while there is none yet),
 * whether `--mine` is on, and the standing thread (open, or closed and reopened at the next move; null while there is none, or it was deleted).
 */
export async function listWatches(channel: KatyChannel) {
	const threads = await channel.threads();
	const titles = new Map(threads.filter((t) => t.state !== "deleted").map((t) => [t.id, t.title]));
	const states: States = new Map(threads.map((t) => [t.id, t.state]));
	const { watches, mine, follows, standing } = readStore(channel.dir);
	return {
		watches: watches.map((w) => ({ ...watchView(w, titles), ...(w.katyThread ? { onClose: onCloseOf(w, states, titles, standing) } : {}) })), mine: mine.on, mineSkipped: mine.skipped ?? [],
		standing: keptStanding(standing, states),
		efforts: follows.list.map((f) => ({ effort: f.effort, katyThread: f.katyThread, katyThreadTitle: titles.get(f.katyThread) ?? null, since: f.since, prs: f.prs, closed: f.closed })),
		interval: WATCH_INTERVAL_MS / 60_000, maxInterval: WATCH_MAX_INTERVAL_MS / 60_000,
	};
}

/**
 * `katy:watch-pr --mine on|off`: on, the poller looks for the pilot's open PRs at its next round (then every 5 minutes)
 * and keeps a `mine` watch on each; off, it stops looking and drops every `mine` watch no katy thread asked for. One a
 * thread asked for (`watch-pr <url> --katy-thread`, while it lasts) or follows is kept as the reply watch it would be
 * (`kept`). Stored with the watches.
 */
export async function setMine(channel: KatyChannel, value: string) {
	const want = value.trim().toLowerCase();
	if (want !== "on" && want !== "off") throw new KatyError(`--mine takes on or off, not ${JSON.stringify(value.slice(0, 40))}.`, 400, "invalid");
	return withWatchLock(channel.dir, () => {
		const { watches } = readStore(channel.dir);
		const kept = want === "on" ? watches : watches.flatMap((w) => (w.mode !== "mine" ? [w] : w.followers.length || w.expiresAt !== null ? [{ ...w, mode: "reply" as const }] : []));
		writeWatches(channel.dir, kept, want === "on" ? { on: true, discoveredAt: null } : MINE_OFF);
		return { mine: want === "on", dropped: watches.length - kept.length, kept: want === "on" ? 0 : watches.filter((w) => w.mode === "mine").length - (watches.length - kept.length) };
	});
}

/** The most efforts katy's threads may follow at once, and the most PRs one effort's follow takes up. */
export const MAX_EFFORT_FOLLOWS = 10;
export const MAX_EFFORT_PRS = 50;
/** An effort's name as an effort root gives it: letters, digits, dots, underscores and dashes. */
const EFFORT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** The open PRs an effort lists, by canonical URL; null when its root can't be read (nothing is changed then). */
export type EffortPrs = (effort: string) => Promise<string[] | null>;

/**
 * `katy:watch-pr --follow-effort <effort> --katy-thread <id>` (katy-rpc 1.28.3): the katy thread follows every PR the
 * effort lists (effortPrUrls), from the poller's next round on; PRs the effort lists later join, those it drops leave,
 * and a PR that closes or merges leaves with its watch. The thread is a follower, never a home: it gets pointers. The
 * effort must be one katy:efforts knows (`missing`); the same effort and thread again answers `existing: true`.
 */
export async function followEffort(channel: KatyChannel, o: { effort: string; katyThread: string; effortPrs: EffortPrs; now?: () => number }) {
	const effort = o.effort.trim();
	if (!EFFORT_NAME.test(effort)) throw new KatyError(`--follow-effort names an effort as katy:efforts lists it, not ${JSON.stringify(o.effort.slice(0, 80))}.`, 400, "invalid");
	const katyThread = o.katyThread.trim();
	if (!ID.test(katyThread)) throw new KatyError("--katy-thread names a katy thread by its id.", 400, "invalid");
	const titles = await openThreads(channel);
	if (!titles.has(katyThread) || katyThread === UNSORTED_THREAD) throw new KatyError(`katy has no thread ${katyThread} to follow ${effort}'s PRs in: name one of its threads (katy:thread lists them).`, 404, "no-thread");
	if ((await o.effortPrs(effort)) === null) throw new KatyError(`katy finds no effort ${effort} (katy:efforts lists them), or can't read its root.`, 404, "missing");
	return withWatchLock(channel.dir, () => {
		const { watches, mine, follows } = readStore(channel.dir);
		const had = follows.list.find((f) => f.effort === effort && f.katyThread === katyThread);
		if (had) return { effort, katyThread, existing: true };
		if (follows.list.length >= MAX_EFFORT_FOLLOWS) throw new KatyError(`katy's threads follow at most ${MAX_EFFORT_FOLLOWS} efforts: unfollow one first (katy:watch-pr --unfollow-effort <effort> --katy-thread <id>).`, 409, "too-many");
		// Read at the poller's next round: the claim is cleared so it doesn't wait out the last one's 5 minutes.
		writeWatches(channel.dir, watches, mine, { list: [...follows.list, { effort, katyThread, since: new Date(o.now?.() ?? Date.now()).toISOString(), prs: [], closed: [] }], checkedAt: null });
		return { effort, katyThread, existing: false };
	});
}

/**
 * `katy:watch-pr --unfollow-effort <effort> --katy-thread <id>`: the thread stops following the effort and leaves every
 * watch the follow joined it to (as a follower leaves; were it the home, the home passes on); a watch the effort alone
 * kept goes. `missing` when that thread doesn't follow that effort.
 */
export async function unfollowEffort(channel: KatyChannel, o: { effort: string; katyThread: string }) {
	const effort = o.effort.trim();
	const katyThread = o.katyThread.trim();
	if (!ID.test(katyThread)) throw new KatyError("--katy-thread names a katy thread by its id.", 400, "invalid");
	return withWatchLock(channel.dir, () => {
		const { watches, mine, follows } = readStore(channel.dir);
		const f = follows.list.find((one) => one.effort === effort && one.katyThread === katyThread);
		if (!f) throw new KatyError(`katy thread ${katyThread} doesn't follow ${JSON.stringify(effort.slice(0, 100))}.`, 404, "missing");
		const prs = new Set(f.prs);
		const left = watches.filter((w) => !w.thread && prs.has(w.pr) && threadsOf(w).includes(katyThread)).length;
		const rest = follows.list.filter((one) => one !== f);
		writeWatches(channel.dir, leavePrs(watches, katyThread, prs, new Set(rest.map((one) => one.katyThread))), mine, { ...follows, list: rest });
		return { effort, katyThread, left };
	});
}

/** `watches` with `thread` gone from every whole-PR watch on `prs`; a reply watch then reaching no thread goes. */
function leavePrs(watches: readonly PrWatch[], thread: string, prs: ReadonlySet<string>, efforts: ReadonlySet<string>): PrWatch[] {
	return watches.flatMap((w) => {
		if (w.thread || !prs.has(w.pr) || !threadsOf(w).includes(thread)) return [w];
		const left = leaveThread(w, thread);
		// A reply watch with no end is kept only by efforts: with no other effort's thread (`efforts`) on it any more, it
		// goes, with the home it found for itself (no thread asked for it: one that did gave it an end).
		const effortsOnly = left.mode === "reply" && left.expiresAt === null;
		return left.mode === "reply" && (!threadsOf(left).length || (effortsOnly && !threadsOf(left).some((t) => efforts.has(t)))) ? [] : [left];
	});
}

export type Ended = { id: string; pr: string; reason: "expired" | "closed" | "merged" | "thread-deleted" };
/**
 * One round: watches checked, `pr-reply` items posted, `pr-review` items posted, mine watches added (or taken over),
 * watches ended, checks failed; `pointers`, the `pr-pointer` items posted to followers, and `followed` and `unfollowed`,
 * the PRs effort follows took up and let go.
 */
export type CheckReport = { checked: number; replies: number; reviews: number; discovered: number; ended: Ended[]; failed: number; pointers: number; followed: number; unfollowed: number };

/** A repo the hero wears, as gh or az reaches it. */
export type WornRepo = { host: "github"; hostname: string; owner: string; repo: string } | { host: "ado"; org: string; project: string; repo: string };

// A GitHub Enterprise remote: `git@<host>:<owner>/<repo>`, or `https://` or `ssh://` `<host>[:port]/<owner>/<repo>`.
const ENTERPRISE = /^(?:[^@/\s]+@([^:/\s]+):|(?:ssh|https):\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/;

/**
 * The repos the hero wears: each `.nosedive/repos/<id>.md`'s `meta.remotes.origin` (else its `meta.url`) and the hero's
 * own origin, on github.com, a GitHub Enterprise host the pilot trusts (`KATY_GH_HOSTS`) or Azure DevOps, each once.
 * `skipped` names each other host, never read: gh sends an Enterprise token to whatever host it is given.
 */
export async function wornRepos(hero: Pick<Hero, "dir">, env: NodeJS.ProcessEnv = process.env): Promise<{ repos: WornRepo[]; skipped: string[] }> {
	const urls: string[] = [];
	const dir = join(hero.dir, ".nosedive", "repos");
	let files: string[] = [];
	try {
		files = readdirSync(dir).filter((f) => f.endsWith(".md"));
	} catch { /* no repo docs */ }
	for (const f of files) {
		let text = "";
		try {
			text = readFileSync(join(dir, f), "utf8");
		} catch {
			continue;
		}
		const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
		const url = /^ {4}origin:[ \t]*["']?([^\s"']+)/m.exec(fm)?.[1] ?? /^ {2}url:[ \t]*["']?([^\s"']+)/m.exec(fm)?.[1];
		if (url) urls.push(url);
	}
	const own = await originUrl(hero.dir);
	if (own) urls.push(own);
	const trusted = trustedHosts(env);
	const repos = new Map<string, WornRepo>();
	const skipped = new Set<string>();
	for (const url of urls) {
		const o = parseOrigin(url);
		if (o?.host === "ado") {
			repos.set(`ado:${o.org}/${o.project}/${o.repo}`.toLowerCase(), o);
			continue;
		}
		const m = o ? null : ENTERPRISE.exec(url.trim());
		const hostname = o ? "github.com" : (m?.[1] ?? m?.[2] ?? "").toLowerCase();
		const owner = o?.host === "github" ? o.owner : m?.[3];
		const repo = o?.host === "github" ? o.repo : m?.[4];
		if (!hostname || !owner || !repo) continue;
		if (hostname !== "github.com" && !trusted.includes(hostname)) {
			skipped.add(hostname);
			continue;
		}
		repos.set(`gh:${hostname}/${owner}/${repo}`.toLowerCase(), { host: "github", hostname, owner, repo });
	}
	return { repos: [...repos.values()], skipped: [...skipped] };
}

/**
 * The open PRs to keep a `mine` watch on: those the pilot's account opened in each repo the hero wears (`gh pr list
 * --author @me --state open`; on Azure DevOps `az repos pr list --creator <az's account> --status active`) and those
 * katy's subagents registered (`katy:agent --pr`), each through parsePrUrl, so an untrusted host or a malformed URL is
 * never read. A repo the host can't list is passed over this time, and named in `skipped` with gh's or az's hint.
 */
async function minePrs(hero: Hero, run: Runner, env: NodeJS.ProcessEnv): Promise<{ found: Map<string, { pr: string; ref: PrRef }>; skipped: string[] }> {
	const found = new Map<string, { pr: string; ref: PrRef }>();
	const take = (url: unknown) => {
		if (typeof url !== "string") return;
		try {
			const { pr, ref } = parsePrUrl(url, env);
			found.set(pr, { pr, ref });
		} catch { /* not a PR katy reads */ }
	};
	const worn = await wornRepos(hero, env);
	const skipped = worn.skipped.map((host) => `${host}: not a host KATY_GH_HOSTS names, never read`);
	for (const repo of worn.repos) {
		if (repo.host === "github") {
			const slug = `${repo.hostname === "github.com" ? "" : `${repo.hostname}/`}${repo.owner}/${repo.repo}`;
			const r = await call(run, "gh", ["pr", "list", "--repo", slug, "--author", "@me", "--state", "open", "--json", "url", "--limit", "100"]);
			const list = r.code === 0 ? json<unknown>(r.stdout.trim() || "[]") : undefined;
			if (Array.isArray(list)) for (const p of list) take((p as { url?: unknown })?.url);
			else skipped.push(`${slug}: ${r.code === 0 ? "gh printed something that isn't JSON" : cliHint("gh", r)}`);
			continue;
		}
		const name = `${repo.org}/${repo.project}/${repo.repo}`;
		const me = await adoViewer(run);
		if ("hint" in me) {
			skipped.push(`${name}: ${me.hint}`);
			continue;
		}
		const org = `https://dev.azure.com/${encodeURIComponent(repo.org)}`;
		const r = await call(run, "az", ["repos", "pr", "list", "--organization", org, "--project", repo.project, "--repository", repo.repo, "--creator", me.login, "--status", "active", "--top", "100", "--query", "[].pullRequestId", "-o", "json"]);
		const ids = r.code === 0 ? json<unknown>(r.stdout.trim() || "[]") : undefined;
		if (!Array.isArray(ids)) {
			skipped.push(`${name}: ${r.code === 0 ? "az printed something that isn't JSON" : cliHint("az", r)}`);
			continue;
		}
		for (const id of ids) if (Number.isSafeInteger(id) && (id as number) > 0) take(`${org}/${encodeURIComponent(repo.project)}/_git/${encodeURIComponent(repo.repo)}/pullrequest/${id}`);
	}
	for (const a of assignments(hero)) take(a.pr);
	return { found, skipped: skipped.map((s) => s.replace(/\s+/g, " ").slice(0, 200)) };
}

/**
 * Looks for the pilot's open PRs (minePrs) and adds a `mine` watch on each that has none, seeded as addWatch seeds one:
 * the PR is read once now, and what is there already counts as seen. A PR that can't be read, or isn't open, is passed
 * over; past MAX_MINE_WATCHES none is added. What the look passed over is kept as the setting's `skipped`, for --list.
 * Answers how many it added.
 */
async function discover(hero: Hero, channel: KatyChannel, run: Runner, env: NodeJS.ProcessEnv, clock: () => number): Promise<number> {
	const { found, skipped } = await minePrs(hero, run, env);
	const before = readWatches(channel.dir);
	const watched = before.filter((w) => w.mode === "mine");
	// A whole PR's watch already there (a reply watch a thread asked for, or an effort's) becomes its mine watch below: one
	// watch per PR, so a review is one Decide in its home, and its followers keep following.
	const have = new Set(before.filter((w) => !w.thread).map((w) => w.pr));
	const taken = [...found.keys()].filter((pr) => !watched.some((w) => w.pr === pr) && before.some((w) => w.mode === "reply" && !w.thread && w.pr === pr)).slice(0, Math.max(0, MAX_MINE_WATCHES - watched.length));
	const fresh: PrWatch[] = [];
	for (const p of found.values()) {
		if (have.has(p.pr)) continue;
		if (watched.length + taken.length + fresh.length >= MAX_MINE_WATCHES) {
			skipped.push(`at most ${MAX_MINE_WATCHES} mine watches: ${p.pr} and any after it wait for one to end`);
			break;
		}
		const parsed = { ...p, thread: null };
		const read = await readPr(parsed, run);
		if (!read.ok) {
			skipped.push(`${p.pr}: ${read.hint.replace(/\s+/g, " ").slice(0, 200)}`);
			continue;
		}
		if (read.state !== "open") continue;
		fresh.push(seeded(parsed, read.comments, { mode: "mine", katyThread: null, asked: null, opener: null, now: clock(), days: 0 }));
	}
	return withWatchLock(channel.dir, () => {
		const { watches, mine } = readStore(channel.dir);
		// Turned off meanwhile: nothing added, nothing kept.
		if (!mine.on) return 0;
		// Another poller added or took one first: nothing twice.
		const mineOn = new Set(watches.filter((w) => w.mode === "mine").map((w) => w.pr));
		const converted = new Set<string>();
		// Its cursor, home, followers and end carry over: nothing is read twice, and --mine off gives it back.
		const next = watches.map((w) => {
			if (w.mode !== "reply" || w.thread || !taken.includes(w.pr) || mineOn.has(w.pr) || converted.has(w.pr)) return w;
			converted.add(w.pr);
			return { ...w, mode: "mine" as const };
		});
		const there = new Set(next.filter((w) => !w.thread).map((w) => w.pr));
		const added = fresh.filter((w) => !there.has(w.pr));
		const { skipped: _last, ...setting } = mine;
		writeWatches(channel.dir, [...next, ...added], { ...setting, ...(skipped.length ? { skipped: skipped.slice(0, 20) } : {}) });
		return added.length + converted.size;
	});
}

/**
 * Whether it is time to look for the pilot's open PRs (`--mine on`, and DISCOVER_EVERY_MS since the last look, or
 * `force`); if so, the look is claimed under the store's lock (its time written first), so two pollers never look at
 * once and a failing look still waits its turn.
 */
async function claimDiscovery(dir: string, now: number, force: boolean): Promise<boolean> {
	const due = (m: MineSetting) => m.on && (force || !m.discoveredAt || now - Date.parse(m.discoveredAt) >= DISCOVER_EVERY_MS || Number.isNaN(Date.parse(m.discoveredAt)));
	if (!due(readStore(dir).mine)) return false;
	return withWatchLock(dir, () => {
		const { watches, mine } = readStore(dir);
		if (!due(mine)) return false;
		writeWatches(dir, watches, { ...mine, discoveredAt: new Date(now).toISOString() });
		return true;
	});
}

/**
 * The PRs effort `name` lists, as katy:efforts reads the effort's root (HEAD first, then the trunk and the effort and
 * pilot branches): its `meta.hero-pr` link and each scope's `prs:` (as katy:pr --ensure reads them), read from HEAD where
 * it holds the root, else from the effort's branch on origin. Each goes through parsePrUrl, so only github.com, a
 * GitHub Enterprise host KATY_GH_HOSTS names and Azure DevOps are kept, by canonical URL, each once. Null when no effort
 * has that name or its root can't be read.
 */
export function effortPrUrls(hero: Hero, env: NodeJS.ProcessEnv = process.env): EffortPrs {
	return async (name) => {
		try {
			const pilot = env.KATY_STATE_PILOT || (await pilotByGitEmail(hero, env).catch(() => null)) || "";
			const e = (await readEfforts({ main: hero.dir, pilot })).find((one) => one.name === name);
			if (!e) return null;
			const text = (await out1(hero.dir, ["show", `HEAD:${e.path}`])) ?? (await out1(hero.dir, ["show", `origin/${e.branch}:${e.path}`]));
			if (text === null) return null;
			const urls = new Set<string>();
			for (const url of [...(e.heroPrUrl ? [e.heroPrUrl] : []), ...scopePrs(frontOf(text)).flatMap((s) => s.prs)]) {
				try {
					urls.add(parsePrUrl(url, env).pr);
				} catch { /* not a PR katy reads */ }
			}
			return [...urls];
		} catch {
			return null;
		}
	};
}

/** Whether to read the followed efforts now (every DISCOVER_EVERY_MS at most, or `force`), claimed under the store's lock as discovery is. */
async function claimEffortRefresh(dir: string, now: number, force: boolean): Promise<boolean> {
	const due = (f: Follows) => f.list.length > 0 && (force || !f.checkedAt || Number.isNaN(Date.parse(f.checkedAt)) || now - Date.parse(f.checkedAt) >= DISCOVER_EVERY_MS);
	if (!due(readStore(dir).follows)) return false;
	return withWatchLock(dir, () => {
		const { watches, mine, follows } = readStore(dir);
		if (!due(follows)) return false;
		writeWatches(dir, watches, mine, { ...follows, checkedAt: new Date(now).toISOString() });
		return true;
	});
}

const followKey = (f: Pick<EffortFollow, "effort" | "katyThread">) => `${f.effort} ${f.katyThread}`;

/**
 * Brings each effort follow up to its effort's list. Each listed PR whose whole-PR watch doesn't reach the follow's thread
 * joins it: as a follower of that watch (mine or reply), else of a new reply watch the efforts alone keep, seeded as
 * adding one is, which lives while the PR is open and an effort lists it. So a PR listed since joins, and so does one
 * whose watch ended while it is still listed (a 3-day watch that expired); a PR found closed or merged is passed over and
 * not read again while listed; a PR the effort no longer lists leaves, if this follow joined it. A follow whose thread
 * was deleted goes, leaving its PRs. A PR that can't be read now, or an effort whose root can't, waits for the next look.
 */
async function refreshEfforts(channel: KatyChannel, o: { run: Runner; env: NodeJS.ProcessEnv; clock: () => number; effortPrs: EffortPrs; deleted: ReadonlySet<string> }): Promise<{ joined: number; left: number }> {
	const { watches, follows } = readStore(channel.dir);
	const plans = new Map<string, string[]>();
	const reads = new Map<string, PrWatch | "closed">();
	for (const f of follows.list) {
		if (o.deleted.has(f.katyThread)) continue;
		const listed = await o.effortPrs(f.effort);
		if (!listed) continue;
		const prs = listed.slice(0, MAX_EFFORT_PRS);
		plans.set(followKey(f), prs);
		for (const pr of prs) {
			if (f.closed.includes(pr) || reads.has(pr) || watches.some((w) => !w.thread && w.pr === pr)) continue;
			let parsed: { pr: string; ref: PrRef };
			try {
				parsed = parsePrUrl(pr, o.env);
			} catch {
				continue;
			}
			const read = await readPr({ ...parsed, thread: null }, o.run);
			if (!read.ok) continue;
			reads.set(pr, read.state === "open" ? seeded({ ...parsed, thread: null }, read.comments, { mode: "reply", katyThread: null, asked: null, opener: null, now: o.clock(), days: null }) : "closed");
		}
	}
	if (!plans.size && !follows.list.some((f) => o.deleted.has(f.katyThread))) return { joined: 0, left: 0 };
	return withWatchLock(channel.dir, () => {
		const s = readStore(channel.dir);
		let all = s.watches;
		let joined = 0;
		let left = 0;
		const list: EffortFollow[] = [];
		// The threads of the follows that stay: a watch only efforts keep stays while one of them is on it.
		const staying = new Set(s.follows.list.filter((f) => !o.deleted.has(f.katyThread)).map((f) => f.katyThread));
		for (const f of s.follows.list) {
			if (o.deleted.has(f.katyThread)) {
				all = leavePrs(all, f.katyThread, new Set(f.prs), staying);
				continue;
			}
			const listed = plans.get(followKey(f));
			if (!listed) {
				list.push(f);
				continue;
			}
			const want = new Set(listed);
			const others = new Set([...staying].filter((t) => t !== f.katyThread));
			const dropped = f.prs.filter((pr) => !want.has(pr));
			if (dropped.length) {
				all = leavePrs(all, f.katyThread, new Set(dropped), others);
				left += dropped.length;
			}
			const closed = f.closed.filter((pr) => want.has(pr));
			const prs: string[] = [];
			for (const pr of listed) {
				if (closed.includes(pr)) continue;
				const w = watchFor(all.filter((x) => !x.thread && x.pr === pr), f.katyThread);
				// Reached already: this follow's if it joined it, else another's or the thread's own ask, never this one's to leave.
				if (w && threadsOf(w).includes(f.katyThread)) {
					if (f.prs.includes(pr)) prs.push(pr);
					continue;
				}
				if (w) {
					let next: PrWatch;
					try {
						next = joinThread(w, f.katyThread, false);
					} catch {
						continue; // its followers are full: the next look tries again
					}
					all = all.map((x) => (x === w ? next : x));
					prs.push(pr);
					joined++;
					continue;
				}
				const read = reads.get(pr);
				if (read === "closed") closed.push(pr);
				if (!read || read === "closed") continue;
				// Made once a round, however many follows list it: a second follow finds it above and joins it.
				all = [...all, { ...read, id: randomUUID(), followers: [f.katyThread] }];
				reads.delete(pr);
				prs.push(pr);
				joined++;
			}
			list.push({ ...f, prs, closed });
		}
		writeWatches(channel.dir, all, s.mine, { ...s.follows, list });
		return { joined, left };
	});
}

/**
 * A review's or comment's body as its points, no model: the first line of each paragraph and each bullet, as plain
 * text, each clipped; quoted lines, headings, rules, code blocks and HTML comments left out.
 */
export function pointsOf(body: string): string[] {
	const points: string[] = [];
	let inPara = false;
	let fenced = false;
	const text = body.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
	for (const raw of text.split("\n")) {
		if (/^\s*(```|~~~)/.test(raw)) {
			fenced = !fenced;
			inPara = false;
			continue;
		}
		const line = raw.trim();
		if (fenced || !line || line.startsWith(">") || /^#{1,6}(\s|$)/.test(line) || /^(?:[-*_]\s*){3,}$/.test(line)) {
			inPara = false;
			continue;
		}
		const bullet = /^(?:[-*+]|\d+[.)])\s+/.test(line);
		if (bullet || !inPara) {
			const plain = plainLine(line.slice(0, 1000)).replace(new RegExp(HIDDEN.source, "g"), "").trim();
			if (plain) points.push(clip(plain, POINT_MAX));
		}
		inPara = true;
	}
	return points;
}

const clip = (s: string, max: number) => {
	const chars = Array.from(s);
	return chars.length <= max ? s : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
};

/** One review or comment from another account, as a pr-review item lists it: `key` is its stream and id, `word` its kind. */
export type Feedback = { key: string; author: string; word: string; points: string[]; changesRequested: boolean };

/**
 * New comments and reviews as feedback (a mine watch's round): a bot's (the host's word, or a known app's login) and a
 * wordless approval are left out; a review's points are its body's (`pointsOf`), changes requested with none is still
 * one; a diff comment is one point, `path:line: <its first line>`; a comment with no words is none. Pending reviews
 * never reach here: GitHub's list has no submitted time for them.
 */
export function feedbackOf(comments: readonly Comment[]): Feedback[] {
	const out: Feedback[] = [];
	for (const c of comments) {
		if (c.bot || isBot({ login: c.who })) continue;
		const author = c.author || c.who || "someone";
		const key = `${c.stream}:${c.id ?? c.order}`;
		if (c.stream === "reviews") {
			if (c.review === "approved" && !c.body.trim()) continue;
			const points = pointsOf(c.body);
			if (!points.length && c.review === "changes requested") points.push("requested changes, with no comment");
			if (!points.length) continue;
			out.push({ key, author, word: c.review === "commented" || !c.review ? "review" : c.review, points, changesRequested: c.review === "changes requested" });
			continue;
		}
		const first = pointsOf(c.body)[0];
		if (!first) continue;
		// A file's name is the PR author's: on one line, so it can never split into a point of its own.
		const point = c.path ? clip(`${c.path.replace(/[\s\u0000-\u001f\u007f]+/g, " ")}${c.line ? `:${c.line}` : ""}: ${first}`, POINT_MAX) : first;
		out.push({ key, author, word: "comment", points: [point], changesRequested: false });
	}
	return out;
}

/** The points as a Decide lists them, one line each (`- <author> (<kind>): <point>`), at most MAX_POINTS, redacted. */
export function reviewLines(feedback: readonly Feedback[], secrets: readonly string[] = []): string[] {
	const all = feedback.flatMap((f) => f.points.map((p) => chatText(`- ${f.author} (${f.word}): ${p}`, secrets).replace(/\s+/g, " ")));
	return all.length > MAX_POINTS ? [...all.slice(0, MAX_POINTS), `- …and ${all.length - MAX_POINTS} more: read them on the PR`] : all;
}

/** A PR as a thread title names it: `owner/name#<n>` on GitHub, `project/repo!<n>` on Azure DevOps. */
export const prRefName = (ref: PrRef) => (ref.host === "github" ? `${ref.owner}/${ref.repo}#${ref.number}` : `${ref.project}/${ref.repo}!${ref.number}`);

/**
 * The katy thread a PR's items go to: its newest thread bound to the PR's own URL (a PR watch's item there names it,
 * or katy's or the pilot's words there do, the number whole), unless that one has an open Decide; null for a new one.
 * A title is never enough: a title may name another PR, and a short ref leaves out the host. Never one of `skip` (the
 * watch's followers, such as a roll-up thread whose words name many PRs, and a home whose Decide is open).
 */
async function threadFor(channel: KatyChannel, url: string, skip: ReadonlySet<string> = new Set()): Promise<string | null> {
	const events = await channel.events();
	// The number whole: .../pull/7 never finds .../pull/70's thread.
	const linked = new RegExp(`${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`);
	const bound = new Set(events.flatMap((e) => {
		const x = e as { kind?: unknown; text?: unknown; thread?: unknown; id?: unknown; data?: { pr?: unknown } };
		const watched = x.kind === "signal" && x.data?.pr === url;
		return watched || (typeof x.text === "string" && linked.test(x.text)) ? [String(x.thread ?? x.id)] : [];
	}));
	const newest = (await channel.threads())
		.filter((t) => t.state !== "deleted" && t.id !== UNSORTED_THREAD && !skip.has(t.id) && bound.has(t.id))
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
	if (!newest) return null;
	return openDecidesOf(events).some((d) => d.thread === newest.id) ? null : newest.id;
}

/**
 * Where a watch's next item goes, which is then its home: its home when it has one (a mine watch's only while no Decide
 * is open there, as each round may need a Decide of its own); else the PR's newest katy thread with no open Decide
 * (threadFor), never one of its followers; else a new thread, `Review on <ref>: <title>` for a mine watch and
 * `PR watch: <ref>: <title>` for a reply watch.
 */
async function placeFor(channel: KatyChannel, w: PrWatch, title: string): Promise<{ thread: string } | { title: string }> {
	const busy = w.mode === "mine" && w.katyThread !== null && openDecidesOf(await channel.events()).some((d) => d.thread === w.katyThread);
	if (w.katyThread && !busy) return { thread: w.katyThread };
	const ref = prRefName(w.ref);
	const found = await threadFor(channel, w.pr, new Set(threadsOf(w)));
	return found ? { thread: found } : { title: clip(`${w.mode === "mine" ? "Review on" : "PR watch:"} ${ref}${title ? `: ${title}` : ""}`, 120) };
}

/** One follower's news of one watch this round: the PR, what moved there in a line, and its home thread (null: none yet). */
export type Pointer = { watch: string; pr: string; ref: string; summary: string; home: string | null };
/** The most pointers one digest lists; the rest are counted. */
export const MAX_POINTERS = 20;

/**
 * One round of the poller: each watch past its expiry, or whose katy thread was deleted, is dropped; each due watch
 * (`nextCheckAt` passed, or every one with `force`) has its PR read through gh or az outside any lock. A reply is a
 * comment after the newest one seen, not written by the thread's opener: each becomes a `pr-reply` item in the watch's
 * katy thread naming the PR, the comment thread, the author and an excerpt, and whether the author is the person asked;
 * a review its state, a diff comment its file and line.
 * Under the store's lock the watch is written only if no other poller moved it meanwhile (its `lastSeen` is still the one
 * this round read from), so two apps' pollers never post a reply twice. A quiet check doubles the wait to the next one
 * (5, 10, 20, then 30 minutes); a reply sets it back to 5. A PR that closed or merged ends its watch after its last replies.
 *
 * With `--mine on`, a round first looks for the pilot's open PRs (every DISCOVER_EVERY_MS at most) and adds a `mine` watch
 * on each new one. A mine watch never expires and outlives a deleted katy thread (it starts another); a round that finds
 * new feedback from others on its PR (feedbackOf) posts one `pr-review` item for it, in its home unless a Decide is open
 * there, else in the PR's newest katy thread with no open Decide, else in a new `Review on <ref>: <title>` thread.
 *
 * Followers (katy-rpc 1.28.3): items go to a watch's home only. Each follower gets one `pr-pointer` item per round
 * naming every watch it follows that posted there or ended (closed, merged) this round, with the home's id: a single
 * pointer, or a digest of several. A deleted follower leaves; a deleted home passes to the oldest follower, and a reply
 * watch left with no thread ends. Effort follows are brought up to their efforts' lists every DISCOVER_EVERY_MS at most.
 * A closed home moves first (moveClosedHomes, katy-rpc 1.28.18), to an open follower or the standing PR watches thread.
 */
export async function checkWatches(hero: Hero, channel: KatyChannel, o: { run?: Runner; now?: () => number; force?: boolean; env?: NodeJS.ProcessEnv; effortPrs?: EffortPrs } = {}): Promise<CheckReport> {
	const clock = () => o.now?.() ?? Date.now();
	const report: CheckReport = { checked: 0, replies: 0, reviews: 0, discovered: 0, ended: [], failed: 0, pointers: 0, followed: 0, unfollowed: 0 };
	const env = o.env ?? process.env;
	const run = watchRunner(o.run, o.env);
	if (await claimDiscovery(channel.dir, clock(), Boolean(o.force))) report.discovered = await discover(hero, channel, run, env, clock);
	let threads = await channel.threads();
	// A home closed by anything but katy:close (which moves its watches itself) moves now, before any item goes to it. A
	// move that fails (the store busy) skips the round: nothing is posted to a closed home, and the next round tries again.
	const moved = await moveClosedHomes(channel, { threads }).catch(() => null);
	if (moved === null) return report;
	if (moved.length) threads = await channel.threads();
	const states = new Map(threads.map((t) => [t.id, t.state]));
	if (await claimEffortRefresh(channel.dir, clock(), Boolean(o.force))) {
		const moved = await refreshEfforts(channel, { run, env, clock, effortPrs: o.effortPrs ?? effortPrUrls(hero, env), deleted: new Set(threads.filter((t) => t.state === "deleted").map((t) => t.id)) });
		report.followed = moved.joined;
		report.unfollowed = moved.left;
	}
	const start = readWatches(channel.dir);
	if (!start.length) return report;
	const secrets = secretsOf(hero);
	// A PR's title as a thread title or an item carries it: one line, credentials and the hero's secrets redacted.
	const titleOf = (read: Read) => (read.ok ? chatText(read.title ?? "", secrets).replace(/\s+/g, " ").trim() : "");
	type Outcome = { from: string; read: Read; at: number };
	const outcomes = new Map<string, Outcome>();
	const cursor = (w: PrWatch) => JSON.stringify(w.lastSeen);
	const isDeleted = (thread: string | null) => thread !== null && states.get(thread) === "deleted";
	// Deleted threads leave a watch: a follower just goes, a home passes to the oldest follower. Orphaned: it reached a
	// thread and now reaches none.
	const settle = (w: PrWatch): { w: PrWatch; orphaned: boolean } => {
		const all = threadsOf(w);
		const gone = all.filter(isDeleted);
		if (!gone.length) return { w, orphaned: false };
		return { w: gone.reduce(leaveThread, w), orphaned: gone.length === all.length };
	};
	const expired = (w: PrWatch, now: number) => w.expiresAt !== null && Date.parse(w.expiresAt) <= now;
	// A reply watch ends at its expiry or with its last katy thread; a mine watch only with its PR.
	const ends = (w: PrWatch, now: number) => w.mode === "reply" && (expired(w, now) || settle(w).orphaned);
	let ending = false;
	for (const w of start) {
		const now = clock();
		if (settle(w).w !== w) ending = true;
		if (ends(w, now)) {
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
		// The replies (and reviews) the log already holds, by watch and comment: one posted by a round that died before it
		// saved its cursor is never posted again.
		let posted: Set<string> | null = null;
		const delivered = async () => (posted ??= new Set((await channel.events()).flatMap((e) => {
			if (e.kind !== "signal" || !e.data.watch) return [];
			if (e.type === "pr-reply" && e.data.comment) return [`${e.data.watch} ${e.data.comment}`];
			if (e.type === "pr-review" && e.data.comments) return e.data.comments.split(" ").map((one) => `${e.data.watch} ${one}`);
			return [];
		})));
		// Ended (expired, closed, merged) or failing: katy hears it once, in the watch's thread, so a watch never ends silently.
		// Never in a thread katy closed: a notice would reopen it for nothing; nor for a mine watch with no thread yet.
		const notice = async (w: PrWatch, event: "ended" | "failing", data: Record<string, string>) => !w.katyThread || isDeleted(w.katyThread) || states.get(w.katyThread) === "resolved" ? undefined :
			channel.prWatchNote(w.katyThread, { watch: w.id, pr: w.pr, commentThread: threadName(w.thread) ?? "", event, ...data }).catch(() => undefined);
		// What each follower hears this round, by follower: one pointer per watch that posted to its home or ended.
		const pointers = new Map<string, Pointer[]>();
		const point = (w: PrWatch, home: string | null, summary: string) => {
			const line = chatText(summary, secrets).replace(/\s+/g, " ").trim();
			for (const follower of w.followers) {
				if (follower === home || isDeleted(follower)) continue;
				const list = pointers.get(follower) ?? [];
				// One entry per PR a round: its last replies and its merge are one line, never two PRs in a digest.
				const had = list.find((p) => p.watch === w.id);
				if (had) {
					had.summary = clip(`${had.summary}; ${line}`, 200);
					had.home = home ?? had.home;
				} else list.push({ watch: w.id, pr: w.pr, ref: prRefName(w.ref), summary: clip(line, 200), home });
				pointers.set(follower, list);
			}
		};
		const names = (list: readonly string[]) => [...new Set(list.map((a) => a || "someone"))].join(", ");
		for (const stored of readWatches(channel.dir)) {
			const now = clock();
			const { w: settled, orphaned } = settle(stored);
			if (settled.mode === "reply" && (orphaned || expired(settled, now))) {
				report.ended.push({ id: stored.id, pr: stored.pr, reason: orphaned ? "thread-deleted" : "expired" });
				if (!orphaned) await notice(settled, "ended", { reason: "expired" });
				continue;
			}
			// A mine watch whose katy thread was deleted, with no follower to take it, starts another when it next finds a review.
			const w = settled;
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
			if (w.mode === "mine") {
				let seen = seenPast(w.lastSeen, fresh);
				if (seeding) seen = seenPast({ ...seen, reviews: "" }, out.read.comments.filter((c) => c.stream === "reviews"));
				const found = feedbackOf(fresh);
				const done = found.length ? await delivered() : new Set<string>();
				// A PR that closed or merged meanwhile: no Decide on finished work; the watch just ends.
				const feedback = out.read.state === "open" ? found.filter((f) => !done.has(`${w.id} ${f.key}`)) : [];
				let katyThread = w.katyThread;
				if (feedback.length) {
					const ref = prRefName(w.ref);
					const title = titleOf(out.read);
					const changesRequested = feedback.some((f) => f.changesRequested);
					const keys = feedback.map((f) => f.key);
					const said = await channel.prReview(await placeFor(channel, w, title), {
						watch: w.id, comments: keys.join(" "), pr: w.pr, ref, title, head: out.read.head ?? "",
						reviewers: [...new Set(feedback.map((f) => chatText(f.author, secrets)))].join("\n"), points: reviewLines(feedback, secrets).join("\n"),
						changesRequested: changesRequested ? "true" : "false", ...(changesRequested ? { recommended: PR_REVIEW_OPTIONS[1]!.label } : {}),
					});
					for (const key of keys) done.add(`${w.id} ${key}`);
					katyThread = said.thread ?? katyThread;
					report.reviews++;
					point(w, katyThread, `New review on ${ref} from ${names(feedback.map((f) => f.author))}${changesRequested ? " (changes requested)" : ""}`);
				}
				const { lastError: _gone, ...rest } = w;
				const quiet = feedback.length ? 0 : w.quiet + 1;
				if (out.read.state !== "open") {
					report.ended.push({ id: w.id, pr: w.pr, reason: out.read.state });
					await notice({ ...w, katyThread }, "ended", { reason: out.read.state });
					point(w, katyThread, `${prRefName(w.ref)} ${out.read.state}`);
					continue;
				}
				kept.push({ ...rest, katyThread, lastCheckedAt: checkedAt, lastSeen: seen, replies: w.replies + (feedback.length ? 1 : 0), quiet, nextCheckAt: new Date(out.at + nextWait(quiet)).toISOString() });
				continue;
			}
			const answers = fresh.filter((c) => !wroteBy(c, w.opener));
			const replies = answers.slice(0, MAX_REPLIES);
			// The newest seen moves past every comment read (the opener's own too), except replies past the cap and what
			// follows them: they come next round.
			const capped = answers.length > MAX_REPLIES;
			let seen = seenPast(w.lastSeen, capped ? fresh.slice(0, fresh.indexOf(replies[replies.length - 1]!) + 1) : fresh);
			if (seeding) seen = seenPast({ ...seen, reviews: "" }, out.read.comments.filter((c) => c.stream === "reviews"));
			// A watch made with no katy thread finds or starts one with its first reply, and keeps it.
			let katyThread = w.katyThread;
			const heard: Comment[] = [];
			for (const c of replies) {
				const comment = `${c.stream}:${c.id ?? c.order}`;
				const done = replies.length ? await delivered() : new Set<string>();
				if (done.has(`${w.id} ${comment}`)) continue;
				heard.push(c);
				const said = await channel.prReply(await placeFor(channel, { ...w, katyThread }, titleOf(out.read)), {
					watch: w.id, comment, pr: w.pr, commentThread: c.thread ?? "", author: c.author || "someone", excerpt: excerpt(c.body, secrets) || "(no text)",
					url: c.url, asked: w.asked ?? "", fromAsked: wroteBy(c, w.asked) ? "true" : "false",
					...(c.review ? { review: c.review } : {}), ...(c.path ? { path: excerpt(c.path, secrets) } : {}), ...(c.path && c.line ? { line: String(c.line) } : {}),
				});
				katyThread = said.thread ?? katyThread;
				done.add(`${w.id} ${comment}`);
				report.replies++;
			}
			if (heard.length) {
				const reviewed = heard.every((c) => c.review);
				point(w, katyThread, `${heard.length === 1 ? `New ${reviewed ? "review" : "reply"}` : `${heard.length} new ${reviewed ? "reviews" : "replies"}`} on ${prRefName(w.ref)}${w.thread ? ` (${threadName(w.thread)})` : ""} from ${names(heard.map((c) => c.author))}`);
			}
			const { lastError: _gone, ...rest } = w;
			const quiet = replies.length ? 0 : w.quiet + 1;
			const next: PrWatch = { ...rest, katyThread, lastCheckedAt: checkedAt, lastSeen: seen, replies: w.replies + replies.length, quiet, nextCheckAt: new Date(out.at + (capped ? 0 : nextWait(quiet))).toISOString() };
			if (out.read.state !== "open" && !capped) {
				report.ended.push({ id: w.id, pr: w.pr, reason: out.read.state });
				await notice(next, "ended", { reason: out.read.state });
				point(next, katyThread, `${prRefName(w.ref)} ${out.read.state}`);
				continue;
			}
			kept.push(next);
		}
		writeWatches(channel.dir, kept);
		// The cursors are saved first: a round that dies here loses a pointer (FYI only), never posts an item twice. A
		// follower katy closed hears nothing: a pointer would reopen it for news it can read in the home.
		for (const [follower, list] of pointers) {
			if (states.get(follower) === "resolved") continue;
			const shown = list.slice(0, MAX_POINTERS);
			const lines = (pick: (p: Pointer) => string) => shown.map(pick).join("\n");
			await channel.prPointer(follower, {
				count: String(list.length), watches: lines((p) => p.watch), prs: lines((p) => p.pr), refs: lines((p) => p.ref), summaries: lines((p) => p.summary), homes: lines((p) => p.home ?? "-"),
			}).then(() => void report.pointers++, () => undefined);
		}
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
