import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isBot } from "./assess.ts";
import { HIDDEN, KatyError, openDecidesOf, plainLine, type KatyChannel, type KatyEvent } from "./channel.ts";
import type { Hero } from "./hero.ts";
import { cliHint, originUrl, parseOrigin, runCmd, type Runner } from "./pr.ts";
import { assignments } from "./roster.ts";

// Reviews on the pilot's PRs (issue 193): katy looks at the open PRs its pilot's account opened in the repos the hero
// wears (and those its subagents registered with `katy:agent --pr`), through gh, the CLI it reads CI with. A review or
// comment from another account that katy hasn't asked about becomes one Decide per PR, in that PR's thread; the pilot's
// pick is what katy acts on (the playbook's "Reviews on the pilot's PRs"). This only reads GitHub and asks: it posts
// nothing to a PR.

/** The Decide's options, in order. */
export const REVIEW_OPTIONS = ["Fix all", "Fix the blocking ones", "Reply only", "Ignore"] as const;
const HINTS = [
	"Fix all=A subagent fixes every point with new commits (never a force push) and replies on the PR with what changed and the new head",
	"Fix the blocking ones=Only the changes requested and the points marked blocking are fixed; the rest get a reply",
	"Reply only=A reply on the review, with no code change",
	"Ignore=Nothing is posted; katy won't ask about these again",
];
/** How often a poll reads GitHub: a call sooner answers `throttled` and reads nothing (a dry run always reads). */
export const POLL_EVERY_MS = 5 * 60_000;
/** How long a handled id is kept once its PR is no longer seen open. */
const KEEP_MS = 30 * 24 * 60 * 60_000;
/** The most points one Decide lists, and how long each may be. */
const MAX_POINTS = 20;
const POINT_MAX = 140;

/** Where katy remembers the reviews and comments it asked about, by their GitHub id. */
export const reviewsFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "reviews.json");
type ReviewState = { polledAt: string | null; handled: Record<string, { pr: string; at: string }> };

function readState(hero: Pick<Hero, "local">): ReviewState {
	try {
		const raw = JSON.parse(readFileSync(reviewsFile(hero), "utf8")) as Partial<ReviewState>;
		return { polledAt: typeof raw.polledAt === "string" ? raw.polledAt : null, handled: raw.handled && typeof raw.handled === "object" ? raw.handled : {} };
	} catch {
		return { polledAt: null, handled: {} };
	}
}

function writeState(hero: Pick<Hero, "local">, state: ReviewState): void {
	const file = reviewsFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, "\t")}\n`);
	renameSync(`${file}.tmp`, file);
}

type GhRepo = { owner: string; repo: string; hostname?: string };
const slugOf = (r: GhRepo) => (r.hostname ? `${r.hostname}/${r.owner}/${r.repo}` : `${r.owner}/${r.repo}`);

/**
 * The repos the hero wears, as gh reads them: each `.nosedive/repos/<id>.md`'s `remotes.origin` (else its `url`), and
 * the hero's own origin. GitHub ones in `github`, the rest (Azure DevOps, other hosts) by name in `other`.
 */
export async function wornRepos(hero: Pick<Hero, "dir">): Promise<{ github: GhRepo[]; other: string[] }> {
	const urls: { name: string; url: string }[] = [];
	const dir = join(hero.dir, ".nosedive", "repos");
	let files: string[] = [];
	try {
		files = readdirSync(dir).filter((f) => f.endsWith(".md"));
	} catch {}
	for (const f of files) {
		const fm = readFileSync(join(dir, f), "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
		const url = fm.match(/^ {4}origin: (\S+)/m)?.[1] ?? fm.match(/^ {2}url: (\S+)/m)?.[1];
		if (url) urls.push({ name: fm.match(/^name: (\S+)/m)?.[1] ?? f.replace(/\.md$/, ""), url });
	}
	const own = await originUrl(hero.dir);
	if (own) urls.push({ name: "hero", url: own });
	const github = new Map<string, GhRepo>();
	const other: string[] = [];
	for (const { name, url } of urls) {
		const o = parseOrigin(url);
		if (o?.host === "github") github.set(slugOf(o).toLowerCase(), { owner: o.owner, repo: o.repo });
		else other.push(name);
	}
	return { github: [...github.values()], other };
}

/**
 * A review's or comment's body as its points, no model: the first line of each paragraph and each bullet, as plain
 * text, each clipped; quoted lines, headings, code blocks and HTML comments left out.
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
			const plain = plainLine(line.slice(0, 1000)).replace(new RegExp(HIDDEN.source, "g"), "");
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
const loginOf = (who: unknown) => String((who as { login?: unknown } | null)?.login ?? "");

/** One review or top-level comment from another account. */
export type Feedback = { id: string; kind: "review" | "comment"; author: string; state: string | null; points: string[] };
type ListedPr = { repo: GhRepo; number: number; url: string; title: string; head: string; reviews: Record<string, unknown>[]; comments: Record<string, unknown>[] };

const FIELDS = "number,url,title,state,headRefOid,reviews,comments";

function parse(text: string): unknown {
	try {
		return JSON.parse(text || "null");
	} catch {
		return undefined;
	}
}

async function call(run: Runner, args: string[]) {
	try {
		return await run("gh", args);
	} catch (e) {
		return { code: 1 as number | string, stdout: "", stderr: (e as Error).message };
	}
}

const asPr = (repo: GhRepo, p: Record<string, unknown>): ListedPr => ({
	repo,
	number: Number(p.number),
	url: String(p.url ?? ""),
	title: String(p.title ?? ""),
	head: String(p.headRefOid ?? ""),
	reviews: Array.isArray(p.reviews) ? (p.reviews as Record<string, unknown>[]) : [],
	comments: Array.isArray(p.comments) ? (p.comments as Record<string, unknown>[]) : [],
});

/** A review's inline comments, by the review's id, as `path:line: first line` points (one gh GraphQL call per PR). */
async function inlineOf(run: Runner, pr: ListedPr): Promise<Map<string, string[]> | null> {
	const query = "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviews(last:100){nodes{id comments(first:50){nodes{path line originalLine body}}}}}}}";
	const r = await call(run, ["api", "graphql", ...(pr.repo.hostname ? ["--hostname", pr.repo.hostname] : []), "-f", `query=${query}`, "-f", `owner=${pr.repo.owner}`, "-f", `name=${pr.repo.repo}`, "-F", `number=${pr.number}`]);
	if (r.code !== 0) return null;
	const nodes = (parse(r.stdout) as { data?: { repository?: { pullRequest?: { reviews?: { nodes?: unknown[] } } } } } | undefined)?.data?.repository?.pullRequest?.reviews?.nodes;
	if (!Array.isArray(nodes)) return null;
	const out = new Map<string, string[]>();
	for (const node of nodes as { id?: string; comments?: { nodes?: { path?: string; line?: number | null; originalLine?: number | null; body?: string }[] } }[]) {
		if (!node?.id) continue;
		out.set(node.id, (node.comments?.nodes ?? []).flatMap((c) => {
			const first = pointsOf(String(c.body ?? ""))[0];
			if (!first) return [];
			const at = c.line ?? c.originalLine;
			return [clip(`${c.path ?? "?"}${at ? `:${at}` : ""}: ${first}`, POINT_MAX)];
		}));
	}
	return out;
}

/** The pilot's GitHub login on a host, as gh is logged in there: their reviews and comments are never asked about. */
async function loginOn(run: Runner, hostname?: string): Promise<{ login: string } | { hint: string }> {
	const r = await call(run, ["api", "user", ...(hostname ? ["--hostname", hostname] : []), "--jq", ".login"]);
	const login = r.stdout.trim();
	return r.code === 0 && login ? { login } : { hint: cliHint("gh", r) };
}

/** What one PR asks: the new feedback from others, and the ids handled without asking (an approval with no words). */
export function newFeedback(pr: { reviews: Record<string, unknown>[]; comments: Record<string, unknown>[] }, pilot: string, handled: ReadonlySet<string>, inline: ReadonlyMap<string, string[]> | null = null): { feedback: Feedback[]; quiet: string[] } {
	const feedback: Feedback[] = [];
	const quiet: string[] = [];
	const me = pilot.toLowerCase();
	for (const r of pr.reviews) {
		const id = String(r.id ?? "");
		const author = loginOf(r.author);
		const state = String(r.state ?? "") || null;
		if (!id || handled.has(id) || !author || author.toLowerCase() === me || state === "PENDING") continue;
		const points = [...pointsOf(String(r.body ?? "")), ...(inline?.get(id) ?? [])];
		if (!points.length && state === "COMMENTED" && inline === null) points.push("left comments on the diff (open the PR to read them)");
		if (!points.length && state === "CHANGES_REQUESTED") points.push("requested changes, with no comment");
		if (!points.length) {
			quiet.push(id);
			continue;
		}
		feedback.push({ id, kind: "review", author, state, points });
	}
	for (const c of pr.comments) {
		const id = String(c.id ?? "");
		const author = loginOf(c.author);
		if (!id || handled.has(id) || !author || author.toLowerCase() === me || c.viewerDidAuthor === true) continue;
		const points = pointsOf(String(c.body ?? ""));
		// A bot's comment (CI, previews, coverage) or an empty one is nobody's review: remembered, never asked about.
		if (isBot(c.author) || !points.length) {
			quiet.push(id);
			continue;
		}
		feedback.push({ id, kind: "comment", author, state: null, points });
	}
	return { feedback, quiet };
}

const STATE_WORD: Record<string, string> = { CHANGES_REQUESTED: "changes requested", APPROVED: "approved", COMMENTED: "review", DISMISSED: "dismissed" };

/** The Decide's text: the PR, then each reviewer's points, one line each. */
export function decideText(pr: { ref: string; url: string; title: string; head: string }, feedback: readonly Feedback[]): string {
	const reviewers = [...new Set(feedback.map((f) => f.author))];
	const lines = [`${reviewers.join(", ")} left feedback on ${pr.ref} "${clip(pr.title, 80)}" (${pr.url}), head ${pr.head.slice(0, 7) || "unknown"}:`];
	const all = feedback.flatMap((f) => f.points.map((p) => `- ${f.author} (${f.kind === "comment" ? "comment" : (STATE_WORD[f.state ?? ""] ?? "review")}): ${p}`));
	lines.push(...all.slice(0, MAX_POINTS));
	if (all.length > MAX_POINTS) lines.push(`- …and ${all.length - MAX_POINTS} more: read them on the PR`);
	lines.push("What should I do? Nothing is posted to the PR without your pick.");
	return lines.join("\n");
}

/** The thread a PR's Decide goes in: its newest thread (titled with its ref, or naming its URL), unless that one already has an open Decide. */
async function threadFor(channel: KatyChannel, ref: string, url: string): Promise<string | null> {
	const events = await channel.events();
	const mentioned = new Set(events.flatMap((e: KatyEvent) => {
		const x = e as { text?: unknown; thread?: unknown; id?: unknown };
		return typeof x.text === "string" && url && x.text.includes(url) ? [String(x.thread ?? x.id)] : [];
	}));
	const newest = (await channel.threads())
		.filter((t) => t.state !== "deleted" && ((t.title ?? "").includes(ref) || mentioned.has(t.id)))
		.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
	if (!newest) return null;
	return openDecidesOf(events).some((d) => d.thread === newest.id) ? null : newest.id;
}

export type ReviewsOpts = { session: string; run?: Runner; now?: () => number; dryRun?: boolean };

/**
 * `katy:pr <session> --reviews [--dry-run]`: reads the open PRs the pilot's gh account opened in the worn repos (and
 * those katy's subagents registered), and asks one Decide per PR with new feedback from another account. Each id it
 * asks about (or passes over: an approval with no words, a bot's or an empty comment) is remembered in
 * `.nosedive/local/katy/reviews.json`, so a later poll never asks twice. A dry run asks and remembers nothing.
 */
export async function pollReviews(hero: Hero, channel: KatyChannel, o: ReviewsOpts) {
	const run = o.run ?? runCmd;
	const now = o.now ?? Date.now;
	const claim = await channel.claim();
	if (!o.dryRun && claim?.session !== o.session) throw new KatyError(`Session ${o.session} is not katy's: only katy's own session asks about reviews.`, 403, "not-katy");
	const state = readState(hero);
	const last = Date.parse(state.polledAt ?? "");
	if (!o.dryRun && Number.isFinite(last) && now() - last < POLL_EVERY_MS) {
		return { throttled: true, polledAt: state.polledAt, next: new Date(last + POLL_EVERY_MS).toISOString(), asked: [], watched: 0 };
	}
	const handled = new Set(Object.keys(state.handled));
	const { github, other } = await wornRepos(hero);
	const skipped: { repo: string; hint: string }[] = other.map((repo) => ({ repo, hint: "reviews are read on GitHub only" }));
	const logins = new Map<string, { login: string } | { hint: string }>();
	const login = async (host?: string) => {
		const key = host ?? "";
		if (!logins.has(key)) logins.set(key, await loginOn(run, host));
		return logins.get(key)!;
	};
	const prs = new Map<string, ListedPr>();
	let failed = false;
	for (const repo of github) {
		const who = await login(repo.hostname);
		if ("hint" in who) {
			skipped.push({ repo: slugOf(repo), hint: who.hint });
			failed = true;
			continue;
		}
		const r = await call(run, ["pr", "list", "--repo", slugOf(repo), "--author", "@me", "--state", "open", "--json", FIELDS, "--limit", "100"]);
		const list = r.code === 0 ? parse(r.stdout) : undefined;
		if (!Array.isArray(list)) {
			skipped.push({ repo: slugOf(repo), hint: r.code === 0 ? "gh printed something that isn't JSON" : cliHint("gh", r) });
			failed = true;
			continue;
		}
		for (const p of list as Record<string, unknown>[]) if (p.state === "OPEN") prs.set(String(p.url), asPr(repo, p));
	}
	// PRs katy's subagents registered (`katy:agent --pr`): any GitHub repo, whoever opened them; closed ones are passed over.
	for (const a of assignments(hero)) {
		const m = a.pr ? /^https:\/\/([^/]+)\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(a.pr) : null;
		if (!m || prs.has(a.pr!)) continue;
		const repo: GhRepo = { owner: m[2]!, repo: m[3]!, ...(m[1] === "github.com" ? {} : { hostname: m[1]! }) };
		if ("hint" in (await login(repo.hostname))) continue;
		const r = await call(run, ["pr", "view", a.pr!, "--json", FIELDS]);
		const p = r.code === 0 ? (parse(r.stdout) as Record<string, unknown> | undefined) : undefined;
		if (!p || typeof p !== "object") {
			skipped.push({ repo: a.pr!, hint: r.code === 0 ? "gh printed something that isn't JSON" : cliHint("gh", r) });
			failed = true;
			continue;
		}
		if (p.state === "OPEN") prs.set(String(p.url ?? a.pr), asPr(repo, p));
	}
	const asked: Record<string, unknown>[] = [];
	const at = new Date(now()).toISOString();
	for (const pr of prs.values()) {
		const who = (await login(pr.repo.hostname)) as { login: string };
		let { feedback, quiet } = newFeedback(pr, who.login, handled);
		if (feedback.some((f) => f.kind === "review")) ({ feedback, quiet } = newFeedback(pr, who.login, handled, await inlineOf(run, pr)));
		const ref = `${pr.repo.owner}/${pr.repo.repo}#${pr.number}`;
		const remember = (ids: string[]) => {
			if (o.dryRun) return;
			for (const id of ids) state.handled[id] = { pr: pr.url, at };
		};
		if (!feedback.length) {
			remember(quiet);
			continue;
		}
		const question = decideText({ ref, url: pr.url, title: pr.title, head: pr.head }, feedback);
		const reviewers = [...new Set(feedback.map((f) => f.author))];
		const ids = feedback.map((f) => f.id);
		const recommended = feedback.some((f) => f.state === "CHANGES_REQUESTED") ? "Fix the blocking ones" : undefined;
		if (o.dryRun) {
			asked.push({ repo: slugOf(pr.repo), number: pr.number, url: pr.url, head: pr.head, reviewers, ids, question, ...(recommended ? { recommended } : {}) });
			continue;
		}
		const thread = await threadFor(channel, ref, pr.url);
		const r = await channel.ask(o.session, question, [...REVIEW_OPTIONS], { ...(thread ? { thread } : { title: clip(`Review on ${ref}: ${pr.title}`, 120) }), hints: HINTS, attention: "decide", ...(recommended ? { recommended } : {}) });
		remember([...ids, ...quiet]);
		writeState(hero, state);
		asked.push({ repo: slugOf(pr.repo), number: pr.number, url: pr.url, head: pr.head, reviewers, ids, question: r.id, thread: r.thread, newThread: !thread, ...(recommended ? { recommended } : {}) });
	}
	if (!o.dryRun) {
		// Ids of PRs no longer open are kept a while (a PR read again later asks nothing old), then dropped.
		if (!failed) {
			const seen = new Set([...prs.values()].map((p) => p.url));
			for (const [id, h] of Object.entries(state.handled)) if (!seen.has(h.pr) && now() - Date.parse(h.at) > KEEP_MS) delete state.handled[id];
		}
		state.polledAt = at;
		writeState(hero, state);
	}
	return { asked, watched: prs.size, ...(skipped.length ? { skipped } : {}), ...(o.dryRun ? { dryRun: true } : {}) };
}
