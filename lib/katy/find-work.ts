import { effortOn, helperMarked, heroPrOf, type Iteration, metaLines, readMarker } from "./efforts.ts";
import { git, type Hero } from "./hero.ts";

// Find work, ported from an earlier bridge cape (a button on agent cards that has katy find something for the agent to
// work on, by broad category; the pilot approves the chosen thing in all cases before it starts): the pilot picks a
// category for an idle agent, katy proposes one task in that thread, and nothing starts before the pilot approves it.

export type Category = { key: string; label: string; hint: string };

/** The default six: with no effort in context. */
export const FIND_WORK: readonly Category[] = [
	{ key: "finish", label: "Finish what's open", hint: "Packed dives, PR follow-ups, unchecked Done-when items" },
	{ key: "bugs", label: "Bugs and friction", hint: "The e2e friction log, defect docs, recent papercuts" },
	{ key: "shape", label: "Shape next", hint: "A design dive on a proposed feat" },
	{ key: "tidy", label: "Tidy the kb", hint: "Stale docs, Drop-when met, overdue todos, old worktrees" },
	{ key: "tests", label: "Tests and gates", hint: "Missing gates, thin coverage" },
	{ key: "pick", label: "Your pick", hint: "KATY chooses the most useful thing" },
];

/**
 * An effort's stage: design (shape), implement (build), verify (test), evaluate (monitor); design is the default.
 */
export const STAGES = ["design", "implement", "verify", "evaluate"] as const;
export type Stage = (typeof STAGES)[number];
/** A stage from meta.stage's text: `design` when absent or unknown. */
export const stageOf = (value: string | null | undefined): Stage => ((STAGES as readonly string[]).includes(value ?? "") ? (value as Stage) : "design");

const fw = (key: string) => FIND_WORK.find((c) => c.key === key)!;
/** Find work's categories per stage, for an effort with no `find-work` list of its own. */
export const STAGE_FIND_WORK: Readonly<Record<Stage, readonly Category[]>> = {
	design: [
		{ key: "shape", label: "Shape: design dives and questions", hint: "A design dive on a goal under this effort: its Spec, Done when and questions for the pilot; no code (a design effort's dives dock their repos read-only)" },
		fw("tidy"),
		fw("pick"),
	],
	implement: [fw("finish"), fw("bugs"), fw("tests"), fw("tidy"), fw("pick")],
	verify: [
		{ key: "live-checks", label: "Live checks and trials", hint: "Run the effort's work for real, end to end, in a browser or on an existing VM (never create one), and record what breaks" },
		{ key: "review", label: "Review follow-ups", hint: "Act on review comments on the hero PR and its dives' diffs" },
		{ key: "gates", label: "Gates", hint: "Every land of this effort's goals is gated: add or repair the gates they declare" },
		fw("pick"),
	],
	evaluate: [
		{ key: "friction", label: "Watch friction and usage", hint: "Read the friction log and how the work is used; note what to change" },
		{ key: "defects", label: "File defects", hint: "Turn what went wrong in use into defect docs under this effort's goals" },
		fw("tidy"),
		fw("pick"),
	],
};

/** What find work needs of an effort root (kind `effort` or `bridge:effort`): its name, lead, branch, stage and own list. */
export type Effort = { name: string; id?: string; lead: string; branch: string; heroPr: number | null; heroPrUrl: string | null; stage: Stage; findWork: Category[] };

const unq = (value: string) => value.replace(/^["']|["']$/g, "");

/** An effort doc's front matter (a line parser, as the bridge's); null when it isn't one. */
export function parseEffort(text: string): Effort | null {
	const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1];
	if (!fm || !/^kind: (?:[a-z-]+:)?effort$/m.test(fm)) return null;
	const top = (key: string) => unq(fm.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const block = metaLines(fm);
	const meta = (key: string) => unq(block.match(new RegExp(`^  ${key}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const name = top("name");
	// meta.hero-branch, else its deprecated name meta.branch; meta.hero-pr a PR's URL, else (deprecated) its bare number.
	// meta.lead, else its deprecated name meta.pilot (efforts.ts warns of it, once per doc).
	const branch = meta("hero-branch") || meta("branch");
	if (!name || !branch) return null;
	const pr = heroPrOf(meta("hero-pr"));
	const findWork: Category[] = [];
	for (const m of fm.matchAll(/^ {4}- key: (.+)\r?\n {6}label: (.+)\r?\n {6}hint: (.+)$/gm)) findWork.push({ key: unq(m[1]!.trim()), label: unq(m[2]!.trim()), hint: unq(m[3]!.trim()) });
	const id = top("id");
	return { name, ...(id ? { id } : {}), lead: meta("lead") || meta("pilot"), branch, heroPr: pr.heroPr, heroPrUrl: pr.heroPrUrl, stage: stageOf(meta("stage")), findWork };
}

/** The trunk: origin/HEAD's branch, else main. */
export function trunkOf(dir: string): string {
	return git(dir, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").out.replace(/^origin\//, "") || "main";
}

/** The effort roots a rev's `.nosedive/config.yaml` lists (`efforts/...` lines of `roots:`). */
export function effortsAt(dir: string, rev: string): Effort[] {
	const config = git(dir, "show", `${rev}:.nosedive/config.yaml`);
	if (!config.ok) return [];
	const out: Effort[] = [];
	for (const m of config.out.matchAll(/^ {2}- (efforts\/\S+\.md)\s*$/gm)) {
		const doc = git(dir, "show", `${rev}:${m[1]}`);
		const effort = doc.ok ? parseEffort(doc.out) : null;
		if (effort) out.push(effort);
	}
	return out;
}

/** The efforts katy can see: HEAD's roots first, then the trunk's on origin, by name. */
export function readEfforts(hero: Pick<Hero, "dir">): Effort[] {
	const seen = new Map<string, Effort>();
	for (const rev of ["HEAD", `refs/remotes/origin/${trunkOf(hero.dir)}`]) for (const effort of effortsAt(hero.dir, rev)) if (!seen.has(effort.name)) seen.set(effort.name, effort);
	return [...seen.values()];
}

/**
 * Where the main checkout is: an effort (its branch, or the branch it records to, is the effort's), hero mode (the trunk:
 * no effort, no PR in context), or neither.
 */
export type Mode = { mode: "effort"; effort: Effort; branch: string; iteration?: Iteration | null } | { mode: "hero"; branch: string } | { mode: "none"; branch: string | null };

export function modeOf(hero: Pick<Hero, "dir">, efforts: Effort[] = readEfforts(hero), pilot = ""): Mode {
	const branch = git(hero.dir, "symbolic-ref", "--short", "-q", "HEAD").out || null;
	if (!branch) return { mode: "none", branch };
	// The branch it pushes to (its record target), as a branch name: `refs/remotes/<remote>/<b>` or `refs/heads/<b>` to `<b>`;
	// its upstream when git names no push target (push.default simple, with an upstream of another name: an iteration's).
	const ref = (rev: string) => { const r = git(hero.dir, "rev-parse", "--symbolic-full-name", rev); return r.ok ? r.out : ""; };
	const upstream = (ref(`${branch}@{push}`) || ref(`${branch}@{upstream}`)).replace(/^refs\/remotes\/[^/]+\/|^refs\/heads\//, "");
	const trunk = trunkOf(hero.dir);
	const onTrunk = branch === trunk || upstream === trunk;
	// On the trunk, only an effort `pilot` leads that records to it is current, or one another pilot leads that their helper marker names
	// on this branch (helperMarked; it wins over their own), as efforts.ts's modeOf has it: any other lead's would hand
	// out their effort's categories to everyone on the trunk.
	const helped = onTrunk ? helperMarked(readMarker(hero.dir), efforts, branch, pilot) : null;
	const here = (e: Effort) => !onTrunk || e.lead === pilot || e === helped;
	const named = helped ? effortOn([helped], [upstream, branch]) : null;
	const on = named ?? effortOn(efforts, [upstream, branch], here);
	if (on) return { mode: "effort", effort: on.effort, branch, iteration: on.iteration };
	if (onTrunk) return { mode: "hero", branch };
	return { mode: "none", branch };
}

export type FindWork = { effort: string | null; heroPr: number | null; heroPrUrl?: string | null; stage: Stage | null; mode: Mode["mode"]; categories: Category[]; tidyOnly?: true; auto?: true };

/**
 * The categories find-work may pick while the pilot is in Tidy (presence away; katy-rpc 1.26.57): low-risk work only,
 * reviews and checks, tests and gates, docs and cleanup, never a new build that will need the pilot's word to land.
 * An effort's own categories count only by these keys.
 */
export const TIDY_KEYS: ReadonlySet<string> = new Set(["tidy", "tests", "gates", "review", "live-checks", "friction", "defects"]);

/**
 * `work` as Tidy narrows it: its low-risk categories (the kb tidy when it has none), marked `tidyOnly`, and `auto`: in
 * Tidy katy fills idle roster slots itself with this work, no proposal and no approval, noting each start. No `auto`
 * in Wrap up's Tidy, which starts nothing new.
 */
export function tidyOnly(work: FindWork, auto = true): FindWork {
	const low = work.categories.filter((c) => TIDY_KEYS.has(c.key));
	return { ...work, categories: low.length ? low : [fw("tidy")], tidyOnly: true, ...(auto ? { auto: true as const } : {}) };
}

/**
 * The categories for where the checkout is: an effort's own `find-work` list (its stage's defaults when it has none), only
 * tidy in hero mode (kb cleanup, no effort or PR in context), the default six on a branch no effort claims.
 */
export function findWorkFor(mode: Mode): FindWork {
	if (mode.mode === "hero") return { effort: null, heroPr: null, stage: null, mode: "hero", categories: FIND_WORK.filter((c) => c.key === "tidy") };
	if (mode.mode === "effort") {
		const own = mode.effort.findWork;
		return { effort: mode.effort.name, heroPr: mode.effort.heroPr, heroPrUrl: mode.effort.heroPrUrl, stage: mode.effort.stage, mode: "effort", categories: own.length ? own : [...STAGE_FIND_WORK[mode.effort.stage]] };
	}
	return { effort: null, heroPr: null, stage: null, mode: "none", categories: [...FIND_WORK] };
}

/**
 * The categories for a named effort (`hero`, or its old name `main`, is hero mode), else for where the main checkout is, as `pilot` sees it; null
 * for an unknown name.
 */
export function findWorkIn(hero: Pick<Hero, "dir">, effort?: string, pilot = ""): FindWork | null {
	if (!effort) return findWorkFor(modeOf(hero, readEfforts(hero), pilot));
	if (effort === "hero" || effort === "main") return findWorkFor({ mode: "hero", branch: trunkOf(hero.dir) });
	const found = readEfforts(hero).find((e) => e.name === effort);
	return found ? findWorkFor({ mode: "effort", effort: found, branch: found.branch }) : null;
}
