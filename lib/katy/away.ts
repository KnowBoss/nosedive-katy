import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { currentAwayUntil, presenceOf, type KatyChannel, type KatyEvent } from "./channel.ts";
import type { Hero } from "./hero.ts";
import { worktrees } from "./status.ts";
import { BY_AWAY_ENDED, type AwayConfig } from "./takeover.ts";

/**
 * The pilot's timed away (Dan Stace, 2026-12-10: "i think the pilot should pick an amount of time they are away for and
 * you run for that long, then stop -- making sure everything is packed safely"). An away with `until` runs that long:
 * - at `until` minus the wind-down lead (`- **Wind down before**:`, 15 min by default, at most half the away), katy's
 *   session gets a `wind-down` inbound (what is unpushed, as checked then) and the pilot a thread "Winding down: your
 *   away ends at HH:MM" with +1 h;
 * - at `until`, the presence goes to stop (`by: away-ended`) and katy posts one thread, "Back from your <span>: here's
 *   what shipped, what's packed, what needs you": the PRs katy marked Look, each worktree packed safely or not, and the
 *   Decides waiting, with +1 h to resume away for an hour.
 * A pick of +1 h in either thread extends (or resumes) the away. Returning early (auto-return, the switch) ends the clock:
 * it runs only while away with `until`. Every step is one transaction under the log's lock, run by an app's rpc.
 */

/** One worktree's state as the wind-down checks it: dirty, commits on no remote, no branch. */
/** `checkedOut: false`: a branch no checkout has. */
export type Unsafe = { path: string; branch: string | null; dirty: boolean; unpushed: number; checkedOut?: false };

const git = (dir: string, ...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });

/** Commits on `ref` that no remote has, or 0 when git can't tell. */
function unpushedOf(dir: string, ref: string): number {
	const count = git(dir, "rev-list", "--count", ref, "--not", "--remotes");
	return count.status === 0 ? Number(count.stdout.trim()) || 0 : 0;
}

/** The subject repos dives work in: each git repo directly under a `workspace/` of the hero, its feats or its worktrees. */
function subjectRepos(hero: Hero, trees: readonly string[]): string[] {
	const roots = [join(hero.dir, "workspace"), ...trees.map((tree) => join(tree, "workspace"))];
	const feats = join(hero.local, "feats");
	if (existsSync(feats)) for (const feat of readdirSync(feats)) roots.push(join(feats, feat, "workspace"));
	const out: string[] = [];
	for (const root of roots) {
		if (!existsSync(root)) continue;
		for (const name of readdirSync(root)) {
			const repo = join(root, name);
			if (existsSync(join(repo, ".git"))) out.push(repo);
		}
	}
	return out;
}

/**
 * What isn't packed safely, checked with git: in the hero's worktrees and the subject repos under any `workspace/`
 * (`.nosedive/local/feats/<feat>/workspace/<repo>` included), uncommitted changes, a checkout whose commits no remote has,
 * and any local branch, checked out or not, with commits no remote has. Safe, so left out: a clean detached checkout at a
 * pushed commit, and a branch whose upstream is gone with nothing unpushed (merged, remote deleted).
 */
export function unsafeWorktrees(hero: Hero): Unsafe[] {
	const out: Unsafe[] = [];
	const trees = worktrees(hero).filter((tree) => existsSync(tree.path));
	const seen = new Set<string>();
	const checkout = (path: string, branch: string | null, dirty: boolean) => {
		const unpushed = unpushedOf(path, "HEAD");
		if (branch) seen.add(`${path}\0${branch}`);
		if (dirty || unpushed > 0) out.push({ path, branch, dirty, unpushed });
	};
	for (const tree of trees) checkout(tree.path, tree.branch, tree.dirty);
	const repos = subjectRepos(hero, trees.map((tree) => tree.path));
	for (const repo of repos) {
		const branch = git(repo, "symbolic-ref", "--short", "-q", "HEAD").stdout.trim() || null;
		checkout(repo, branch, git(repo, "status", "--porcelain").stdout.trim().length > 0);
	}
	// Branches no checkout has: the hero's own (its worktrees share them) and each subject repo's.
	for (const repo of [hero.dir, ...repos]) {
		const heads = git(repo, "for-each-ref", "--format=%(refname:short)", "refs/heads").stdout.split("\n").filter(Boolean);
		const out_ = trees.map((tree) => tree.branch);
		for (const branch of heads) {
			if (repo === hero.dir && (out_.includes(branch) || git(repo, "symbolic-ref", "--short", "-q", "HEAD").stdout.trim() === branch)) continue;
			if (seen.has(`${repo}\0${branch}`)) continue;
			const unpushed = unpushedOf(repo, `refs/heads/${branch}`);
			if (unpushed > 0) out.push({ path: repo, branch, dirty: false, unpushed, checkedOut: false });
		}
	}
	return out;
}

const HOUR = 3_600_000;
export const EXTEND = "+1 h";

type Question = Extract<KatyEvent, { kind: "question" }>;

function clock(at: number): string {
	const date = new Date(at);
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** A span as the end thread names it: "2h", "1h 30m", "45m", "20s". */
export function span(ms: number): string {
	if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))}s`;
	const minutes = Math.round(ms / 60_000);
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

function describe(list: readonly Unsafe[]): string {
	return list.map((each) => `- \`${each.path}\`${each.branch ? ` (${each.checkedOut === false ? "branch " : ""}${each.branch}${each.checkedOut === false ? ", not checked out" : ""})` : " (detached)"}: ${[each.dirty ? "uncommitted changes" : "", each.unpushed ? `${each.unpushed} commit${each.unpushed === 1 ? "" : "s"} on no remote` : ""].filter(Boolean).join(", ") || "detached"}`).join("\n");
}

export type AwayStep = { step: "off" | "running" | "wind-down" | "ended" | "extended"; until?: string; thread?: string };

/**
 * One tick of the timed away's clock at the channel's now. `check` lists what isn't packed safely (the hero's worktrees,
 * by default); `session` is who katy's events name.
 */
export async function awayTick(channel: KatyChannel, config: AwayConfig, session: string, check: () => Unsafe[]): Promise<AwayStep> {
	return channel.transact<AwayStep>(async (events, { mint, iso, now }) => {
		const at = now();
		const presence = presenceOf(events);
		const questions = events.filter((event): event is Question => event.kind === "question" && Boolean(event.away));
		// A +1 h pick not applied yet: extends a running away, or resumes one its end stopped.
		const applied = new Set(events.flatMap((event) => event.kind === "signal" && event.type === "presence" && event.data.extends ? [event.data.extends] : []));
		for (const event of events) {
			if (event.kind !== "answer" || applied.has(event.id)) continue;
			const question = questions.find((each) => each.id === event.question);
			const label = question?.options.find((option) => option.id === event.option)?.label;
			if (!question || label !== EXTEND) continue;
			// Only for the away it was asked about: an old answer never extends a later away (it would never stop).
			if (question.away?.until !== currentAwayUntil(events)) continue;
			const running = presence.presence === "away" && presence.until;
			const ended = presence.presence === "stop" && presence.by === BY_AWAY_ENDED;
			if (!running && !ended) continue;
			const base = running ? Math.max(Date.parse(presence.until!), at) : at;
			const until = new Date(base + HOUR).toISOString();
			const signal: KatyEvent = { kind: "signal", id: mint(), at: iso(), type: "presence", data: { presence: "away", from: presence.presence, until, extends: event.id, ...(running && presence.since ? { since: presence.since } : {}) }, user: event.user };
			const thread = question.thread ?? question.id;
			const note: KatyEvent = { kind: "message", id: mint(), at: iso(), from: "katy", text: running ? `Extended: your away now ends at ${clock(base + HOUR)}.` : `Resumed: you're away again until ${clock(base + HOUR)}.`, thread, session, attention: "fyi" };
			return { append: [signal, note], result: { step: "extended", until, thread } };
		}
		if (presence.presence !== "away" || !presence.until) return { append: [], result: { step: "off" } };
		const until = Date.parse(presence.until);
		const since = presence.since ? Date.parse(presence.since) : at;
		const lead = Math.min(config.windDownMs, Math.max(0, (until - since) / 2));
		const sinceIdx = events.findIndex((event) => event.kind === "signal" && event.type === "presence" && event.data.until === presence.until);
		const after = events.slice(Math.max(0, sinceIdx));
		const wound = after.some((event) => event.kind === "signal" && event.type === "wind-down" && event.data.until === presence.until);
		if (at >= until) {
			const unsafe = check();
			const stop: KatyEvent = { kind: "signal", id: mint(), at: iso(), type: "presence", data: { presence: "stop", from: "away", until: presence.until }, user: BY_AWAY_ENDED };
			// What shipped: the PRs katy marked Look while the pilot was away.
			const shipped = events.filter((event) => event.kind === "message" && event.from === "katy" && event.attention === "look" && Date.parse(event.at) >= since);
			const decides = events.filter((event): event is Question => event.kind === "question" && event.attention !== "fyi" && !event.away && !event.takeover && Date.parse(event.at) >= since && !events.some((each) => each.kind === "answer" && each.question === event.id));
			const lines = [
				`Your away (${span(until - since)}, until ${clock(until)}) is over, so I've stopped: nothing new starts until you say so (Here or Away in the header).`,
				"",
				"**What shipped**",
				shipped.length ? shipped.map((event) => `- ${(event as { title?: string }).title ?? (event as { text: string }).text.split("\n")[0]}`).join("\n") : "- Nothing marked ready for you.",
				"",
				"**What's packed**",
				unsafe.length ? "Some work isn't packed safely (below)." : "Every worktree is committed and pushed.",
				"",
				"**What needs you**",
				decides.length ? decides.map((event) => `- ${event.text.split("\n")[0]}`).join("\n") : "- No Decides waiting.",
				...(unsafe.length ? ["", "**Couldn't make safe**", describe(unsafe)] : []),
			];
			const head: KatyEvent = { kind: "message", id: mint(), at: iso(), from: "katy", text: lines.join("\n"), title: `Back from your ${span(until - since)}: here's what shipped, what's packed, what needs you`, session, attention: "look" };
			const question: KatyEvent = { kind: "question", id: mint(), at: iso(), session, thread: head.id, attention: "fyi", text: "Want another hour away?", options: [{ id: mint(), label: EXTEND }], away: { kind: "ended", until: presence.until } };
			return { append: [stop, head, question], result: { step: "ended", thread: head.id } };
		}
		if (!wound && at >= until - lead) {
			const unsafe = check();
			const signal: KatyEvent = { kind: "signal", id: mint(), at: iso(), type: "wind-down", data: { until: presence.until, unsafe: JSON.stringify(unsafe) } };
			const head: KatyEvent = { kind: "message", id: mint(), at: iso(), from: "katy", text: `I'm wrapping up: no new work, subagents push and report, open dives packed, work branches pushed, PRs left as drafts with their state noted, BRAIN.md and state saved.${unsafe.length ? `\n\nNot packed safely yet:\n${describe(unsafe)}` : ""}`, title: `Winding down: your away ends at ${clock(until)}`, session, attention: "fyi" };
			const question: KatyEvent = { kind: "question", id: mint(), at: iso(), session, thread: head.id, attention: "fyi", text: "Need longer?", options: [{ id: mint(), label: EXTEND }], away: { kind: "wind-down", until: presence.until } };
			return { append: [signal, head, question], result: { step: "wind-down", until: presence.until, thread: head.id } };
		}
		return { append: [], result: { step: "running", until: presence.until } };
	});
}
