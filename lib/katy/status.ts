import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configGet, configMap, configUnread, docks, gitAsync, type Hero, sharedRead } from "./hero.ts";
import type { KatyChannel, KatyItem } from "./channel.ts";
import { dueChores } from "./assess.ts";
import { listBuilds } from "./build.ts";

/**
 * One checkout of the hero other than its main one: where a piece of work happens. `dirty` is null when its `git
 * status` failed or timed out (unknown, not clean); `unread` when its config read failed or timed out, so its null feat, dive and
 * agent are unknown, not unset.
 */
export type Worktree = { path: string; branch: string | null; head: string | null; feat: string | null; dive: string | null; agent: string | null; dirty: boolean | null; context: string | null; unread?: true };

/** `git worktree list --porcelain`, the hero's main checkout left out. */
export function parseWorktrees(porcelain: string): { path: string; head: string | null; branch: string | null }[] {
	const out: { path: string; head: string | null; branch: string | null }[] = [];
	for (const block of porcelain.split(/\r?\n\r?\n/)) {
		const path = /^worktree (.+)$/m.exec(block)?.[1];
		if (!path) continue;
		out.push({ path, head: /^HEAD (\S+)$/m.exec(block)?.[1] ?? null, branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null });
	}
	return out;
}

/** The first lines of a worktree's CONTEXT.md, where its agent keeps its plan. */
function contextOf(path: string): string | null {
	for (const file of [join(path, "CONTEXT.md"), join(path, ".nosedive", "local", "CONTEXT.md")]) {
		if (!existsSync(file)) continue;
		const lines = readFileSync(file, "utf8").split(/\r?\n/).filter((line) => line.trim()).slice(0, 8);
		return lines.join("\n").slice(0, 1200);
	}
	return null;
}

/**
 * A checkout's `nosedive.*` config, every scope, in one git call (see configMap); empty when git can't read it (none
 * set exits 1), `unread` when git failed otherwise or timed out (configUnread).
 */
async function nosediveConfig(dir: string): Promise<{ config: Map<string, string>; unread: boolean }> {
	const r = await gitAsync(dir, "config", "-z", "--get-regexp", "^nosedive\\.");
	return { config: r.ok ? configMap(r.raw) : new Map(), unread: configUnread(r) };
}

/** `git status --porcelain`'s answer as dirt: null when git failed or timed out (unknown, never clean). */
const dirtOf = (st: { ok: boolean; out: string }) => (st.ok ? st.out.length > 0 : null);

/**
 * The hero's worktrees, each read in parallel (GIT_CONCURRENCY git processes at most) and without blocking: one config
 * call and one `git status` each. `unread` when the list itself couldn't be read (its worktrees unknown, not none).
 * Overlapping calls share one read (sharedRead).
 */
export function readWorktrees(hero: Hero): Promise<{ list: Worktree[]; unread: boolean }> {
	return sharedRead(`worktrees\0${hero.dir}`, async () => {
		const list = await gitAsync(hero.dir, "worktree", "list", "--porcelain");
		if (!list.ok) return { list: [], unread: true };
		const main = hero.dir.replace(/\\/g, "/").toLowerCase();
		const each = parseWorktrees(list.out).filter(({ path }) => path.replace(/\\/g, "/").toLowerCase() !== main);
		return { list: await Promise.all(each.map(async ({ path, head, branch }): Promise<Worktree> => {
			if (!existsSync(path)) return { path, branch, head, feat: null, dive: null, agent: null, dirty: false, context: null };
			const [{ config, unread }, st] = await Promise.all([nosediveConfig(path), gitAsync(path, "status", "--porcelain")]);
			return {
				path, branch, head,
				feat: configGet(config, "nosedive.feat") ?? configGet(config, "nosedive.helm.feat"),
				dive: configGet(config, "nosedive.dive"),
				agent: configGet(config, "nosedive.agent"),
				dirty: dirtOf(st),
				context: contextOf(path),
				...(unread ? { unread: true as const } : {}),
			};
		})), unread: false };
	});
}

/** readWorktrees' list. */
export async function worktrees(hero: Hero): Promise<Worktree[]> {
	return (await readWorktrees(hero)).list;
}

/** What the pilot left for katy: messages not read yet, and questions not answered yet. */
export function queue(items: readonly KatyItem[]) {
	return {
		unread: items.filter((item) => "status" in item && item.status === "queued").length,
		openQuestions: items.filter((item) => item.kind === "question" && !item.answer).length,
	};
}

export async function status(hero: Hero, channel: KatyChannel) {
	// The git reads start together and run while the channel is read; overlapping status calls share them (sharedRead).
	const reads = Promise.all([sharedRead(`head\0${hero.dir}`, () => Promise.all([gitAsync(hero.dir, "symbolic-ref", "--short", "-q", "HEAD"), gitAsync(hero.dir, "status", "--porcelain")])), readWorktrees(hero)]);
	const items = await channel.items(1000);
	const [[head, st], trees] = await reads;
	return {
		hero: { id: hero.id, name: hero.name, title: hero.title, dir: hero.dir, branch: head.out || null, dirty: dirtOf(st) },
		katy: await channel.presence(),
		apps: channel.apps(),
		queue: queue(items),
		worktrees: trees.list,
		// The worktree list couldn't be read: the hero's worktrees are unknown, not none.
		...(trees.unread ? { worktreesUnread: true } : {}),
		docks: docks(hero),
		builds: listBuilds(hero),
		// Periodic chores katy owns: the quality assessment when KATY.md opts in (read from git, no fetch).
		due: await dueChores(hero.dir),
	};
}
