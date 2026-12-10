import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { docks, git, type Hero } from "./hero.ts";
import type { KatyChannel, KatyItem } from "./channel.ts";
import { assessmentDue } from "./assess.ts";
import { listBuilds } from "./build.ts";

/** One checkout of the hero other than its main one: where a piece of work happens. */
export type Worktree = { path: string; branch: string | null; head: string | null; feat: string | null; dive: string | null; agent: string | null; dirty: boolean; context: string | null };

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

export function worktrees(hero: Hero): Worktree[] {
	const list = git(hero.dir, "worktree", "list", "--porcelain");
	if (!list.ok) return [];
	const main = hero.dir.replace(/\\/g, "/").toLowerCase();
	return parseWorktrees(list.out)
		.filter(({ path }) => path.replace(/\\/g, "/").toLowerCase() !== main)
		.map(({ path, head, branch }) => {
			const exists = existsSync(path);
			const config = (key: string) => exists ? git(path, "config", "--get", key).out || null : null;
			return {
				path, branch, head,
				feat: config("nosedive.feat") ?? config("nosedive.helm.feat"),
				dive: config("nosedive.dive"),
				agent: config("nosedive.agent"),
				dirty: exists ? git(path, "status", "--porcelain").out.length > 0 : false,
				context: exists ? contextOf(path) : null,
			};
		});
}

/** What the pilot left for katy: messages not read yet, and questions not answered yet. */
export function queue(items: readonly KatyItem[]) {
	return {
		unread: items.filter((item) => "status" in item && item.status === "queued").length,
		openQuestions: items.filter((item) => item.kind === "question" && !item.answer).length,
	};
}

export async function status(hero: Hero, channel: KatyChannel) {
	const branch = git(hero.dir, "symbolic-ref", "--short", "-q", "HEAD").out || null;
	const items = await channel.items(1000);
	return {
		hero: { id: hero.id, name: hero.name, title: hero.title, dir: hero.dir, branch, dirty: git(hero.dir, "status", "--porcelain").out.length > 0 },
		katy: await channel.presence(),
		apps: channel.apps(),
		queue: queue(items),
		worktrees: worktrees(hero),
		docks: docks(hero),
		builds: listBuilds(hero),
		// Periodic chores katy owns: the quality assessment, due every 14 days (read from git, no fetch).
		due: [await assessmentDue(hero.dir)],
	};
}
