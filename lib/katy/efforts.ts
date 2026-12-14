import { createHash, randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve as resolvePath } from "node:path";
import { KatyError } from "./channel.ts";
import { branchOfRef, DIVE_BRANCH, git, headBranch, must, out1, parseWorktreeList, recordTargets, trunkOf } from "./gitx.ts";
import { HERO_MODE, isHeroMode } from "./hero-mode.ts";

// Efforts (goal katy-efforts, ported from an earlier bridge cape): an effort is a root of the hero, any `roots:`
// entry whose doc is of the effort kind (`katy:effort`; the bridge cape's `bridge:effort` reads the same), wherever it
// lives. Its meta.branch is the branch its hero PR comes from, meta.hero-pr that PR, meta.stage where it is (design,
// implement, verify, evaluate). The current effort is the one whose branch the main checkout's HEAD records to; on the
// trunk there is none: hero mode ("Focus on the hero": no PR in context, kb cleanup only; `main` before katy-rpc 1.26.22).
// Branches only find roots (a root rides its own
// branch until it lands); a branch with no root is never an effort: the effort picker is
// based on effort roots, not plain branches; no effort (hero), or a root pointing to an effort kind.

const read = (file: string): string | null => {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
};

/** Where a hero's efforts are read and switched: its main checkout, the pilot, and the remote (origin unless a test names one). */
export type EffortOpts = { main: string; pilot: string; remote?: string };

/** The token legacy and work hash a dive's home into: sha256(`<toplevel>/<branch>/<email>`), first 12. */
export const diverToken = (toplevel: string, branch: string, email: string) => createHash("sha256").update(`${toplevel}/${branch}/${email}`).digest("hex").slice(0, 12);

/** Whether a push refspec of the branch's push remote maps it (a split home). */
export async function isSplit(main: string, branch: string): Promise<{ remote: string } | null> {
	const remote = await out1(main, ["config", "--get", `branch.${branch}.pushRemote`]);
	if (!remote) return null;
	const lines = ((await out1(main, ["config", "--get-all", `remote.${remote}.push`])) ?? "").split("\n");
	return lines.some((l) => l.replace(/^\+/, "").split(":")[0] === `refs/heads/${branch}`) ? { remote } : null;
}

/**
 * Why a checkout can't be switched now, or null: it has uncommitted changes (to tracked files), a merge, rebase,
 * cherry-pick or revert in progress, or is on a dive branch (a dive is on deck).
 */
export async function canMove(dir: string): Promise<string | null> {
	const status = await git(dir, ["status", "--porcelain", "--untracked-files=no"]);
	if (status.code !== 0) return `${dir} isn't a git checkout`;
	if (status.stdout.trim()) return `${dir} has uncommitted changes: commit or stash them first`;
	const gitDir = await must(dir, ["rev-parse", "--path-format=absolute", "--git-dir"]);
	for (const [f, what] of [["MERGE_HEAD", "a merge"], ["rebase-merge", "a rebase"], ["rebase-apply", "a rebase"], ["CHERRY_PICK_HEAD", "a cherry-pick"], ["REVERT_HEAD", "a revert"]] as const)
		if (existsSync(join(gitDir, f))) return `${dir} has ${what} in progress: finish or abort it first`;
	const head = await headBranch(dir);
	if (head && DIVE_BRANCH.test(head)) return `${dir} is on the dive branch ${head}: a dive is on deck; pack or land it first`;
	return null;
}

// ---- the kind

export type Category = { key: string; label: string; hint: string };

/** Find work's categories with no effort in context (a branch no effort records to). */
export const FIND_WORK: readonly Category[] = [
	{ key: "finish", label: "Finish what's open", hint: "Packed dives, PR follow-ups, unchecked Done-when items" },
	{ key: "bugs", label: "Bugs and friction", hint: "The e2e friction log, defect docs, recent papercuts" },
	{ key: "shape", label: "Shape next", hint: "A design dive on a proposed feat" },
	{ key: "tidy", label: "Tidy the kb", hint: "Stale docs, Drop-when met, overdue todos, old worktrees" },
	{ key: "tests", label: "Tests and gates", hint: "Missing gates, thin coverage" },
	{ key: "pick", label: "Your pick", hint: "Katy chooses the most useful thing" },
];

/**
 * An effort's stage (design (shape), implement (build), verify (test), evaluate (monitor); design is the default): a
 * progression, forward one stage at a time on the dash's word. Design is read-only: its dives get no work branch, and
 * the design-read-only check backs that up.
 */
export const STAGES = ["design", "implement", "verify", "evaluate"] as const;
export type Stage = (typeof STAGES)[number];
/** A stage from meta.stage's text: `design` when absent or unknown (the kind's default). */
export const stageOf = (v: string | null | undefined): Stage => ((STAGES as readonly string[]).includes(v ?? "") ? (v as Stage) : "design");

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
		{ key: "live-checks", label: "Live checks and trials", hint: "Run the effort's work for real, end to end, in a browser or on a VM, and record what breaks" },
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

/** The kind an effort root's `kind:` names: katy's (`katy:effort`, or `effort` as crud writes a cape's kind), or the bridge cape's `bridge:effort`, read the same until re-kinded. */
export const EFFORT_KIND = /^kind:\s*(?:(?:katy|bridge):)?effort\s*$/m;

export type Effort = { name: string; id: string; path: string; kind: string; gist: string; pilot: string; branch: string; heroPr: number | null; stage: Stage; findWork: Category[]; goals: string[]; iteration: number | null };

/**
 * An effort's iteration (goal: efforts work in iterations): `meta.iteration`, a positive integer, null when absent (an
 * effort that works on its one branch, as before). Its iteration branch, `<branch>.<iteration>`, is where work lands; the
 * effort's branch is the review branch, the head of its hero PR, and only moves forward, as an iteration ends.
 */
export const iterationOf = (v: string | null | undefined): number | null => (/^[1-9][0-9]{0,5}$/.test((v ?? "").trim()) ? Number(v!.trim()) : null);
/** The branch an effort's work lands on: its current iteration branch `<branch>.<n>`, or its one branch with no `meta.iteration`. */
export const workBranchOf = (e: Pick<Effort, "branch" | "iteration">): string => (e.iteration ? `${e.branch}.${e.iteration}` : e.branch);
/** The iteration a branch is of an effort's (`<branch>.<n>`), else null. */
export function iterationIn(e: Pick<Effort, "branch">, branch: string | null | undefined): number | null {
	if (!branch || !branch.startsWith(`${e.branch}.`)) return null;
	return iterationOf(branch.slice(e.branch.length + 1));
}
/** Whether a branch is an effort's: its branch, or any of its iteration branches. */
export const isEffortBranch = (e: Pick<Effort, "branch">, branch: string | null | undefined): boolean => !!branch && (branch === e.branch || iterationIn(e, branch) !== null);

/**
 * Where new docs go while an effort is current: core's `--at` naming the effort's root by its quid (`at`), first on
 * nosedive's line, so crud mints into the root's directory (`dir`, such as `efforts/<name>`). `--at` stays explicit on
 * every command: with none, crud mints in the hero's primary root, as always.
 */
export const effortAt = (e: Pick<Effort, "id" | "path">): { at: string; dir: string } => ({ at: e.id, dir: posix.dirname(e.path) });

/** The line that tells katy, or a subagent it briefs, how to mint while an effort is current. */
export function effortAtText(e: Pick<Effort, "name" | "id" | "path" | "branch">): string {
	const { at, dir } = effortAt(e);
	return `While the ${e.name} effort is current, mint every new doc in its root: put \`--at ${at}\` first on nosedive's line (\`NOSEDIVE_HERO=<your own checkout> npx -y nosedive@dev --at ${at} crud <kind> <gist>...\`), so the doc lands in ${dir}/; with no \`--at\` it lands in the hero's primary root. The effort's root and its roots: line exist only on its branch, ${e.branch}, so \`--at ${at}\` resolves only in a checkout on that branch: the main checkout while the effort is current, or a worktree cut from \`origin/${e.branch}\`. Cut work for the effort from that branch, and a delegate runs nosedive with \`NOSEDIVE_HERO=<its own worktree>\`, never the main checkout. If core answers that the \`--at\` is none, cut the worktree from ${e.branch} (or ask); never drop \`--at\` silently, which scatters the doc into the primary root. Core's doc kinds (not kind or repo) and the hero's own kinds mint there; a cape's kind (\`<cape>:<kind>\`) mints without \`--at\`, since an effort root wears only its own capes. Edits to existing docs need no \`--at\`: crud finds a doc wherever it lives.`;
}

/** What katy says of an effort that took a name katy now reserves (`hero`): a switch by that name is refused while it exists. */
export const reservedEffort = (name: string) => `An effort is named ${name}, a name katy now reserves for the hero mode (no effort, on the trunk), so katy:effort ${name} is refused while it exists. Retire that effort, or mint one under another name and move its work there; meanwhile katy:effort ${name === HERO_MODE ? "main" : HERO_MODE} focuses on the hero.`;

/** Why an effort name is refused, or null: lowercase kebab, never `state`, `hero` (the mode with no effort) or its old name `main`, a feat id's or a dive branch's shape. */
export function effortName(name: string): string | null {
	if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return `"${name}" isn't an effort name: lowercase kebab, 1 to 40 letters, digits and dashes, starting with a letter or digit`;
	if (name === "state" || isHeroMode(name)) return `"${name}" can't be an effort name${name === "state" ? "" : ": it names the hero mode (no effort, on the trunk)"}`;
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(name)) return `"${name}" is a feat id's shape: feat branches are named so; pick a word`;
	if (/^nosedive-[0-9a-f]{12}(-|$)/.test(name)) return `"${name}" is a dive branch's shape (nosedive-<token>-<dive id>); pick another name`;
	return null;
}

const unq = (v: string) => v.replace(/^["']|["']$/g, "");
export const frontOf = (text: string | null | undefined) => (text ?? "").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---(\n|$)/)?.[1] ?? "";

/** An effort doc's front matter as an Effort (a line parser: katy has no YAML library); null when it isn't one. */
export function parseEffort(text: string, path: string): Effort | null {
	const fm = frontOf(text);
	if (!fm || !EFFORT_KIND.test(fm)) return null;
	const top = (k: string) => unq(fm.match(new RegExp(`^${k}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const meta = (k: string) => unq(fm.match(new RegExp(`^  ${k}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const name = top("name");
	const branch = meta("branch");
	const pilot = meta("pilot");
	if (!name || !branch || !pilot) return null;
	const pr = Number(meta("hero-pr"));
	const findWork: Category[] = [];
	for (const m of fm.matchAll(/^ {4}- key: (.+)\n {6}label: (.+)\n {6}hint: (.+)$/gm)) findWork.push({ key: unq(m[1]!.trim()), label: unq(m[2]!.trim()), hint: unq(m[3]!.trim()) });
	const goals: string[] = [];
	for (const m of fm.matchAll(/^ {2}- (\S+\.md):\n {6}rel: goals\.feat\s*$/gm)) goals.push(m[1]!);
	return { name, id: top("id"), path, kind: top("kind"), gist: top("gist").replace(/\\"/g, '"'), pilot, branch, heroPr: Number.isInteger(pr) && pr > 0 ? pr : null, stage: stageOf(meta("stage")), findWork, goals, iteration: iterationOf(meta("iteration")) };
}

/**
 * Words that say nothing about what an effort is for: common English, common verbs of work, and the placeholder gist
 * `effort --new` writes ("The <name> effort: say what it is for").
 */
const FILLER = new Set(["the", "and", "for", "with", "from", "into", "onto", "that", "this", "these", "those", "what", "which", "when", "where", "who", "how", "why", "about", "our", "your", "their", "its", "are", "was", "were", "has", "have", "had", "can", "should", "would", "could", "will", "make", "new", "want", "need", "lets", "let", "some", "more", "all", "any", "out", "get", "effort", "efforts", "say", "work", "focus", "something", "fix", "add", "update", "improve", "use", "support", "you", "not", "also", "just"]);

/** A word's singular, the same rule for the pilot's words and an effort's: policies → policy, boxes → box, reports → report (status, analysis and class stay). */
function singular(w: string): string {
	if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
	if (w.length > 4 && /(?:s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
	if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !(w.length > 4 && /(?:us|is)$/.test(w))) return w.slice(0, -1);
	return w;
}

/**
 * The words of `text` that can tell efforts apart: lowercase, singular, no filler, 3 letters or more; a 2-letter one
 * (ui, ci, db, qa) only when `short` holds it (an effort name's own 2-letter segments).
 */
export function matchWords(text: string, short: ReadonlySet<string> = new Set()): Set<string> {
	const words = new Set<string>();
	for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
		if (FILLER.has(raw)) continue;
		if (raw.length === 2 ? short.has(raw) : raw.length > 2) words.add(raw.length === 2 ? raw : singular(raw));
	}
	return words;
}

/** The 2-letter segments of an effort's name (`ci-gates`: ci), which match the pilot's words though short. */
const shortSegments = (name: string) => new Set(name.split("-").filter((seg) => seg.length === 2));

/**
 * A match: `weak` when it rests on one word of the gist alone (score 1), worth a mention, not a recommendation.
 */
export type EffortMatch = { name: string; score: number; words: string[]; weak: boolean };

/**
 * The efforts whose name or gist share words with `text` (what the pilot wants to focus on), best first: each word
 * shared counts 1, 2 more when the effort's name holds it. Ties go by name. Efforts sharing no word are left out.
 */
export function matchEfforts(efforts: readonly Pick<Effort, "name" | "gist">[], text: string): EffortMatch[] {
	const out: EffortMatch[] = [];
	for (const e of efforts) {
		const short = shortSegments(e.name);
		const want = matchWords(text, short);
		const named = matchWords(e.name.replace(/-/g, " "), short);
		const told = matchWords(e.gist);
		const words = [...want].filter((w) => named.has(w) || told.has(w));
		if (!words.length) continue;
		const score = words.reduce((n, w) => n + 1 + (named.has(w) ? 2 : 0), 0);
		out.push({ name: e.name, score, words, weak: score < 2 });
	}
	return out.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

/** What `retiredWhy` reads once for every effort: whether origin is there, and the trunk's ref on origin (or null). */
export type RetiredCtx = { trunk: string; origin: boolean; trunkRef: string | null };

/** The repo-wide facts `retiredWhy` needs, read once (not per effort). */
export async function retiredCtx(main: string, trunk: string): Promise<RetiredCtx> {
	const origin = (await git(main, ["remote", "get-url", "origin"])).code === 0;
	const ref = `refs/remotes/origin/${trunk}`;
	return { trunk, origin, trunkRef: (await out1(main, ["rev-parse", "-q", "--verify", `${ref}^{commit}`])) ? ref : null };
}

/**
 * Why an effort root is retired or stale, so `efforts --match` never recommends it, or null when it is live. Mechanical,
 * as brij's Focus list reads it:
 * - live first: the local branch recording to the effort (`local`, as `localBranchOf` finds it) with commits origin's
 *   trunk lacks (not its ancestor) is work in hand, whatever origin says: a root committed but not pushed yet, or an
 *   effort whose origin branch is gone but whose local work isn't merged;
 * - `branch-gone`: origin is there but has no branch of the effort's, and no live local branch records to it (retire
 *   deletes the branch; a stale local branch the trunk already holds stays behind);
 * - `root-gone`: the branch's tip on origin no longer holds the root (removed there, as `--retire --into` does);
 * - `merged`: the branch on origin is merged into origin's trunk and the root is not on the trunk (what `--retire`
 *   leaves before the branch is deleted).
 * An effort whose branch is the trunk, and the current effort, are never retired.
 */
export async function retiredWhy(main: string, e: Pick<Effort, "name" | "branch" | "path"> & { local: string | null }, ctx: RetiredCtx, current: string | null): Promise<"branch-gone" | "root-gone" | "merged" | null> {
	if (e.branch === ctx.trunk || e.name === current) return null;
	const ok = async (args: string[]) => (await git(main, args)).code === 0;
	if (e.local && (await ok(["rev-parse", "-q", "--verify", `refs/heads/${e.local}^{commit}`]))) {
		if (!ctx.trunkRef || !(await ok(["merge-base", "--is-ancestor", `refs/heads/${e.local}`, ctx.trunkRef]))) return null;
	}
	const ref = `refs/remotes/origin/${e.branch}`;
	if (!(await ok(["rev-parse", "-q", "--verify", `${ref}^{commit}`]))) return ctx.origin ? "branch-gone" : null;
	if (!(await ok(["cat-file", "-e", `${ref}:${e.path}`]))) return "root-gone";
	if (ctx.trunkRef && (await ok(["merge-base", "--is-ancestor", ref, ctx.trunkRef])) && !(await ok(["cat-file", "-e", `${ctx.trunkRef}:${e.path}`]))) return "merged";
	return null;
}

/** The entries of a config's `roots:`, block (`  - <path>`) or flow (`roots: [a, b]`) style. */
export function rootsOf(config: string): string[] {
	const text = config.replace(/\r\n/g, "\n");
	const flow = text.match(/^roots:\s*\[([^\]]*)\]\s*$/m);
	if (flow) return flow[1]!.split(",").map((s) => unq(s.trim())).filter(Boolean);
	const block = text.match(/^roots:\s*\n((?:[ \t]+-[^\n]*\n?)*)/m)?.[1] ?? "";
	return [...block.matchAll(/^[ \t]+-\s*(\S+)\s*$/gm)].map((m) => unq(m[1]!));
}

/** The effort roots a commit's config lists: every `roots:` entry whose doc is of the effort kind, wherever it lives. */
export async function effortsAt(main: string, rev: string): Promise<Effort[]> {
	const cfg = await git(main, ["show", `${rev}:.nosedive/config.yaml`]);
	if (cfg.code !== 0) return [];
	const out: Effort[] = [];
	for (const path of rootsOf(cfg.stdout)) {
		const doc = await git(main, ["show", `${rev}:${path}`]);
		const e = doc.code === 0 ? parseEffort(doc.stdout, path) : null;
		if (e) out.push(e);
	}
	return out;
}

/**
 * The revs efforts are read from, first wins: HEAD, the trunk's tip on origin, then the local branches and the effort and
 * pilot branches on origin (an effort's root rides its own branch until it lands). One rev per distinct tip. A branch
 * only finds roots: one holding none adds nothing.
 */
async function sources(main: string, pilot: string): Promise<string[]> {
	const trunk = await trunkOf(main);
	const revs = ["HEAD", `refs/remotes/origin/${trunk}`];
	const listed = await out1(main, ["for-each-ref", "--format=%(refname)", "refs/heads/", "refs/remotes/origin/nosedive/effort/", `refs/remotes/origin/nosedive/pilot/${pilot}`, `refs/remotes/origin/nosedive/pilot/${pilot}/`]);
	for (const r of (listed ?? "").split("\n").filter(Boolean)) if (!DIVE_BRANCH.test(r.replace(/^refs\/heads\//, ""))) revs.push(r);
	const seen = new Set<string>();
	const live: string[] = [];
	for (const r of revs) {
		const sha = await out1(main, ["rev-parse", "-q", "--verify", `${r}^{commit}`]);
		if (sha && !seen.has(sha)) {
			seen.add(sha);
			live.push(r);
		}
	}
	return live;
}

/**
 * Every effort root visible to this pilot (HEAD first, then the trunk, then the branches that may carry one), by name. An
 * effort's iteration only moves forward, so the highest `meta.iteration` any of them holds wins: a stale local branch
 * still on an ended iteration never hides the current one.
 */
export async function readEfforts(o: EffortOpts): Promise<Effort[]> {
	const seen = new Map<string, Effort>();
	for (const rev of await sources(o.main, o.pilot))
		for (const e of await effortsAt(o.main, rev)) {
			const had = seen.get(e.name);
			if (!had) seen.set(e.name, e);
			else if (e.iteration && had.branch === e.branch && (had.iteration ?? 0) < e.iteration) seen.set(e.name, { ...had, iteration: e.iteration });
		}
	return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The local branch that records to an effort's branch or any of its iteration branches (its record target, or a branch of
 * that very name), else null. Feat (`<feat id>`) and dive branches are worktrees' homes, not the main checkout's: left
 * out. The checked-out branch wins, then one named like the effort, then the first by name.
 */
export async function localBranchOf(main: string, e: Effort): Promise<string | null> {
	const targets = await recordTargets(main);
	const feat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
	const found = [...targets].filter(([b, t]) => (isEffortBranch(e, branchOfRef(t)) || b === e.branch) && !DIVE_BRANCH.test(b) && !feat.test(b)).map(([b]) => b).sort();
	if (!found.length) return null;
	const head = await headBranch(main);
	return (head && found.includes(head) ? head : null) ?? (found.includes(e.name) ? e.name : null) ?? found[0]!;
}

/**
 * Where the main checkout is: an effort (its HEAD records to the effort's branch), hero mode (HEAD is the trunk: no
 * effort, no PR in context), or neither (some other branch, which no effort claims).
 */
export type Mode = { mode: "effort"; effort: Effort; branch: string } | { mode: "hero"; branch: string } | { mode: "none"; branch: string | null };
export async function modeOf(o: EffortOpts, efforts?: Effort[]): Promise<Mode> {
	// While a switch is in flight HEAD may already be on the target: until the marker says ready, what apps read (efforts,
	// the PR, find work) stays where the switch started.
	const inFlight = readSwitching(o.main);
	const branch = inFlight && inFlight.fromBranch !== undefined ? inFlight.fromBranch : await headBranch(o.main);
	if (!branch) return { mode: "none", branch };
	const target = branchOfRef((await recordTargets(o.main)).get(branch));
	const list = efforts ?? (await readEfforts(o));
	const trunk = await trunkOf(o.main);
	const onTrunk = branch === trunk || target === trunk;
	// On the trunk, only the pilot's own effort that records to it (one worked on the trunk) is current: another pilot's
	// would put everyone on the trunk in their effort, a switch to hero mode included.
	const here = (x: Effort) => !onTrunk || x.pilot === o.pilot;
	// A checkout whose record target is any iteration branch of an effort (`<branch>.<n>`) is that effort too.
	const e = list.find((x) => x.branch === target && here(x)) ?? list.find((x) => x.branch === branch && here(x)) ?? list.find((x) => iterationIn(x, target) !== null && here(x));
	if (e) return { mode: "effort", effort: e, branch };
	if (onTrunk) return { mode: "hero", branch };
	return { mode: "none", branch };
}

export type FindWork = { effort: string | null; heroPr: number | null; stage: Stage | null; mode: Mode["mode"]; categories: Category[] };

/**
 * The Find work categories for where the checkout is: an effort's own `find-work` list (its stage's defaults when it has
 * none), only the tidy category in hero mode (kb cleanup, no effort or PR in context), the default six on a branch no
 * effort claims.
 */
export function findWorkFor(mode: Mode): FindWork {
	if (mode.mode === "hero") return { effort: null, heroPr: null, stage: null, mode: "hero", categories: FIND_WORK.filter((c) => c.key === "tidy") };
	if (mode.mode === "effort") {
		const own = mode.effort.findWork;
		return { effort: mode.effort.name, heroPr: mode.effort.heroPr, stage: mode.effort.stage, mode: "effort", categories: own.length ? own : [...STAGE_FIND_WORK[mode.effort.stage]] };
	}
	return { effort: null, heroPr: null, stage: null, mode: "none", categories: [...FIND_WORK] };
}

export type Row = Effort & { iterationBranch: string | null; current: boolean; local: string | null; split: boolean; worktrees: number; mine: boolean };

/** The picker's rows: the effort roots only (never a bare branch), with each one's local branch and the worktrees recording to it. */
export async function listEfforts(o: EffortOpts): Promise<{ mode: Mode; efforts: Row[]; trunk: string }> {
	const efforts = await readEfforts(o);
	const mode = await modeOf(o, efforts);
	const targets = await recordTargets(o.main);
	const wt = (await git(o.main, ["worktree", "list", "--porcelain"])).stdout;
	const rows: Row[] = [];
	for (const e of efforts) {
		let n = 0;
		for (const block of wt.split(/\n\n+/)) {
			const path = block.match(/^worktree (.+)$/m)?.[1];
			const b = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
			if (!path || !b || path === o.main) continue;
			if (isEffortBranch(e, branchOfRef(targets.get(b)))) n++;
		}
		const local = await localBranchOf(o.main, e);
		rows.push({ ...e, iterationBranch: e.iteration ? workBranchOf(e) : null, current: mode.mode === "effort" && mode.effort.name === e.name, local, split: local ? !!(await isSplit(o.main, local)) : false, worktrees: n, mine: e.pilot === o.pilot });
	}
	return { mode, efforts: rows, trunk: await trunkOf(o.main) };
}

/** The efforts as markdown. */
export function renderEfforts(l: { mode: Mode; efforts: Row[]; trunk: string }): string {
	const lines = ["# Efforts", "", `- ${l.mode.mode === HERO_MODE ? "**" : ""}hero${l.mode.mode === HERO_MODE ? "** (current)" : ""}: Focus on the hero, no effort and no PR in context, on the trunk; kb cleanup only (\`katy:effort hero\`; \`main\` still works)`];
	for (const e of l.efforts) {
		const bits = [`stage ${e.stage}`, `pilot ${e.pilot}${e.mine ? " (you)" : ""}`, `branch ${e.branch}`, ...(e.iteration ? [`iteration ${e.iteration} (${workBranchOf(e)})`] : []), e.heroPr ? `PR ${e.heroPr}` : "no PR", e.local ? `local ${e.local}${e.split ? " (split)" : ""}` : "no local branch", `${e.worktrees} worktree${e.worktrees === 1 ? "" : "s"}`];
		lines.push(`- ${e.current ? "**" : ""}${e.name}${e.current ? "** (current)" : ""}: ${bits.join(", ")}`);
	}
	if (l.mode.mode === "none") lines.push("", `The main checkout is on ${l.mode.branch ?? "no branch"}, which no effort records to.`);
	for (const e of l.efforts) if (isHeroMode(e.name)) lines.push("", reservedEffort(e.name));
	return lines.join("\n");
}

/**
 * Points a local branch's record target at a branch on origin: split (upstream the trunk, the push remote's refspec
 * mapping it) when `split` names that push remote, else its upstream.
 */
export async function setRecordTarget(main: string, branch: string, remoteBranch: string, split: { remote: string } | null) {
	if (split) {
		const trunk = await trunkOf(main);
		const lines = ((await out1(main, ["config", "--get-all", `remote.${split.remote}.push`])) ?? "").split("\n").filter(Boolean);
		if (lines.some((l) => l.replace(/^\+/, "").split(":")[0] === `refs/heads/${branch}`)) await must(main, ["config", "--unset-all", `remote.${split.remote}.push`, `^\\+?refs/heads/${branch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`]);
		await must(main, ["config", "--add", `remote.${split.remote}.push`, `refs/heads/${branch}:refs/heads/${remoteBranch}`]);
		await must(main, ["config", `branch.${branch}.pushRemote`, split.remote]);
		await must(main, ["config", `branch.${branch}.rebase`, "true"]);
		await must(main, ["branch", "--set-upstream-to", `origin/${trunk}`, branch]);
	} else await must(main, ["branch", "--set-upstream-to", `origin/${remoteBranch}`, branch]);
}

// ---- making an effort

/** A uuid v7 (the ids kb docs use). */
export function uuid7(now = Date.now()): string {
	const b = randomBytes(16);
	b.writeUIntBE(now, 0, 6);
	b[6] = (b[6]! & 0x0f) | 0x70;
	b[8] = (b[8]! & 0x3f) | 0x80;
	const h = b.toString("hex");
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** A `roots:` block with one more line, kept sorted among the `efforts/` lines (after the last root when there are none). */
export function addRootsLine(config: string, line: string): string {
	const lines = config.replace(/\n*$/, "").split("\n").filter((l, _, all) => l !== "" || all.length > 1);
	if (lines.length === 1 && lines[0] === "") lines.pop();
	const start = lines.findIndex((l) => l === "roots:");
	if (start < 0) return `${lines.length ? `${lines.join("\n")}\n` : ""}roots:\n  - ${line}\n`;
	let end = start + 1;
	while (end < lines.length && /^ {2}- /.test(lines[end]!)) end++;
	const item = `  - ${line}`;
	if (lines.slice(start + 1, end).includes(item)) return `${lines.join("\n")}\n`;
	let at = end;
	let first = -1;
	for (let i = start + 1; i < end; i++) if (lines[i]!.startsWith("  - efforts/")) first = first < 0 ? i : first;
	if (first >= 0 && line.startsWith("efforts/")) {
		at = first;
		while (at < end && lines[at]!.startsWith("  - efforts/") && lines[at]! < item) at++;
	}
	lines.splice(at, 0, item);
	return `${lines.join("\n")}\n`;
}

/** A `roots:` block without a line (and without `roots:` when it was the last). */
export function dropRootsLine(config: string, line: string): string {
	const lines = config.replace(/\n*$/, "").split("\n");
	const start = lines.findIndex((l) => l === "roots:");
	if (start < 0) return `${lines.join("\n")}\n`;
	const kept = lines.filter((l, i) => !(i > start && l === `  - ${line}`));
	if (kept[start + 1] === undefined || !/^ {2}- /.test(kept[start + 1]!)) kept.splice(start, 1);
	return `${kept.join("\n")}\n`;
}

/** The effort root's text, of katy's kind (with `meta.iteration` when it is given). */
export function effortDoc(e: { id: string; name: string; pilot: string; branch: string; gist: string; iteration?: number }): string {
	return `---\nkind: katy:effort\nid: ${e.id}\nname: ${e.name}\ngist: ${JSON.stringify(e.gist)}\nmeta:\n  pilot: ${e.pilot}\n  branch: ${e.branch}\n${e.iteration ? `  iteration: ${e.iteration}\n` : ""}---\n\n# ${e.name[0]!.toUpperCase()}${e.name.slice(1).replace(/-/g, " ")}\n`;
}

/** An effort doc with one meta key set (added after `meta:`'s last scalar key when absent), or removed with `null`. */
export function setMeta(text: string, key: string, value: string | null): string {
	const t = text.replace(/\r\n/g, "\n");
	const end = t.indexOf("\n---", 4);
	if (!t.startsWith("---\n") || end < 0) throw new Error("not a doc with front matter");
	const fm = t.slice(4, end).split("\n");
	const rest = t.slice(end);
	const at = fm.findIndex((l) => l.startsWith(`  ${key}:`));
	if (value === null) {
		if (at >= 0) fm.splice(at, 1);
	} else if (at >= 0) fm[at] = `  ${key}: ${value}`;
	else {
		let m = fm.findIndex((l) => l === "meta:");
		if (m < 0) {
			const links = fm.findIndex((l) => l === "links:");
			m = links < 0 ? fm.length : links;
			fm.splice(m, 0, "meta:");
		}
		let i = m + 1;
		while (i < fm.length && /^ {2}\S/.test(fm[i]!)) {
			i++;
			while (i < fm.length && /^ {4}/.test(fm[i]!)) i++;
		}
		fm.splice(i, 0, `  ${key}: ${value}`);
	}
	return `---\n${fm.join("\n")}${rest}`;
}

/**
 * A commit on `base` that writes and deletes files and edits `.nosedive/config.yaml`, built with plumbing in a temporary
 * index: no checkout, index or ref of the hero touched.
 */
export async function bookkeepingCommit(main: string, base: string, o: { files?: Map<string, string>; remove?: string[]; config?: (config: string) => string; message: string; env?: Record<string, string> }): Promise<string> {
	const dir = mkdtempSync(join(tmpdir(), "katy-effort-"));
	try {
		const env = { ...o.env, GIT_INDEX_FILE: join(dir, "index") };
		await must(main, ["read-tree", base], undefined, env);
		const all = new Map(o.files);
		if (o.config) all.set(".nosedive/config.yaml", o.config(`${(await out1(main, ["show", `${base}:.nosedive/config.yaml`])) ?? ""}\n`));
		for (const path of o.remove ?? []) await must(main, ["rm", "-q", "-r", "--cached", "--ignore-unmatch", "--", path], undefined, env);
		for (const [path, text] of all) {
			const blob = await must(main, ["hash-object", "-w", "--stdin"], text);
			await must(main, ["update-index", "--add", "--cacheinfo", `100644,${blob},${path}`], undefined, env);
		}
		const tree = await must(main, ["write-tree"], undefined, env);
		return await must(main, ["commit-tree", tree, "-p", base, "-F", "-"], o.message, o.env);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

export type Created = { effort: string; branch: string; iteration: number | null; iterationBranch: string | null; local: string; base: string; split: boolean; pushed: boolean; commit: string; path: string; pilot: string };

/**
 * Makes an effort: its root (`efforts/<name>/<id>.md`, of kind `katy:effort`, `meta.iteration: 1`) and its sorted
 * `roots:` line in one bookkeeping commit built with plumbing on its branch's base, its first iteration branch
 * `<branch>.1` at that commit, and a local branch named after the effort recording to `<branch>.1`, where its work lands.
 * `branch` defaults to `nosedive/effort/<name>`: a new branch starts at the trunk's tip (or `from`'s effort's tip) and is
 * pushed (a create, never forced); an existing origin branch is built on and not pushed (the pilot pushes it, or the
 * first iteration's end brings the root there). `<branch>.1` is pushed as a create, never forced. Never switches to
 * it, never touches the trunk. `iterations: false` makes one on its one branch, with no `meta.iteration`, as before
 * katy-rpc 1.26.25 (what an older katy made, kept for tests of such efforts).
 */
export async function createEffort(o: EffortOpts, name: string, opts: { branch?: string | null; pilot?: string | null; from?: string | null; iterations?: boolean } = {}): Promise<Created> {
	const bad = effortName(name);
	if (bad) throw new Error(bad);
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(o.main);
	const pilot = opts.pilot?.trim() || o.pilot;
	const remoteBranch = opts.branch?.trim() || `nosedive/effort/${name}`;
	if (remoteBranch === trunk) throw new Error(`${trunk} is the trunk: an effort's branch is one its PR comes from`);
	if ((await git(o.main, ["check-ref-format", "--branch", remoteBranch])).code !== 0) throw new Error(`"${remoteBranch}" isn't a branch name`);
	if (DIVE_BRANCH.test(remoteBranch)) throw new Error(`"${remoteBranch}" is a dive branch's shape`);
	const efforts = await readEfforts(o);
	const same = efforts.find((e) => e.name === name);
	if (same) throw new Error(`there's already an effort named ${name} (branch ${same.branch})`);
	const held = efforts.find((e) => e.branch === remoteBranch);
	if (held) throw new Error(`the effort ${held.name} already has the branch ${remoteBranch}`);
	// An iteration branch is `<branch>.<n>`: a new effort's branch may be neither another effort's iteration branch nor
	// one whose iteration branches another effort's branch would be.
	const clash = efforts.find((e) => iterationIn(e, remoteBranch) !== null || iterationIn({ branch: remoteBranch }, e.branch) !== null);
	if (clash) throw new Error(`"${remoteBranch}" clashes with the effort ${clash.name}'s branch ${clash.branch}: one would be the other's iteration branch (<branch>.<n>); pick another branch`);
	const from = opts.from?.trim() ? efforts.find((e) => e.name === opts.from!.trim()) : null;
	if (opts.from?.trim() && !from) throw new Error(`no effort named ${opts.from} to start from`);
	if (await out1(o.main, ["rev-parse", "-q", "--verify", `refs/heads/${name}`])) throw new Error(`a local branch named ${name} already exists`);
	const iteration = opts.iterations === false ? null : 1;
	const iterationBranch = iteration ? workBranchOf({ branch: remoteBranch, iteration }) : null;
	if (iterationBranch && (await git(o.main, ["check-ref-format", "--branch", iterationBranch])).code !== 0) throw new Error(`"${iterationBranch}" isn't a branch name`);
	await must(o.main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`]);
	const exists = (await git(o.main, ["ls-remote", "--exit-code", remote, `refs/heads/${remoteBranch}`])).code === 0;
	if (exists && from) throw new Error(`${remoteBranch} already exists on ${remote}: --from starts a new branch only`);
	if (iterationBranch && (await git(o.main, ["ls-remote", "--exit-code", remote, `refs/heads/${iterationBranch}`])).code === 0) throw new Error(`${iterationBranch} already exists on ${remote}: an effort's first iteration starts a new branch`);
	const baseBranch = exists ? remoteBranch : from ? from.branch : trunk;
	if (baseBranch !== trunk) await must(o.main, ["fetch", "-q", remote, `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`]);
	const base = await must(o.main, ["rev-parse", "--verify", `refs/remotes/origin/${baseBranch}^{commit}`]);
	const id = uuid7();
	const path = `efforts/${name}/${id}.md`;
	const commit = await bookkeepingCommit(o.main, base, { files: new Map([[path, effortDoc({ id, name, pilot, branch: remoteBranch, gist: `The ${name} effort: say what it is for`, ...(iteration ? { iteration } : {}) })]]), config: (c) => addRootsLine(c, path), message: `feat(${name}): mint the ${name} effort\n` });
	const head = await headBranch(o.main);
	const split = head && head !== trunk ? await isSplit(o.main, head) : null;
	// Both plain creates in one atomic push (the effort's branch only when it is new): never forced.
	const branches = [...(exists ? [] : [remoteBranch]), ...(iterationBranch ? [iterationBranch] : [])];
	if (branches.length) {
		const push = await git(o.main, ["push", "-q", "--atomic", remote, ...branches.map((b) => `${commit}:refs/heads/${b}`)]);
		if (push.code !== 0) throw new Error(`couldn't push ${branches.join(" and ")}: ${push.stderr.trim().split("\n").pop()}`);
		await must(o.main, ["fetch", "-q", remote, ...branches.map((b) => `+refs/heads/${b}:refs/remotes/origin/${b}`)]);
	}
	await must(o.main, ["branch", "--no-track", name, commit]);
	await setRecordTarget(o.main, name, iterationBranch ?? remoteBranch, split);
	return { effort: name, branch: remoteBranch, iteration, iterationBranch, local: name, base, split: !!split, pushed: !exists, commit, path, pilot };
}

// ---- switching

/** Where katy records the effort it last switched to (null for the hero mode), machine-local: apps and the rpc's `effort` event read it. */
export const markerFile = (main: string) => join(main, ".nosedive", "local", "katy", "effort.json");
export type Marker = { effort: string | null; branch: string | null; at: string };
export function readMarker(main: string): Marker | null {
	try {
		const v = JSON.parse(read(markerFile(main)) ?? "") as Partial<Marker>;
		// The hero mode is null; an older app or katy may have written `main` (or `hero`) for it.
		return v && typeof v === "object" && "effort" in v ? { effort: typeof v.effort === "string" && !isHeroMode(v.effort) ? v.effort : null, branch: typeof v.branch === "string" ? v.branch : null, at: String(v.at ?? "") } : null;
	} catch {
		return null;
	}
}
export const writeMarker = (main: string, effort: string | null, branch: string | null) => {
	mkdirSync(dirname(markerFile(main)), { recursive: true });
	writeFileSync(markerFile(main), `${JSON.stringify({ effort, branch, at: new Date().toISOString() }, null, 2)}\n`);
};

export type Switched = { from: string | null; to: string | null; branch: string; switched: boolean; forwarded?: number; diverged?: { ahead: number; behind: number }; behind?: { count: number; why: string }; iteration?: Aligned };

/** How a switch put an iterating effort's local branch on its current iteration branch: its upstream repointed there, and its tip moved onto it (the old iteration's work is compacted onto the effort's branch, which the new one starts from). */
export type Aligned = { branch: string; repointed: boolean; reset?: { from: string; to: string } };

/** The trailer an iteration's end writes on its bump commit: `<branch>.<n> <tip>`, the iteration branch and the tip it compacted. */
export const ITERATION_ENDED = "Iteration-Ended";

/** The subject of the bump commit an iteration's end writes: `feat(<name>): iteration <n+1>: work lands on <branch>.<n+1>`. */
export const BUMP_SUBJECT = /^feat\([^)]*\): iteration [1-9][0-9]*: work lands on \S+$/;

/**
 * The ended iterations' tips, by iteration branch, as the review branch's bump commits record them (`rev`, origin's
 * branch by default): the `Iteration-Ended` trailer of first-parent commits whose subject is a bump's, newest first wins.
 */
export async function endedTips(main: string, e: Pick<Effort, "branch">, rev = `refs/remotes/origin/${e.branch}`): Promise<Map<string, string>> {
	const log = (await git(main, ["log", "--first-parent", `--format=%x01%s%x00%(trailers:key=${ITERATION_ENDED},valueonly)`, rev])).stdout;
	const out = new Map<string, string>();
	for (const chunk of log.split("\x01")) {
		const [subject, trailers = ""] = chunk.split("\0");
		if (!subject || !BUMP_SUBJECT.test(subject.trim())) continue;
		for (const line of trailers.split("\n")) {
			const m = line.trim().match(/^(\S+) ([0-9a-f]{40,64})$/);
			if (m && iterationIn(e, m[1]) !== null && !out.has(m[1]!)) out.set(m[1]!, m[2]!);
		}
	}
	return out;
}

/** What a switch does to put an iterating effort's local branch on its current iteration branch, planned before anything moves. */
type AlignPlan = { want: string; tip: string; reset: boolean } | null;

/**
 * Plans putting an iterating effort's local branch on its current iteration branch (`<branch>.<n>`, fetched already) when
 * it records elsewhere: its upstream repointed, and, when it isn't behind the iteration branch, its tip moved there, but
 * only when every commit on it is inside an ended iteration's tip as the review branch records it (compacted onto the
 * effort's branch, which the new iteration starts from): never strands a commit. Throws, with nothing moved, otherwise.
 * Null for an effort with no iteration, or a branch already there.
 */
export async function planAlign(main: string, local: string, e: Effort): Promise<AlignPlan> {
	if (!e.iteration) return null;
	const want = workBranchOf(e);
	const target = branchOfRef((await recordTargets(main)).get(local));
	if (target === want) return null;
	const tip = await out1(main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${want}^{commit}`]);
	if (!tip) throw new Error(`${want}, ${e.name}'s iteration ${e.iteration} branch, isn't on origin: run katy:iterate --start, or push it; nothing moved`);
	const old = await must(main, ["rev-parse", `refs/heads/${local}`]);
	if ((await git(main, ["merge-base", "--is-ancestor", old, tip])).code === 0) return { want, tip, reset: false };
	const ended = target ? (await endedTips(main, e)).get(target) : undefined;
	if (!ended || (await git(main, ["merge-base", "--is-ancestor", old, ended])).code !== 0) {
		const ahead = await out1(main, ["rev-list", "--count", old, `^${tip}`, ...(ended ? [`^${ended}`] : [])]);
		throw new Error(`the local branch ${local} holds ${ahead ?? "some"} commit(s) that neither ${want} nor ${target ? `${target}'s ended tip` : "an ended iteration"} has: rebase them onto origin/${want} (or push them where they belong) first; nothing moved`);
	}
	return { want, tip, reset: true };
}

/** Applies a planned alignment to the local branch (checked out: `git reset --keep`, else its ref), then its upstream. */
export async function applyAlign(main: string, local: string, e: Effort, plan: AlignPlan, checkedOut: boolean): Promise<Aligned | null> {
	if (!plan) return null;
	const old = await must(main, ["rev-parse", `refs/heads/${local}`]);
	if (plan.reset && old !== plan.tip) {
		if (checkedOut) {
			const r = await git(main, ["reset", "-q", "--keep", plan.tip]);
			if (r.code !== 0) throw new Error(`couldn't move ${local} onto ${plan.want}: ${r.stderr.trim().split("\n").pop() ?? "git reset --keep failed"}`);
		} else await must(main, ["update-ref", "-m", `katy: ${e.name} is on iteration ${e.iteration}`, `refs/heads/${local}`, plan.tip, old]);
	}
	await setRecordTarget(main, local, plan.want, await isSplit(main, local));
	return { branch: plan.want, repointed: true, ...(plan.reset && old !== plan.tip ? { reset: { from: old, to: plan.tip } } : {}) };
}

/** A switch git refused before moving anything: untracked files the target would overwrite (code `untracked`). */
export class SwitchBlocked extends Error {
	readonly code: string;
	readonly files: string[];
	constructor(message: string, code: string, files: string[] = []) {
		super(message);
		this.code = code;
		this.files = files;
	}
}

/** The files git names as "would be overwritten" in a refused checkout or merge, at most 20. */
export function overwritten(stderr: string): string[] {
	const at = stderr.search(/would be overwritten by (?:checkout|merge)/);
	if (at < 0) return [];
	return stderr.slice(at).split("\n").slice(1).filter((l) => /^\s+\S/.test(l)).map((l) => l.trim()).slice(0, 20);
}

// ---- the switch in flight (goal katy-effort-switchover)

/** Where a switch in flight is recorded, machine-local: one at a time per hero, and the watcher keeps quiet meanwhile. */
/** What the switch lock's record names while a state save migrates brains under it (`takeBrainLock`): no switch. */
export const BRAIN_MIGRATION = "the brains' migration";
/** Why a switch is refused while the lock is held: a switch under way, or a save's brain migration for a moment. */
export const heldText = (held: Pick<Switching, "to" | "since">) => (held.to === BRAIN_MIGRATION ? `a state save is moving brains (since ${held.since}): ask again in a moment` : `a switch to ${held.to} is under way (since ${held.since}): wait for it to finish`);

export const switchingFile = (main: string) => join(main, ".nosedive", "local", "katy", "switching.json");
export type Switching = { pid: number; to: string; since: string; thread?: string; fromBranch?: string | null; fromHead?: string | null; fromEffort?: string | null };

const pidAlive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
};

/** The switch in flight, or null: none recorded, or its process is gone (a stale record). */
export function readSwitching(main: string): Switching | null {
	return liveSwitching(read(switchingFile(main)));
}

/**
 * How long a switch may be in flight before its record counts as stale whatever its pid says (a pid reused after a
 * reboot): well past a switch's worst case under its git deadlines, and past brij's own wait.
 */
export const SWITCH_MAX_MS = 30 * 60_000;

/** A switching record's text as the switch in flight, or null: none, unreadable, its process gone, or too old. */
function liveSwitching(text: string | null): Switching | null {
	try {
		const v = JSON.parse(text ?? "") as Switching;
		const since = Date.parse(v.since);
		if (!Number.isFinite(since) || Date.now() - since > SWITCH_MAX_MS) return null;
		return Number.isInteger(v.pid) && v.pid > 0 && pidAlive(v.pid) ? v : null;
	} catch {
		return null;
	}
}

/** Writes `text` to a fresh temp file beside `file`: every switching record is whole before any reader can see it. */
function staged(file: string, text: string): string {
	const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	writeFileSync(tmp, text, { flag: "wx" });
	return tmp;
}

/**
 * Records a switch to `to` in flight, or throws (code `switching`) naming the one already running. Atomic across
 * processes (a shell's effort-switch and katy:rpc's): the record is written whole to a temp file and hard-linked into
 * place, which fails when one exists. A stale record (its process gone, or unreadable) is moved aside and checked: only
 * the stale one is removed, a fresh one someone else took meanwhile is put back. Returns the release (idempotent): it
 * removes the record only while it is still this one.
 */
export function takeSwitching(main: string, to: string, from: { fromBranch?: string | null; fromHead?: string | null; fromEffort?: string | null } = {}): { release: () => void; record: (thread: string) => void; ours: () => boolean } {
	const mine: Switching = { pid: process.pid, to, since: new Date().toISOString(), ...from };
	const file = switchingFile(main);
	mkdirSync(dirname(file), { recursive: true });
	const busy = (held: Pick<Switching, "to" | "since">) => Object.assign(new Error(heldText(held)), { code: "switching" });
	for (let attempt = 0; ; attempt++) {
		const tmp = staged(file, `${JSON.stringify(mine)}\n`);
		try {
			linkSync(tmp, file);
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		} finally {
			rmSync(tmp, { force: true });
		}
		const seen = read(file);
		const held = liveSwitching(seen);
		if (held) throw busy(held);
		if (attempt >= 3) throw busy({ to: "another effort", since: "just now" });
		// Stale: move it aside, then make sure what moved was that stale record and not one just taken.
		const aside = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.stale`;
		try {
			renameSync(file, aside);
		} catch {
			continue;
		}
		const moved = read(aside);
		if (moved !== seen) {
			try {
				linkSync(aside, file);
			} catch {}
		}
		rmSync(aside, { force: true });
	}
	const ours = () => {
		try {
			const v = JSON.parse(read(file) ?? "") as Switching;
			return v.pid === mine.pid && v.since === mine.since && v.to === mine.to;
		} catch {
			return false;
		}
	};
	let thread: string | undefined;
	return {
		release: () => {
			if (ours()) rmSync(file, { force: true });
		},
		record: (t) => {
			thread = t;
			if (ours()) renameSync(staged(file, `${JSON.stringify({ ...mine, thread })}\n`), file);
		},
		ours,
	};
}

/** Throws (code `switching`) while a switch is in flight, unless `held` says the caller is that switch. */
export function assertNotSwitching(main: string, held = false) {
	if (held) return;
	const s = readSwitching(main);
	if (s) throw Object.assign(new Error(heldText(s)), { code: "switching" });
}

/**
 * Switches the main checkout to an effort's branch, or with `hero` (or its old name `main`) to the trunk (hero mode): refuses, naming why, when
 * the checkout can't move (uncommitted changes, a merge or rebase in progress, a dive on deck), when the effort isn't
 * this pilot's, or is unknown, or when the local branch named like the effort records elsewhere and holds commits its
 * record target lacks (repointing it would strand them). Makes the local branch when only origin has it, `git switch`es,
 * and records the marker (the rpc's `effort` event).
 */
export async function switchEffort(o: EffortOpts, name: string, opts: { mark?: boolean; forward?: boolean; held?: boolean; fetched?: boolean } = {}): Promise<Switched> {
	assertNotSwitching(o.main, opts.held);
	const mark = opts.mark ?? true;
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(o.main);
	const efforts = await readEfforts(o);
	const effort = isHeroMode(name) ? null : efforts.find((e) => e.name === name);
	if (!isHeroMode(name)) {
		const bad = effortName(name);
		if (bad) throw new Error(bad);
		if (!effort) throw new Error(`no effort named ${name} (katy:efforts lists them; katy:effort --new ${name} makes it)`);
		if (effort.pilot !== o.pilot) throw new Error(`can't switch to ${name}: it's ${effort.pilot}'s this week (a handover changes the effort's pilot)`);
	}
	const mode = await modeOf(o, efforts);
	const from = mode.mode === "effort" ? mode.effort.name : null;
	const to = effort ? effort.name : null;
	let branch: string | null;
	if (effort) branch = await localBranchOf(o.main, effort);
	else branch = (await out1(o.main, ["rev-parse", "-q", "--verify", `refs/heads/${trunk}`])) ? trunk : null;
	// An iterating effort's local branch records to its current iteration branch: it is fetched first.
	if (effort?.iteration && !opts.fetched) await git(o.main, ["fetch", "-q", remote, `+refs/heads/${workBranchOf(effort)}:refs/remotes/origin/${workBranchOf(effort)}`]);
	if (branch && (await headBranch(o.main)) === branch) {
		// Already there: fast-forward only a checkout free to move; otherwise say how far behind it stays, and why.
		const iteration = effort ? await applyAlign(o.main, branch, effort, await planAlign(o.main, branch, effort), true) : null;
		const ahead = opts.forward ? await forward(o.main, branch, await canMove(o.main)) : {};
		if (mark) writeMarker(o.main, to, branch);
		return { from, to, branch, switched: false, ...ahead, ...(iteration ? { iteration } : {}) };
	}
	const why = await canMove(o.main);
	if (why) throw new Error(`can't switch to ${name}: ${why}`);
	// A branch strictly behind its upstream moves its ref first (never HEAD's), so the one checkout below lands on the
	// tip, and git refuses it whole, before anything moves, when untracked files are in the way.
	// A branch checked out in another worktree is that worktree's: never moved from here, its ref included.
	if (branch) {
		const list = (await git(o.main, ["worktree", "list", "--porcelain"])).stdout.split("\n\n");
		const other = list.map((block) => ({ path: block.match(/^worktree (.+)$/m)?.[1], branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] })).find((w) => w.branch === branch && w.path && w.path !== o.main && resolvePath(w.path) !== resolvePath(o.main));
		if (other) throw Object.assign(new Error(`can't switch to ${name}: \`${branch}\` is checked out in the worktree ${other.path}; switch that worktree off it first`), { code: "worktree" });
	}
	// Planned (and refused, with nothing moved) before the switch; applied once the checkout is on the branch.
	const align = branch && effort ? await planAlign(o.main, branch, effort) : null;
	let ahead: Awaited<ReturnType<typeof forwardRef>> = {};
	// A branch the switch puts on another iteration isn't fast-forwarded to its old upstream: the forward after the switch,
	// against the current iteration branch, covers it.
	if (branch && opts.forward && !align) ahead = await forwardRef(o.main, branch);
	let made: { local: string; oldSha: string | null; oldConfig: string[]; oldPush: string[] } | null = null;
	if (!branch) {
		// An iterating effort's local branch is made from its current iteration branch, and records to it.
		const remoteBranch = effort ? workBranchOf(effort) : trunk;
		// The switchover fetched already, under its network deadline (`fetched`): never an unbounded fetch here.
		if (!opts.fetched) await git(o.main, ["fetch", "-q", remote, `+refs/heads/${remoteBranch}:refs/remotes/origin/${remoteBranch}`]);
		if (!(await out1(o.main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${remoteBranch}`]))) throw new Error(`${remoteBranch} isn't on ${remote}: push it first`);
		const local = effort ? effort.name : trunk;
		// What a refused switch puts back: the branch as it was (or none), and its branch.<local>.* config.
		const oldSha = await out1(o.main, ["rev-parse", "-q", "--verify", `refs/heads/${local}`]);
		const oldConfig = ((await out1(o.main, ["config", "--local", "--get-regexp", `^branch\\.${local.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`])) ?? "").split("\n").filter(Boolean);
		const oldPush = ((await out1(o.main, ["config", "--local", "--get-regexp", "^remote\\..*\\.push$"])) ?? "").split("\n").filter(Boolean);
		made = { local, oldSha, oldConfig, oldPush };
		if (oldSha) {
			// A branch of that name recording elsewhere: repoint it only when nothing on it would be stranded.
			const target = branchOfRef((await recordTargets(o.main)).get(local));
			const ahead = target ? Number((await out1(o.main, ["rev-list", "--count", local, `^refs/remotes/origin/${target}`])) ?? "0") : Number((await out1(o.main, ["rev-list", "--count", local, `^refs/remotes/origin/${remoteBranch}`])) ?? "0");
			if (ahead > 0) throw new Error(`the local branch ${local} records to ${target ?? "nothing"} and holds ${ahead} commit${ahead === 1 ? "" : "s"} it lacks: push or move them before it can record to ${remoteBranch}`);
			if ((await git(o.main, ["merge-base", "--is-ancestor", local, `refs/remotes/origin/${remoteBranch}`])).code !== 0) throw new Error(`the local branch ${local} doesn't record to ${remoteBranch} and isn't behind it: repoint it or rename it first`);
			await must(o.main, ["branch", "-f", local, `refs/remotes/origin/${remoteBranch}`]);
		} else await must(o.main, ["branch", "--no-track", local, `refs/remotes/origin/${remoteBranch}`]);
		const head = await headBranch(o.main);
		await setRecordTarget(o.main, local, remoteBranch, effort && head && head !== trunk ? await isSplit(o.main, head) : null);
		branch = local;
	}
	const moved = await git(o.main, ["switch", "-q", branch]);
	if (moved.code !== 0 && ahead.forwarded && ahead.from && ahead.to) {
		// Refused: the branch's ref goes back where it was too, so "nothing moved" holds (only if nothing else moved it).
		await git(o.main, ["update-ref", "-m", "katy: the effort switch was refused", `refs/heads/${branch}`, ahead.from, ahead.to]);
	}
	if (moved.code !== 0 && made) {
		// Refused after making or repointing the local branch: put the branch and its config back as they were.
		const now = await out1(o.main, ["rev-parse", "-q", "--verify", `refs/heads/${made.local}`]);
		if (now) await git(o.main, made.oldSha ? ["update-ref", "-m", "katy: the effort switch was refused", `refs/heads/${made.local}`, made.oldSha, now] : ["update-ref", "-d", `refs/heads/${made.local}`, now]);
		await git(o.main, ["config", "--local", "--remove-section", `branch.${made.local}`]);
		for (const line of made.oldConfig) {
			const at = line.indexOf(" ");
			await git(o.main, ["config", "--local", "--add", at < 0 ? line : line.slice(0, at), at < 0 ? "" : line.slice(at + 1)]);
		}
		// A split home's push refspecs (setRecordTarget adds one for the branch, maybe dropping an old one): as they were.
		const nowPush = ((await out1(o.main, ["config", "--local", "--get-regexp", "^remote\\..*\\.push$"])) ?? "").split("\n").filter(Boolean);
		if (nowPush.join("\n") !== made.oldPush.join("\n")) {
			const keys = new Set([...nowPush, ...made.oldPush].map((l) => l.split(" ")[0]!));
			for (const key of keys) await git(o.main, ["config", "--local", "--unset-all", key]);
			for (const line of made.oldPush) {
				const at = line.indexOf(" ");
				await git(o.main, ["config", "--local", "--add", line.slice(0, at), line.slice(at + 1)]);
			}
		}
	}
	if (moved.code !== 0) {
		const files = overwritten(moved.stderr);
		if (files.length) throw new SwitchBlocked(`can't switch to ${name}: untracked files here would be overwritten by \`${branch}\``, "untracked", files);
		throw new Error(`can't switch to ${name}: git switch ${branch}: ${moved.stderr.trim().split("\n").filter(Boolean).pop() ?? `exit ${moved.code}`}`);
	}
	let iteration: Aligned | null = null;
	if (align && effort) {
		try {
			iteration = await applyAlign(o.main, branch, effort, align, true);
		} catch (error) {
			throw new Error(`switched the checkout to ${branch}, but couldn't put it on ${align.want}: ${(error as Error).message}. ${branch}'s tip and upstream are as they were`);
		}
		if (opts.forward) Object.assign(ahead, await forward(o.main, branch, await canMove(o.main)));
	}
	if (mark) writeMarker(o.main, to, branch);
	const { from: _f, to: _t, ...forwarded } = ahead;
	return { from, to, branch, switched: true, ...forwarded, ...(iteration ? { iteration } : {}) };
}

/** How `branch` stands against its upstream: null when it has none (or is a split home, whose upstream is the trunk). */
async function against(main: string, branch: string): Promise<{ ahead: number; behind: number; upstream: string } | null> {
	if (await isSplit(main, branch)) return null;
	const upstream = await out1(main, ["rev-parse", "--symbolic-full-name", `${branch}@{upstream}`]);
	const counts = upstream ? await out1(main, ["rev-list", "--left-right", "--count", `refs/heads/${branch}...${upstream}`]) : null;
	if (!upstream || !counts) return null;
	const [ahead, behind] = counts.split(/\s+/).map(Number) as [number, number];
	return { ahead, behind, upstream };
}

/**
 * Fast-forwards a branch that isn't checked out to its upstream when strictly behind: its ref only (`update-ref` with
 * the old value, so a concurrent change fails it), never a diverged one (then it says by how much).
 */
async function forwardRef(main: string, branch: string): Promise<{ forwarded?: number; diverged?: { ahead: number; behind: number }; from?: string; to?: string }> {
	const a = await against(main, branch);
	if (!a || !a.behind) return {};
	if (a.ahead) return { diverged: { ahead: a.ahead, behind: a.behind } };
	const old = await must(main, ["rev-parse", `refs/heads/${branch}`]);
	const tip = await must(main, ["rev-parse", a.upstream]);
	await must(main, ["update-ref", "-m", "katy: fast-forward before the effort switch", `refs/heads/${branch}`, tip, old]);
	return { forwarded: a.behind, from: old, to: tip };
}

/**
 * Fast-forwards the checked-out branch to its upstream when strictly behind (never when it has commits of its own: then
 * it says by how much they diverged). `blocked` (why the checkout can't move) or a merge git refuses (untracked files in
 * the way) leaves it where it is, behind, saying why.
 */
async function forward(main: string, branch: string, blocked: string | null = null): Promise<{ forwarded?: number; diverged?: { ahead: number; behind: number }; behind?: { count: number; why: string } }> {
	const a = await against(main, branch);
	if (!a || !a.behind) return {};
	if (a.ahead) return { diverged: { ahead: a.ahead, behind: a.behind } };
	if (blocked) {
		const files = /uncommitted/.test(blocked) ? (await git(main, ["status", "--porcelain", "--untracked-files=no"])).stdout.split("\n").filter(Boolean).map((l) => l.slice(3)).slice(0, 20) : [];
		return { behind: { count: a.behind, why: files.length ? `uncommitted changes in ${files.map((f) => `\`${f}\``).join(", ")}` : blocked.replace(/^\S+ (?:has|is) /, "") } };
	}
	const merged = await git(main, ["merge", "-q", "--ff-only", a.upstream]);
	if (merged.code !== 0) {
		const files = overwritten(merged.stderr);
		return { behind: { count: a.behind, why: files.length ? `untracked files would be overwritten: ${files.map((f) => `\`${f}\``).join(", ")}` : merged.stderr.trim().split("\n").filter(Boolean).pop() ?? "git merge --ff-only failed" } };
	}
	return { forwarded: a.behind };
}

// ---- handover and retiring

/** A dash's `meta.efforts` map: effort name to pilot. */
export function dashEfforts(text: string): Map<string, string> {
	const fm = frontOf(text);
	const block = fm.match(/^ {2}efforts:\s*\n((?: {4}\S[^\n]*\n?)*)/m)?.[1] ?? "";
	const out = new Map<string, string>();
	for (const m of block.matchAll(/^ {4}([a-z0-9][a-z0-9-]*):\s*(\S+)\s*$/gm)) out.set(m[1]!, unq(m[2]!));
	return out;
}

/** A kb doc by id, `kb/`-relative name or path, in the main checkout. */
export function findDoc(main: string, quid: string): { path: string; text: string } | null {
	const candidates = [quid, join("kb", quid), join("kb", `${quid}.md`)];
	for (const c of candidates) {
		const text = read(join(main, c));
		if (text !== null && c.endsWith(".md")) return { path: c, text };
	}
	// A name: the doc in kb/ whose front matter names it.
	try {
		for (const f of readdirSync(join(main, "kb"))) {
			if (!f.endsWith(".md")) continue;
			const text = read(join(main, "kb", f));
			if (text && new RegExp(`^name: ["']?${quid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']?$`, "m").test(frontOf(text))) return { path: join("kb", f), text };
		}
	} catch {}
	return null;
}

export type Assigned = { effort: string; branch: string; from: string; to: string; commit: string | null; command: string | null; skipped?: string };

/**
 * Applies a dash's `meta.efforts` (effort name to pilot): for each effort whose pilot differs, one bookkeeping commit on
 * its branch's tip on origin changing only `meta.pilot`, and the plain push (never forced) that publishes it, for katy
 * to run. Pushes nothing itself; `dryRun` builds no commit.
 */
export async function assignEfforts(o: EffortOpts, dash: string, dryRun = false): Promise<{ dash: string; assigned: Assigned[] }> {
	const doc = findDoc(o.main, dash);
	if (!doc) throw new Error(`no doc ${dash} in ${o.main}`);
	const map = dashEfforts(doc.text);
	if (!map.size) throw new Error(`${doc.path} has no meta.efforts (effort: pilot) to assign`);
	const remote = o.remote ?? "origin";
	const efforts = await readEfforts(o);
	const assigned: Assigned[] = [];
	for (const [name, pilot] of map) {
		const e = efforts.find((x) => x.name === name);
		if (!e) {
			assigned.push({ effort: name, branch: "", from: "", to: pilot, commit: null, command: null, skipped: "no effort of that name" });
			continue;
		}
		if (e.pilot === pilot) continue;
		const row: Assigned = { effort: name, branch: e.branch, from: e.pilot, to: pilot, commit: null, command: null };
		if (!dryRun) {
			const f = await git(o.main, ["fetch", "-q", remote, `+refs/heads/${e.branch}:refs/remotes/origin/${e.branch}`]);
			const tip = f.code === 0 ? await out1(o.main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${e.branch}^{commit}`]) : null;
			const text = tip ? await out1(o.main, ["show", `${tip}:${e.path}`]) : null;
			if (!tip || text === null) {
				assigned.push({ ...row, skipped: `${e.branch} on ${remote} has no ${e.path}` });
				continue;
			}
			row.commit = await bookkeepingCommit(o.main, tip, { files: new Map([[e.path, `${setMeta(text, "pilot", pilot).replace(/\n*$/, "")}\n`]]), message: `feat(${name}): hand the ${name} effort to ${pilot}\n` });
			row.command = `git -C ${o.main} push ${remote} ${row.commit}:refs/heads/${e.branch}`;
		}
		assigned.push(row);
	}
	return { dash: doc.path, assigned };
}

/** An effort's iteration branches on the remote (`<branch>.<n>`), by iteration: what retiring it deletes with its branch. Throws when the remote can't be read. */
export async function iterationBranchesOn(main: string, remote: string, e: Pick<Effort, "branch">): Promise<string[]> {
	const ls = await git(main, ["ls-remote", "--exit-code", "--heads", remote, `refs/heads/${e.branch}.*`]);
	if (ls.code === 2) return [];
	if (ls.code !== 0) throw new KatyError(`can't list ${e.branch}'s iteration branches on ${remote}: ${ls.stderr.trim().split("\n").pop() || `git exit ${ls.code}`}`, 502, "unreachable");
	return ls.stdout.split("\n").map((l) => l.split("\t")[1]?.replace(/^refs\/heads\//, "") ?? "").filter((b) => iterationIn(e, b) !== null).sort((a, b) => iterationIn(e, a)! - iterationIn(e, b)!);
}

/**
 * The iteration branches retiring an effort would delete with work the review branch lacks: one whose tip is neither in
 * `review` (an iteration with nothing new) nor inside its ended tip as the review branch's bump commits record it.
 */
async function unendedWork(main: string, remote: string, e: Pick<Effort, "branch">, branches: string[], review: string): Promise<string[]> {
	if (!branches.length) return [];
	const f = await git(main, ["fetch", "-q", remote, ...branches.map((b) => `+refs/heads/${b}:refs/remotes/origin/${b}`)]);
	if (f.code !== 0) throw new KatyError(`can't fetch ${e.branch}'s iteration branches from ${remote}: ${f.stderr.trim().split("\n").pop() || `git exit ${f.code}`}`, 502, "unreachable");
	const ended = await endedTips(main, e, review);
	const out: string[] = [];
	for (const b of branches) {
		const tip = await must(main, ["rev-parse", `refs/remotes/origin/${b}`]);
		const safe = (await git(main, ["merge-base", "--is-ancestor", tip, review])).code === 0 || (ended.has(b) && (await git(main, ["merge-base", "--is-ancestor", tip, ended.get(b)!])).code === 0);
		if (!safe) out.push(`${b} holds ${(await out1(main, ["rev-list", "--count", tip, `^${review}`, ...(ended.has(b) ? [`^${ended.get(b)}`] : [])])) ?? "some"} commit(s) ${e.branch} lacks (work after its last iteration ended): end that iteration or bring them in before deleting it`);
	}
	return out;
}

export type Retired = { effort: string; branch: string; trunk: string; pr: string | null; commit: string | null; commands: string[]; warnings: string[] };

/** The delete commands for an effort's iteration branches, and warnings (and no delete) for one with work `review` lacks. */
async function iterationDeletes(main: string, remote: string, e: Pick<Effort, "branch">, review: string): Promise<{ commands: string[]; warnings: string[] }> {
	const branches = await iterationBranchesOn(main, remote, e);
	const warnings = await unendedWork(main, remote, e, branches, review);
	const kept = new Set(warnings.map((w) => w.split(" ")[0]!));
	return { commands: branches.filter((b) => !kept.has(b)).map((b) => `git -C ${main} push ${remote} --delete ${b}`), warnings };
}

/**
 * What a retire deletes for a root: its own directory, only when that is `efforts/<name>` exactly; otherwise the root
 * file alone. A root kept elsewhere (a legacy one in `kb/`, or `efforts/<id>.md`) never takes its neighbours with it.
 */
export const rootRemoval = (path: string, name: string): string => (posix.dirname(path) === `efforts/${name}` ? `efforts/${name}` : path);

/**
 * Retires an effort whose PR merged: one bookkeeping commit on the trunk's tip deleting its directory and its `roots:`
 * line, and the commands that publish it and delete its branch, for katy to run under the pilot's prompts. `merged` says
 * whether its PR merged (the PR provider asks); refused otherwise, and when the trunk doesn't hold its root yet.
 */
export async function retireEffort(o: EffortOpts, name: string, merged: { merged: boolean | null; pr: string | null; hint?: string }, dryRun = false): Promise<Retired> {
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(o.main);
	const e = (await readEfforts(o)).find((x) => x.name === name);
	if (!e) throw new Error(`no effort named ${name}`);
	if (merged.merged !== true) throw new Error(`${name}'s PR from ${e.branch} into ${trunk} hasn't merged${merged.hint ? ` (${merged.hint})` : ""}: an effort retires once its PR merges`);
	await must(o.main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`]);
	const base = await must(o.main, ["rev-parse", "--verify", `refs/remotes/origin/${trunk}^{commit}`]);
	const onTrunk = (await effortsAt(o.main, base)).find((x) => x.name === name);
	if (!onTrunk) throw new Error(`${trunk} doesn't hold ${name}'s root yet: bring the merge in (fetch) and retire it after`);
	const commands: string[] = [];
	let commit: string | null = null;
	if (!dryRun) {
		commit = await bookkeepingCommit(o.main, base, { remove: [rootRemoval(onTrunk.path, name)], config: (c) => dropRootsLine(c, onTrunk.path), message: `feat(${name}): retire the ${name} effort, its PR merged\n` });
		commands.push(`git -C ${o.main} push ${remote} ${commit}:refs/heads/${trunk}`);
	}
	commands.push(`git -C ${o.main} push ${remote} --delete ${e.branch}`);
	// The review branch's bump commits name the ended iterations' tips: read from it when origin still has it, else the trunk.
	const reviewFetched = (await git(o.main, ["fetch", "-q", remote, `+refs/heads/${e.branch}:refs/remotes/origin/${e.branch}`])).code === 0;
	const iterations = await iterationDeletes(o.main, remote, e, reviewFetched ? `refs/remotes/origin/${e.branch}` : base);
	commands.push(...iterations.commands);
	const local = await localBranchOf(o.main, e);
	if (local) commands.push(`git -C ${o.main} branch -D ${local}`);
	return { effort: name, branch: e.branch, trunk, pr: merged.pr, commit, commands, warnings: iterations.warnings };
}

export type RetiredInto = Omit<Retired, "trunk"> & { into: { effort: string; branch: string; tip: string }; run: string; warnings: string[]; hint?: string };

/**
 * The local branches recording to `branch` (its record target, or a branch of that very name), dive and feat homes
 * included: each idle one whose tip `tip` holds gets a delete command; one checked out in a worktree, a dive's, or one
 * with commits `tip` lacks gets a warning instead, so no work is lost and no ghost effort is left recording to it.
 */
async function holdersOf(main: string, branch: string, tip: string, into: string): Promise<{ deletes: string[]; warnings: string[] }> {
	const targets = await recordTargets(main);
	const out = new Map(parseWorktreeList((await git(main, ["worktree", "list", "--porcelain"])).stdout).filter((w) => w.branch).map((w) => [w.branch!, w.path]));
	const deletes: string[] = [];
	const warnings: string[] = [];
	for (const b of [...targets].filter(([b, t]) => isEffortBranch({ branch }, branchOfRef(t)) || b === branch).map(([b]) => b).sort()) {
		const at = out.get(b);
		if (at) {
			warnings.push(`${b} records to ${branch} and is checked out at ${at}: switch that worktree off it (or remove it), then delete ${b} by hand`);
			continue;
		}
		if (DIVE_BRANCH.test(b)) {
			warnings.push(`${b} is a dive's branch recording to ${branch}: pack, land or bail its dive, then delete it`);
			continue;
		}
		if ((await git(main, ["merge-base", "--is-ancestor", `refs/heads/${b}`, tip])).code !== 0) {
			const ahead = await out1(main, ["rev-list", "--count", `${tip}..refs/heads/${b}`]);
			warnings.push(`${b} records to ${branch} and has ${ahead ?? "some"} commit(s) ${into}'s branch lacks: bring them in or delete it by hand`);
			continue;
		}
		deletes.push(`git -C ${main} branch -D ${b}`);
	}
	return { deletes, warnings };
}

/**
 * Retires an effort whose branch was brought whole into another's (goal katy-effort-retire-into; e.g. a trial effort
 * fast-forwarded into another, which never had a PR). Refused, with a code, unless the two efforts have their own
 * branches, the retiring tip on origin is an ancestor of the target's, the target is live (its branch on origin, its
 * root at its tip), the retiring effort isn't the current one and the target's tip holds its root. Then one bookkeeping
 * commit on the target's tip deleting its root (`rootRemoval`) and `roots:` line, and the commands, in order, that push
 * it plainly to the target's branch, delete the retiring branch and the idle local branches recording to it, for katy
 * to run under the pilot's prompts; warnings for the ones it leaves. Pushes nothing itself; `dryRun` builds no commit.
 */
export async function retireEffortInto(o: EffortOpts, name: string, into: string, dryRun = false): Promise<RetiredInto> {
	const remote = o.remote ?? "origin";
	if (isHeroMode(into) || into === name) throw new KatyError(`--into names ${isHeroMode(into) ? `${into}, the hero mode, which isn't an effort` : `${name} itself`}: name the effort ${name}'s branch was brought into`, 400, "invalid");
	const efforts = await readEfforts(o);
	const e = efforts.find((x) => x.name === name);
	if (!e) throw new KatyError(`no effort named ${name}`, 404, "missing");
	const t = efforts.find((x) => x.name === into);
	if (!t) throw new KatyError(`no effort named ${into} to retire ${name} into`, 404, "missing");
	// One branch for both: deleting the retiring one would delete the target's.
	if (e.branch === t.branch) throw new KatyError(`${name} and ${into} are both on ${e.branch}: retiring ${name} into it would delete ${into}'s own branch. Drop ${name}'s root from it by hand (one commit), or give one of them its own branch`, 400, "invalid");
	const mode = await modeOf(o, efforts);
	if (mode.mode === "effort" && mode.effort.name === name) throw new KatyError(`${name} is the current effort (the main checkout is on ${mode.branch}): switch to ${into} or the hero first`, 409, "current");
	// A branch's tip on origin, null when origin has no such branch; origin out of reach is its own refusal.
	const tipOf = async (branch: string) => {
		const ls = await git(o.main, ["ls-remote", "--exit-code", remote, `refs/heads/${branch}`]);
		if (ls.code === 2) return null;
		const unreachable = (r: { stderr: string }) => new KatyError(`can't read ${branch} from ${remote}: ${((l) => l.find((x) => /^(fatal|error):/.test(x)) ?? l[0])(r.stderr.trim().split("\n")) || "git failed"}`, 502, "unreachable");
		if (ls.code !== 0) throw unreachable(ls);
		const f = await git(o.main, ["fetch", "-q", remote, `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
		if (f.code !== 0) throw unreachable(f);
		return await out1(o.main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${branch}^{commit}`]);
	};
	const tip = await tipOf(t.branch);
	if (!tip) throw new KatyError(`${into}'s branch ${t.branch} is gone from ${remote}: ${into} is retired`, 409, "retired");
	const there = await effortsAt(o.main, tip);
	if (!there.some((x) => x.name === into)) throw new KatyError(`${t.branch} on ${remote} no longer holds ${into}'s root: ${into} is retired`, 409, "retired");
	const own = await tipOf(e.branch);
	if (!own) throw new KatyError(`${name}'s branch ${e.branch} is gone from ${remote}: katy can't tell it was brought into ${into}`, 409, "not-merged");
	if ((await git(o.main, ["merge-base", "--is-ancestor", own, tip])).code !== 0) {
		const left = await out1(o.main, ["rev-list", "--count", `${tip}..${own}`]);
		throw new KatyError(`${e.branch} isn't in ${t.branch} on ${remote}: ${left ?? "some"} of its commits aren't there. Bring them into ${into} first, then retire ${name} into it`, 409, "not-merged");
	}
	const root = there.find((x) => x.name === name);
	if (!root) throw new KatyError(`${t.branch} on ${remote} doesn't hold ${name}'s root: nothing to retire there`, 409, "not-on-target");
	const commands: string[] = [];
	let commit: string | null = null;
	if (!dryRun) {
		commit = await bookkeepingCommit(o.main, tip, { remove: [rootRemoval(root.path, name)], config: (c) => dropRootsLine(c, root.path), message: `feat(${name}): retire the ${name} effort into ${into}, its branch merged into ${t.branch}\n` });
		commands.push(`git -C ${o.main} push ${remote} ${commit}:refs/heads/${t.branch}`);
	}
	commands.push(`git -C ${o.main} push ${remote} --delete ${e.branch}`);
	const iterations = await iterationDeletes(o.main, remote, e, own);
	commands.push(...iterations.commands);
	const { deletes, warnings: held } = await holdersOf(o.main, e.branch, tip, into);
	const warnings = [...iterations.warnings, ...held];
	commands.push(...deletes);
	const pr = e.heroPr ? String(e.heroPr) : null;
	return {
		effort: name,
		branch: e.branch,
		pr,
		commit,
		commands,
		run: dryRun
			? "A dry run: no commit and no push yet, so run none of these. A real run builds the commit and puts its push to the target first; run its commands in order and stop at the first failure, so nothing is deleted before the root is dropped there."
			: "Run the commands in order and stop at the first failure: the push to the target first, so nothing is deleted before its root is dropped there.",
		warnings,
		into: { effort: into, branch: t.branch, tip },
		...(pr ? { hint: `${name} records hero PR ${pr}: close or abandon it, its work is in ${into}'s` } : {}),
	};
}

/**
 * The effort a feat belongs to: the effort root that links it, or one of its ancestors (by `parent.feat`), `goals.feat`.
 * A feat doc is read from the main checkout, else from the effort's branch (a root and its goals ride it until it lands).
 */
export async function effortOfFeat(main: string, efforts: Effort[], featId: string): Promise<Effort | null> {
	const revs = ["HEAD", ...efforts.map((e) => `refs/remotes/origin/${e.branch}`), ...efforts.filter((e) => e.iteration).map((e) => `refs/remotes/origin/${workBranchOf(e)}`), ...(await Promise.all(efforts.map((e) => localBranchOf(main, e)))).filter((b): b is string => !!b)];
	const docOf = async (id: string): Promise<string | null> => {
		const here = read(join(main, "kb", `${id}.md`));
		if (here !== null) return here;
		for (const rev of revs) {
			const text = await out1(main, ["show", `${rev}:kb/${id}.md`]);
			if (text !== null) return text;
		}
		return null;
	};
	const seen = new Set<string>();
	let at: string | null = featId;
	while (at && !seen.has(at) && seen.size < 24) {
		seen.add(at);
		const id: string = at;
		const hit = efforts.find((e) => e.goals.some((g) => g.includes(id)));
		if (hit) return hit;
		at = frontOf(await docOf(id)).match(/^ {2}- kb\/([0-9a-f-]{36})\.md:\n {6}rel: parent\.feat\s*$/m)?.[1] ?? null;
	}
	return null;
}

/**
 * Calls `onEffort` when the main checkout's effort may have changed: katy:effort's marker moved, or HEAD's branch did
 * (a `git switch` in a terminal). Polls every `every` ms; the first look only sets what counts as a change.
 */
export function watchEffort(main: string, onEffort: (e: { effort: string | null; branch: string | null; via: "katy" | "head" }) => void, every = 1_000): () => void {
	let lastMarker: string | null | undefined;
	let lastHead: string | null | undefined;
	let running = false;
	const check = async () => {
		if (running) return;
		// A switch in flight moves HEAD before it is ready: the marker, written last, says when (katy-effort-switchover).
		if (readSwitching(main)) return;
		running = true;
		try {
			const marker = read(markerFile(main));
			const head = await headBranch(main);
			if (lastMarker !== undefined && marker !== lastMarker) {
				const m = readMarker(main);
				onEffort({ effort: m?.effort ?? null, branch: m?.branch ?? head, via: "katy" });
			} else if (lastHead !== undefined && head !== lastHead) onEffort({ effort: readMarker(main)?.effort ?? null, branch: head, via: "head" });
			lastMarker = marker;
			lastHead = head;
		} catch {
			// a hero mid-rewrite: look again next tick
		} finally {
			running = false;
		}
	};
	void check();
	const tick = setInterval(() => void check(), every);
	tick.unref();
	return () => clearInterval(tick);
}
