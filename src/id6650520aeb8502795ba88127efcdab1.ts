import { existsSync } from "node:fs";
import {
	dockPath,
	heroOf,
	i01a1bd8370eb761d998cc4d957a14cfd as dock,
	i01a13354845c7253a55b60bba87285d8 as findKbDoc,
	i01a13dee4b1d78f7a699c3777bf63587 as readRepoConfig,
	reposOf,
	type Args,
	type Bridge,
	type Ctx,
} from "nosedive-core";

export type ReachedRoot = { quid: string; path: string; directory: string };
export type ReachedRepo = { name: string; quid: string; directory: string; roots: ReachedRoot[]; reposDirectory?: string; kindsDirectory?: string };
export type UnreachedRepo = { name: string; quid: string; reason: string };
export type ReachedRepos = { reached: ReachedRepo[]; unreached: UnreachedRepo[] };

const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

function asReached(name: string, quid: string, repo: Bridge): ReachedRepo {
	return {
		name,
		quid,
		directory: repo.dir,
		roots: repo.roots.map((root) => ({ quid: root.id, path: root.path, directory: root.dir })),
		...(repo.reposDir && existsSync(repo.reposDir) ? { reposDirectory: repo.reposDir } : {}),
		...(repo.kindsDir && existsSync(repo.kindsDir) ? { kindsDirectory: repo.kindsDir } : {}),
	};
}

/** Why a seeded repo is not reached, or undefined when its primary root is a hero or a base. */
function whyUnreached(repo: Bridge): string | undefined {
	const primary = repo.roots.find((root) => root.id === repo.root) ?? repo.roots[0];
	const kind = (primary && findKbDoc(primary.dir, primary.id))?.fm.kind;
	if (typeof kind === "string" && /^(?:.*:)?(?:hero|base)$/.test(kind)) return undefined;
	return typeof kind === "string" && /^(?:.*:)?cape$/.test(kind) ? "its primary root is a cape, and katy never reaches a cape" : "not seeded";
}

function oneLine(error: unknown): string {
	return (error instanceof Error ? error.message : String(error)).replace(/\s*\r?\n\s*/g, "; ");
}

/**
 * Finds the hero and every seeded repo its repo docs reach.
 *
 * Every non-hero repo is docked through core before its config, roots and managed directories are read. Failures are data so one bad repo does not hide the others.
 *
 * @param ctx The hero Katy runs in and core's IO context.
 * @param warn Where dock's own notes go, such as a fetch that failed so the dock was used as it was; they are dropped when omitted.
 * @returns Reached repos, hero first, and repo docs that were not reached.
 * @see kb/01a1dbc7-bfee-73dd-a294-12626e3ba403.md
 */
export async function findReachedRepos(ctx: Ctx, warn?: (note: string) => void): Promise<ReachedRepos> {
	const hero = heroOf(ctx);
	const primary = hero.roots.find((root) => root.id === hero.root) ?? hero.roots[0];
	const heroRoot = primary && findKbDoc(primary.dir, primary.id);
	if (!primary || !heroRoot || typeof heroRoot.fm.name !== "string") throw new Error("the hero's primary root has no name");

	const reached = [asReached(heroRoot.fm.name, hero.id!, hero)];
	const unreached: UnreachedRepo[] = [];
	const docs = [...reposOf(hero)].sort((left, right) => compare(String(left.fm.name), String(right.fm.name)) || compare(String(left.fm.id), String(right.fm.id)));
	const quiet = { ...ctx, out: () => undefined, err: (note: string) => warn?.(note) };

	for (const doc of docs) {
		const name = String(doc.fm.name);
		const quid = String(doc.fm.id);
		try {
			await dock({ usage: "u9dfd0b735ec95af1948f2b3311749c52", args: { ref: quid }, ctx: quiet });
			const directory = dockPath(hero, doc);
			const repo = readRepoConfig(directory);
			const why = repo ? whyUnreached(repo) : "not seeded";
			if (why) unreached.push({ name, quid, reason: why });
			else reached.push(asReached(name, quid, repo!));
		} catch (error) {
			unreached.push({ name, quid, reason: oneLine(error) });
		}
	}
	return { reached, unreached };
}

export function reachedRepoLines(found: ReachedRepos): string[] {
	return [
		...found.reached.flatMap((repo) => [
			`repo ${repo.name}`,
			`  quid ${repo.quid}`,
			`  directory ${repo.directory}`,
			...repo.roots.map((root) => `  root ${root.quid} ${root.path} -> ${root.directory}`),
			...(repo.reposDirectory ? [`  repos ${repo.reposDirectory}`] : []),
			...(repo.kindsDirectory ? [`  kinds ${repo.kindsDirectory}`] : []),
		]),
		...found.unreached.flatMap((repo) => [`not reached ${repo.name}`, `  quid ${repo.quid}`, `  reason ${repo.reason}`]),
	];
}

/**
 * Lists every repo Katy reaches from its hero
 *
 * Docks every registered repo through core, then prints the hero, reached seeded repos and each repo doc it could not reach.
 *
 * @param args What the usage matched: nothing to bind.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 */
export async function id6650520aeb8502795ba88127efcdab1(args: Args, ctx: Ctx): Promise<void> {
	void args;
	for (const line of reachedRepoLines(await findReachedRepos(ctx))) ctx.out(line);
}
