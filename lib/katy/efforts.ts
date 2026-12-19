import { createHash, randomBytes } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve as resolvePath } from "node:path";
import { KatyError } from "./channel.ts";
import { renameBusySync } from "./busy-rename.ts";
import { catFileBatch } from "./catfile.ts";
import { branchOfRef, DIVE_BRANCH, git, headBranch, must, out1, parseWorktreeList, recordTargets, trunkOf } from "./gitx.ts";
import { effortMint } from "./effort-mint.ts";
import { type Category, type EffortRoot, frontOf, heroPrOf, type IterationEntry, iterationsOf, metaLines, readEffortRoot, rewritable, type Stage, unq } from "./effort-root.ts";
import { HERO_MODE, isHeroMode } from "./hero-mode.ts";

// The effort root's parser and what it reads with, shared with find-work.ts, kept importable from here.
export { bareEffortMessage, type Category, EFFORT, effortForm, effortKindWarn, type EffortRoot, frontOf, heroPrOf, type IterationEntry, type Iterations, iterationsOf, ITERATION_STATES, type IterationState, LEGACY_ITERATION_KEYS, type LastPr, legacyLead, listItems, metaLines, type PastPr, pastPrsOf, prsOf, readEffortRoot, rewritable, rekindReason, type Stage, STAGES, stageOf, staleEffortMessage, warnEffortKind, warnLegacyLead } from "./effort-root.ts";

// Efforts (goal katy-efforts, ported from an earlier bridge cape): an effort is a root of the hero, any `roots:`
// entry whose doc is of katy's effort kind (`effort` with katy's canonical scope; the literal `katy:effort` and the bridge
// cape's `bridge:effort` read the same), wherever it
// lives. Its meta.hero-branch is the branch its hero PR comes from (meta.branch before, still read), meta.hero-pr that
// PR's URL (a bare number before, still read), meta.stage where it is (design,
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

/** Find work's categories with no effort in context (a branch no effort records to). */
export const FIND_WORK: readonly Category[] = [
	{ key: "finish", label: "Finish what's open", hint: "Packed dives, PR follow-ups, unchecked Done-when items" },
	{ key: "bugs", label: "Bugs and friction", hint: "The e2e friction log, defect docs, recent papercuts" },
	{ key: "shape", label: "Shape next", hint: "A design dive on a proposed feat" },
	{ key: "tidy", label: "Tidy the kb", hint: "Stale docs, Drop-when met, overdue todos, old worktrees" },
	{ key: "tests", label: "Tests and gates", hint: "Missing gates, thin coverage" },
	{ key: "pick", label: "Your pick", hint: "Katy chooses the most useful thing" },
];

// An effort's stage (effort-root.ts's STAGES) is a progression; design is read-only: its dives get no work branch, and
// the design-read-only check backs that up.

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

/**
 * An effort: its root as effort-root.ts reads it (`lead` is its meta.lead, the one accountable for it, else the
 * deprecated meta.pilot; any pilot may contribute to any effort), and `path`, where the root lives.
 */
export type Effort = EffortRoot & { path: string };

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

/** An effort doc's front matter as an Effort (effort-root.ts's one parser, with its path); null when it isn't one. */
export function parseEffort(text: string, path: string): Effort | null {
	const root = readEffortRoot(text, path);
	return root ? { ...root, path } : null;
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
	return new Set(matchTerms(text, short).keys());
}

/** `matchWords`, each word mapped to the word as typed (lowercase; the first when two singular the same). */
function matchTerms(text: string, short: ReadonlySet<string>): Map<string, string> {
	const words = new Map<string, string>();
	for (const raw of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
		if (FILLER.has(raw)) continue;
		if (!(raw.length === 2 ? short.has(raw) : raw.length > 2)) continue;
		const w = raw.length === 2 ? raw : singular(raw);
		if (!words.has(w)) words.set(w, raw);
	}
	return words;
}

/** The 2-letter segments of an effort's name (`ci-gates`: ci), which match the pilot's words though short. */
const shortSegments = (name: string) => new Set(name.split("-").filter((seg) => seg.length === 2));

/**
 * The edits a typo of the pilot's word may be away from an effort's word: none under 5 letters (they match exactly),
 * 1 from 5 letters, 2 from 7 ("martixc" for "matrix" is a swap and a stray letter); none for a word with a digit
 * (ids and numbers: 12345 is no typo of 12346).
 */
export function typoBudget(word: string): number {
	if (/\d/.test(word)) return 0;
	return word.length >= 7 ? 2 : word.length >= 5 ? 1 : 0;
}

/**
 * The edit distance of `a` and `b` (an insert, a delete, a change or a swap of two neighbouring letters each count 1),
 * or `max + 1` once it is sure to be more than `max`.
 */
export function typoDistance(a: string, b: string, max: number): number {
	if (Math.abs(a.length - b.length) > max) return max + 1;
	let prev2: number[] = [];
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		let least = i;
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			let d = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2]! + 1);
			row.push(d);
			least = Math.min(least, d);
		}
		if (least > max) return max + 1;
		prev2 = prev;
		prev = row;
	}
	return Math.min(prev[b.length]!, max + 1);
}

/**
 * The effort word a pilot's word is a typo of, tried as typed and as its singular ("proces" is one edit from "process",
 * its singular "proce" two): the nearest within each form's budget (ties by the word), or null.
 */
function typoOf(forms: readonly string[], of: Iterable<string>): string | null {
	let best: { word: string; d: number } | null = null;
	for (const w of new Set(forms)) {
		const max = typoBudget(w);
		if (!max) continue;
		for (const x of of) {
			const d = typoDistance(w, x, max);
			if (d <= max && (!best || d < best.d || (d === best.d && x < best.word))) best = { word: x, d };
		}
	}
	return best?.word ?? null;
}

/**
 * A match: `weak` when its exact words alone score under 2 (one word of the gist, or none), worth a mention, not a
 * recommendation; a typo adds to `score` but never makes a match strong. `fuzzy` (only when there are some): the
 * pilot's words, as typed, matched as a typo of an effort's word, `"martixc→matrix"`, so katy can ask "did you mean".
 */
export type EffortMatch = { name: string; score: number; words: string[]; weak: boolean; fuzzy?: string[] };

/**
 * The efforts whose name or gist share words with `text` (what the pilot wants to focus on), best first: each effort
 * word matched counts 1 (once, however many of the pilot's words hit it), 2 more when the effort's name holds it. A
 * word of 5 letters or more that matches no effort's word exactly (in any effort: a real word is no typo of another)
 * counts the same when it is a typo of one (`typoBudget`). Ties go by name. Efforts sharing no word are left out.
 */
export function matchEfforts(efforts: readonly Pick<Effort, "name" | "gist">[], text: string): EffortMatch[] {
	const read = efforts.map((e) => {
		const short = shortSegments(e.name);
		const named = matchWords(e.name.replace(/-/g, " "), short);
		const told = matchWords(e.gist);
		return { name: e.name, short, named, vocab: new Set([...named, ...told]) };
	});
	const known = new Set(read.flatMap((r) => [...r.vocab]));
	const out: EffortMatch[] = [];
	for (const { name, short, named, vocab } of read) {
		const want = matchTerms(text, short);
		const words = [...want.keys()].filter((w) => vocab.has(w));
		const exact = new Set(words);
		const typos: { from: string; to: string }[] = [];
		for (const [w, raw] of want) {
			if (known.has(w) || known.has(raw)) continue;
			const to = typoOf([raw, w], vocab);
			if (to && !exact.has(to) && !typos.some((t) => t.to === to)) typos.push({ from: raw, to });
		}
		if (!words.length && !typos.length) continue;
		const worth = (hit: Iterable<string>) => [...hit].reduce((n, w) => n + 1 + (named.has(w) ? 2 : 0), 0);
		const score = worth(new Set([...exact, ...typos.map((t) => t.to)]));
		out.push({ name, score, words, weak: worth(exact) < 2, ...(typos.length ? { fuzzy: typos.map((t) => `${t.from}→${t.to}`) } : {}) });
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

/**
 * The path of one `roots:` entry, in either of core's forms: a plain path, or a mapping `{ root: <path>, capes: inherit }`
 * (a root that also wears the primary root's capes), written in flow style or as a block mapping's `key: value` pairs
 * joined by commas. A trailing comment is dropped. Null when it names none.
 */
export function rootEntryPath(entry: string): string | null {
	const s = entry.replace(/\s+#.*$/, "").trim();
	const flow = s.startsWith("{");
	if (!flow && !/^[\w-]+\s*:(\s|$)/.test(s)) return unq(s) || null;
	const m = /(?:^|,)\s*root\s*:\s*([^,}\s]+)/.exec(flow ? s.slice(1) : s);
	return m ? unq(m[1]!) || null : null;
}

/**
 * The entries of the block-style `roots:` whose key line is `start`: each one's first line, its end (exclusive, the
 * further lines of a block mapping such as `- root: <path>` then `capes: inherit` included) and the path it names.
 */
function blockItems(lines: readonly string[], start: number): { at: number; end: number; path: string | null }[] {
	const out: { at: number; end: number; path: string | null }[] = [];
	let i = start + 1;
	while (i < lines.length && /^[ \t]+-(\s|$)/.test(lines[i]!)) {
		let end = i + 1;
		while (end < lines.length && /^[ \t]{3,}[^\s-]/.test(lines[end]!)) end++;
		const entry = [lines[i]!.replace(/^[ \t]+-[ \t]*/, ""), ...lines.slice(i + 1, end).map((l) => l.trim())].join(", ");
		out.push({ at: i, end, path: rootEntryPath(entry) });
		i = end;
	}
	return out;
}

/** A config's lines (no trailing blank ones), a flow-style `roots: [a, b]` rewritten as a block, so every reader and writer sees one shape. */
function rootsLines(config: string): string[] {
	const lines = config.replace(/\n*$/, "").split("\n");
	const i = lines.findIndex((l) => /^roots:\s*\[[^\]]*\]\s*$/.test(l));
	if (i >= 0) {
		const items = flowItems(/\[([^\]]*)\]/.exec(lines[i]!)![1]!).map((s) => s.trim()).filter(Boolean);
		lines.splice(i, 1, ...(items.length ? ["roots:", ...items.map((s) => `  - ${s}`)] : []));
	}
	return lines;
}

/** The line of a config's block-style `roots:` key, or -1. */
const rootsKey = (lines: readonly string[]) => lines.findIndex((l) => /^roots:\s*$/.test(l));

/** A flow sequence's items, split on the commas outside `{ … }`. */
function flowItems(s: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of s) {
		if (ch === "," && depth === 0) {
			out.push(cur);
			cur = "";
			continue;
		}
		if (ch === "{") depth++;
		else if (ch === "}") depth--;
		cur += ch;
	}
	out.push(cur);
	return out;
}

/** The paths of a config's `roots:`, block (`  - <entry>`) or flow (`roots: [a, b]`) style, each entry plain or `{ root: <path>, capes: inherit }`. */
export function rootsOf(config: string): string[] {
	const lines = rootsLines(config.replace(/\r\n/g, "\n"));
	const start = rootsKey(lines);
	return start < 0 ? [] : blockItems(lines, start).flatMap((it) => (it.path === null ? [] : [it.path]));
}

// The effort scan, cached by commit. A commit's tree never changes, so the efforts a commit's config lists are read once
// per sha and kept for the process's life (an rpc asks on every change): a scan with no tip moved costs the ref listing
// alone. The blobs of the commits not seen yet come from two `git cat-file --batch` calls (the configs, then the roots
// they list), not a `git show` per file. Bounded: past EFFORT_CACHE_MAX commits the oldest is dropped.

const EFFORT_CACHE_MAX = 2000;
const effortCache = new Map<string, Effort[]>();
/** Every cached commit's efforts dropped (tests, and a caller that wants a cold scan to measure). */
export const clearEffortCache = () => effortCache.clear();
/** How many commits' efforts the cache holds (for tests). */
export const effortCacheSize = () => effortCache.size;

const CONFIG = ".nosedive/config.yaml";

/** A cached commit's efforts as fresh objects: callers compare efforts by identity within one scan, and may change them. */
const copyOf = (list: readonly Effort[]): Effort[] => list.map((e) => structuredClone(e));

/**
 * The efforts of each commit in `shas` (full commit shas): from the cache, else read with two `cat-file --batch` calls
 * for all the commits not seen yet. A commit whose read failed (git died or timed out) maps to none and isn't cached.
 */
async function effortsOfCommits(main: string, shas: readonly string[]): Promise<Map<string, Effort[]>> {
	const out = new Map<string, Effort[]>();
	const waits: [string, Promise<Effort[] | null>][] = [];
	const fresh: string[] = [];
	for (const s of new Set(shas)) {
		const hit = effortCache.get(s);
		const reading = inFlight.get(s);
		if (hit) out.set(s, hit);
		else if (reading) waits.push([s, reading]);
		else fresh.push(s);
	}
	if (fresh.length) {
		// Scans that overlap (an rpc answers requests at once) share one read of a commit, not one each.
		const read = readCommits(main, fresh).finally(() => {
			for (const s of fresh) inFlight.delete(s);
		});
		for (const s of fresh) {
			const one = read.then((m) => m?.get(s) ?? null);
			inFlight.set(s, one);
			waits.push([s, one]);
		}
	}
	for (const [s, p] of waits) out.set(s, (await p) ?? []);
	return out;
}

/** The reads of `effortsOfCommits` running now, by commit. */
const inFlight = new Map<string, Promise<Effort[] | null>>();

/** The efforts of commits not seen yet, cached: two `cat-file --batch` calls for them all. Null when git failed (nothing cached). */
async function readCommits(main: string, shas: readonly string[]): Promise<Map<string, Effort[]> | null> {
	const cfgs = await catFileBatch(main, shas.map((s) => `${s}:${CONFIG}`));
	if (!cfgs) return null;
	const roots = new Map<string, string[]>();
	for (const s of shas) {
		const cfg = cfgs.get(`${s}:${CONFIG}`);
		roots.set(s, cfg?.type === "blob" ? rootsOf(cfg.text) : []);
	}
	const docs = await catFileBatch(main, shas.flatMap((s) => roots.get(s)!.map((p) => `${s}:${p}`)));
	if (!docs) return null;
	const out = new Map<string, Effort[]>();
	for (const s of shas) {
		const list: Effort[] = [];
		for (const path of roots.get(s)!) {
			const doc = docs.get(`${s}:${path}`);
			const e = doc?.type === "blob" ? parseEffort(doc.text, path) : null;
			if (e) list.push(e);
		}
		if (effortCache.size >= EFFORT_CACHE_MAX) effortCache.delete(effortCache.keys().next().value!);
		effortCache.set(s, list);
		out.set(s, list);
	}
	return out;
}

/** The effort roots a commit's config lists: every `roots:` entry whose doc is of the effort kind, wherever it lives. */
export async function effortsAt(main: string, rev: string): Promise<Effort[]> {
	const sha = await out1(main, ["rev-parse", "-q", "--verify", `${rev}^{commit}`]);
	if (!sha) return [];
	return copyOf((await effortsOfCommits(main, [sha])).get(sha) ?? []);
}

/**
 * The tips efforts are read from, first wins: HEAD, the trunk's tip on origin, then the local branches and the effort and
 * pilot branches on origin (an effort's root rides its own branch until it lands). One commit per distinct tip, listed
 * by one `for-each-ref` (plus HEAD's and the trunk's names). A branch only finds roots: one holding none adds nothing.
 */
async function sources(main: string, pilot: string): Promise<string[]> {
	const [trunk, head] = await Promise.all([trunkOf(main), out1(main, ["rev-parse", "-q", "--verify", "HEAD^{commit}"])]);
	const trunkRef = `refs/remotes/origin/${trunk}`;
	const patterns = ["refs/heads/", "refs/remotes/origin/nosedive/effort/", `refs/remotes/origin/nosedive/pilot/${pilot}`, `refs/remotes/origin/nosedive/pilot/${pilot}/`];
	// for-each-ref's match: the whole name, or a prefix up to a slash. The trunk's pattern only finds the trunk's tip.
	const branchRef = (ref: string) => patterns.some((p) => ref === p || ref.startsWith(p.endsWith("/") ? p : `${p}/`));
	const listed = await out1(main, ["for-each-ref", "--format=%(objectname) %(objecttype) %(*objectname) %(*objecttype) %(refname)", trunkRef, ...patterns]);
	// A ref's commit: its own object, or the commit an annotated tag peels to (what `<ref>^{commit}` resolves).
	const tips = new Map<string, string>();
	const order: string[] = [];
	for (const line of (listed ?? "").split("\n")) {
		const m = line.match(/^([0-9a-f]+) (\S+) ([0-9a-f]*) (\S*) (.+)$/);
		if (!m) continue;
		const sha = m[2] === "commit" ? m[1]! : m[4] === "commit" ? m[3]! : null;
		if (!sha) continue;
		tips.set(m[5]!, sha);
		if (branchRef(m[5]!) && !DIVE_BRANCH.test(m[5]!.replace(/^refs\/heads\//, ""))) order.push(m[5]!);
	}
	const seen = new Set<string>();
	const live: string[] = [];
	for (const sha of [head, tips.get(trunkRef), ...order.map((r) => tips.get(r))]) {
		if (sha && !seen.has(sha)) {
			seen.add(sha);
			live.push(sha);
		}
	}
	return live;
}

/** Every effort root visible to this pilot (HEAD first, then the trunk, then the branches that may carry one), by name. */
export async function readEfforts(o: EffortOpts): Promise<Effort[]> {
	const tips = await sources(o.main, o.pilot);
	const at = await effortsOfCommits(o.main, tips);
	const seen = new Map<string, Effort>();
	const versions = new Map<string, Effort[]>();
	for (const sha of tips) {
		for (const e of at.get(sha) ?? []) {
			if (!seen.has(e.name)) seen.set(e.name, e);
			versions.set(e.name, [...(versions.get(e.name) ?? []), e]);
		}
	}
	return copyOf([...seen.values()].map((e) => settleMergedPr(e, versions.get(e.name) ?? [])).sort((a, b) => a.name.localeCompare(b.name)));
}

/**
 * An effort root as the first tip holds it (`chosen`), its current PR read against the other versions of the same root
 * the tips hold: a PR another version's iterations record as merged (an iteration's close cut on another branch, the
 * trunk still naming it open) reads as merged, `heroPr` null and `iterations` and `lastPr` that version's, so what katy
 * answers doesn't depend on which branch the checkout is on (katy#301). Kept while an old root on another tip may still
 * name a merged PR as its open one; entries are compared by their PR, whatever form each version is in (katy#324).
 */
export function settleMergedPr<E extends EffortRoot>(chosen: E, versions: readonly E[]): E {
	if (!chosen.heroPrUrl) return chosen;
	const moved = versions.find((v) => v.iterations.some((i) => i.state === "merged" && i.heroPrUrl === chosen.heroPrUrl));
	return moved ? { ...chosen, heroPr: null, heroPrUrl: null, iterations: moved.iterations, lastPr: moved.lastPr } : chosen;
}

/**
 * An iteration of an effort: `<effort branch>.<n>` (n a positive integer, no leading zero), a branch of its own that takes
 * the trunk and the effort's branch by merge, is never force-pushed, and is cleaned up when the effort's hero PR is
 * compacted. The effort's hero PR still comes from the effort's branch.
 */
export type Iteration = { n: number; branch: string };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The iteration `branch` is of the effort branch `effortBranch` (`<effortBranch>.<n>`), else null. */
export function iterationOf(effortBranch: string, branch: string | null | undefined): Iteration | null {
	if (!effortBranch || !branch) return null;
	const m = new RegExp(`^${escapeRe(effortBranch)}\\.([1-9]\\d*)$`).exec(branch);
	const n = m ? Number(m[1]) : NaN;
	return Number.isSafeInteger(n) ? { n, branch } : null;
}

/**
 * The effort of `list` a branch belongs to (those `ok` lets in), by `names` (its record target first, then its own name):
 * one whose branch is a name exactly wins, else one a name is an iteration of. A name that is any effort's own branch is
 * never read as another's iteration: `<b>.1` is the effort on `<b>.1` when there is one, not iteration 1 of `<b>`'s.
 */
export function effortOn<E extends { branch: string }>(list: readonly E[], names: readonly (string | null | undefined)[], ok: (e: E) => boolean = () => true): { effort: E; iteration: Iteration | null } | null {
	for (const n of names) {
		const e = n ? list.find((x) => x.branch === n && ok(x)) : undefined;
		if (e) return { effort: e, iteration: null };
	}
	for (const n of names) {
		if (!n || list.some((x) => x.branch === n)) continue;
		for (const e of list) {
			const iteration = ok(e) ? iterationOf(e.branch, n) : null;
			if (iteration) return { effort: e, iteration };
		}
	}
	return null;
}

/** The repo facts `localOf` reads, when a caller asking for many efforts read them once: the trunk, `recordTargets`, HEAD's branch. */
export type LocalFacts = { trunk: string; targets: Map<string, string | null>; head: string | null };

/**
 * The local branch that records to an effort's branch (its record target, or a branch of that very name), or to one of its
 * iterations (`<effort branch>.<n>`, unless that is some effort of `others`' own branch), else null, with the iteration it
 * records to. Feat (`<feat id>`) and dive branches are worktrees' homes, not the main checkout's: left out. The checked-out
 * branch wins, then one recording to the effort's branch itself, then one named like the effort, then the first by name.
 */
export async function localOf(main: string, e: Effort, others: readonly { branch: string }[] = [], known?: LocalFacts): Promise<{ branch: string; iteration: Iteration | null } | null> {
	// An effort worked on the trunk: its local branch is one named for it, never any branch that happens to track the trunk.
	const trunk = known?.trunk ?? (await trunkOf(main));
	if (e.branch === trunk) {
		const t = await trunkLocalOf(main, e, trunk);
		return t.branch ? { branch: t.branch, iteration: null } : null;
	}
	const targets = known?.targets ?? (await recordTargets(main));
	const feat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
	const found: { branch: string; iteration: Iteration | null }[] = [];
	for (const [b, t] of [...targets].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
		if (DIVE_BRANCH.test(b) || feat.test(b)) continue;
		const target = branchOfRef(t);
		if (target === e.branch || b === e.branch) found.push({ branch: b, iteration: null });
		else if (!others.some((x) => x.branch === target)) {
			const iteration = iterationOf(e.branch, target);
			if (iteration) found.push({ branch: b, iteration });
		}
	}
	if (!found.length) return null;
	const head = known ? known.head : await headBranch(main);
	const pick = (xs: typeof found) => xs.find((f) => f.branch === e.name) ?? xs[0];
	return found.find((f) => f.branch === head) ?? pick(found.filter((f) => !f.iteration)) ?? pick(found.filter((f) => f.iteration))!;
}

/** How `branch` stands against `ref`: commits it has that `ref` lacks, and the reverse (null when either is missing). */
async function standing(main: string, branch: string, ref: string): Promise<{ ahead: number; behind: number } | null> {
	const counts = await out1(main, ["rev-list", "--left-right", "--count", `refs/heads/${branch}...${ref}`]);
	if (!counts) return null;
	const [ahead, behind] = counts.split(/\s+/).map(Number) as [number, number];
	return { ahead, behind };
}

/**
 * The local branch of an effort worked on the trunk: one named for it (`<name>`, or `<name>-<n>`, made when `<name>` had
 * diverged from the trunk), never any other branch that tracks the trunk. The checked-out one first, then the first by
 * name that hasn't diverged from origin's trunk (behind it or ahead of it is fine: a switch fast-forwards one behind);
 * when every one has diverged, `branch` is the first (the listing still shows it) and `fresh` the name a switch makes
 * from origin's trunk instead, leaving those untouched. `diverged` lists them, with how far.
 */
export async function trunkLocalOf(main: string, e: Pick<Effort, "name">, trunk: string): Promise<{ branch: string | null; fresh: string | null; diverged: { branch: string; ahead: number; behind: number }[] }> {
	const listed = (await git(main, ["for-each-ref", "--format=%(refname:short)", `refs/heads/${e.name}`, `refs/heads/${e.name}-*`])).stdout.split("\n").map((l) => l.trim()).filter(Boolean);
	const n = (b: string) => (b === e.name ? 1 : Number(b.slice(e.name.length + 1)));
	const names = listed.filter((b) => b === e.name || new RegExp(`^${e.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-[1-9][0-9]*$`).test(b)).sort((a, b) => n(a) - n(b));
	const ref = `refs/remotes/origin/${trunk}`;
	const diverged: { branch: string; ahead: number; behind: number }[] = [];
	const ok: string[] = [];
	for (const b of names) {
		const s = await standing(main, b, ref);
		if (s && s.ahead > 0 && s.behind > 0) diverged.push({ branch: b, ...s });
		else ok.push(b);
	}
	const head = await headBranch(main);
	const branch = (head && ok.includes(head) ? head : ok[0]) ?? null;
	if (branch) return { branch, fresh: null, diverged };
	if (!names.length) return { branch: null, fresh: null, diverged };
	let next = 2;
	while (names.includes(`${e.name}-${next}`)) next++;
	return { branch: names[0]!, fresh: `${e.name}-${next}`, diverged };
}

/** The local branch `localOf` finds for an effort, by name only. */
export async function localBranchOf(main: string, e: Effort, others: readonly { branch: string }[] = []): Promise<string | null> {
	return (await localOf(main, e, others))?.branch ?? null;
}

/**
 * Where the main checkout is: an effort (its HEAD records to the effort's branch, or to an iteration of it: `iteration`),
 * hero mode (HEAD is the trunk: no effort, no PR in context), or neither (some other branch, which no effort claims).
 */
export type Mode = { mode: "effort"; effort: Effort; branch: string; iteration?: Iteration | null } | { mode: "hero"; branch: string } | { mode: "none"; branch: string | null };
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
	// On the trunk, only an effort the pilot leads that records to it (one worked on the trunk) is current: another lead's
	// would put everyone on the trunk in their effort, a switch to hero mode included. A helper who switched to an effort
	// another pilot leads (their helper marker names it, on this branch, and it still exists: helperMarked) is in that
	// one, and it wins over their own.
	const helped = onTrunk ? helperMarked(readMarker(o.main), list, branch, o.pilot) : null;
	const here = (x: Effort) => !onTrunk || x.lead === o.pilot || x === helped;
	const named = helped ? effortOn([helped], [target, branch]) : null;
	const on = named ?? effortOn(list, [target, branch], here);
	if (on) return { mode: "effort", effort: on.effort, branch, iteration: on.iteration };
	if (onTrunk) return { mode: "hero", branch };
	return { mode: "none", branch };
}

export type FindWork = { effort: string | null; heroPr: number | null; heroPrUrl?: string | null; stage: Stage | null; mode: Mode["mode"]; categories: Category[] };

/**
 * The Find work categories for where the checkout is: an effort's own `find-work` list (its stage's defaults when it has
 * none), only the tidy category in hero mode (kb cleanup, no effort or PR in context), the default six on a branch no
 * effort claims.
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
 * A picker row. `iteration`: the iteration its local branch records to (the current effort's is the checkout's), else
 * null. `established`: the trunk lists the effort's root (its id; its path when it has none), so it is on the
 * trunk; false while the root rides only its effort branch (minted, not merged yet), and again once a retire took it off
 * the trunk. Read from origin's trunk as last fetched (no network), the local trunk when origin has none. `mine`: the
 * pilot leads it. `pilot`: the same as `lead`, kept so apps reading the rpc's older field go on working.
 */
export type Row = Effort & { pilot: string; current: boolean; local: string | null; iteration: Iteration | null; split: boolean; worktrees: number; mine: boolean; established: boolean };

/** The trunk's effort roots, as `established` reads them: origin's trunk as last fetched, else the local trunk, else none. */
export async function trunkRoots(main: string, trunk: string): Promise<{ ids: Set<string>; paths: Set<string> }> {
	let rev: string | null = null;
	for (const r of [`refs/remotes/origin/${trunk}`, `refs/heads/${trunk}`]) if (!rev && (await out1(main, ["rev-parse", "-q", "--verify", `${r}^{commit}`]))) rev = r;
	const on = rev ? await effortsAt(main, rev) : [];
	return { ids: new Set(on.map((e) => e.id).filter(Boolean)), paths: new Set(on.map((e) => e.path)) };
}

/** Whether the trunk's roots (`trunkRoots`) hold effort `e`'s root. */
export const isEstablished = (e: Pick<Effort, "id" | "path">, on: { ids: Set<string>; paths: Set<string> }) => (e.id ? on.ids.has(e.id) : on.paths.has(e.path));

/** The picker's rows: the effort roots only (never a bare branch), with each one's local branch and the worktrees recording to it or to an iteration of it. */
export async function listEfforts(o: EffortOpts): Promise<{ mode: Mode; efforts: Row[]; trunk: string }> {
	const efforts = await readEfforts(o);
	const mode = await modeOf(o, efforts);
	const trunk = await trunkOf(o.main);
	const onTrunk = await trunkRoots(o.main, trunk);
	const targets = await recordTargets(o.main);
	const known: LocalFacts = { trunk, targets, head: await headBranch(o.main) };
	const wt = (await git(o.main, ["worktree", "list", "--porcelain"])).stdout;
	const rows: Row[] = [];
	for (const e of efforts) {
		let n = 0;
		for (const block of wt.split(/\n\n+/)) {
			const path = block.match(/^worktree (.+)$/m)?.[1];
			const b = block.match(/^branch refs\/heads\/(.+)$/m)?.[1];
			if (!path || !b || path === o.main) continue;
			if (effortOn(efforts, [branchOfRef(targets.get(b))])?.effort === e) n++;
		}
		const local = await localOf(o.main, e, efforts, known);
		rows.push({ ...e, pilot: e.lead, current: mode.mode === "effort" && mode.effort.name === e.name, local: local?.branch ?? null, iteration: local?.iteration ?? null, split: local ? !!(await isSplit(o.main, local.branch)) : false, worktrees: n, mine: e.lead === o.pilot, established: isEstablished(e, onTrunk) });
	}
	return { mode, efforts: rows, trunk };
}

/** An iteration as the markdown says it: `iteration <n> (<branch>)`. */
export const iterationText = (i: Iteration) => `iteration ${i.n} (${i.branch})`;

/** The efforts as markdown; `retired` names the rows off the trunk that `retiredWhy` calls retired, not minted yet. */
export function renderEfforts(l: { mode: Mode; efforts: Row[]; trunk: string }, retired: ReadonlySet<string> = new Set()): string {
	const lines = ["# Efforts", "", `- ${l.mode.mode === HERO_MODE ? "**" : ""}hero${l.mode.mode === HERO_MODE ? "** (current)" : ""}: Focus on the hero, no effort and no PR in context, on the trunk; kb cleanup only (\`katy:effort hero\`; \`main\` still works)`];
	for (const e of l.efforts) {
		const bits = [`stage ${e.stage}`, `lead ${e.lead}${e.mine ? " (you)" : ""}`, `branch ${e.branch}`, e.heroPr ? `PR ${e.heroPr}` : e.lastPr ? `no PR yet (last PR ${e.lastPr.number} merged${e.lastPr.iteration ? `, iteration ${e.lastPr.iteration}` : ""})` : "no PR", e.local ? `local ${e.local}${e.split ? " (split)" : ""}` : "no local branch", ...(e.iteration ? [iterationText(e.iteration)] : []), `${e.worktrees} worktree${e.worktrees === 1 ? "" : "s"}`, ...(e.established ? [] : [retired.has(e.name) ? "not on the trunk (retired)" : "branch only (its root isn't on the trunk yet)"])];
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

/**
 * A `roots:` block with one more root, kept sorted by path among the `efforts/` entries (after the last root when there
 * are none). With `inherit` it is written `{ root: <path>, capes: inherit }`, so the root wears the primary root's capes
 * too. A path already listed, in either form, leaves the config as it is; a flow-style `roots: [...]` is rewritten as a
 * block, so there is never a second `roots:` key.
 */
export function addRootsLine(config: string, path: string, opts: { inherit?: boolean } = {}): string {
	const same = `${config.replace(/\n*$/, "")}\n`;
	const lines = rootsLines(config).filter((l, _, all) => l !== "" || all.length > 1);
	const item = opts.inherit ? `  - { root: ${path}, capes: inherit }` : `  - ${path}`;
	const start = rootsKey(lines);
	if (start < 0) return `${lines.length ? `${lines.join("\n")}\n` : ""}roots:\n${item}\n`;
	const items = blockItems(lines, start);
	if (items.some((it) => it.path === path)) return same;
	const effort = (k: number) => items[k]?.path?.startsWith("efforts/") ?? false;
	let at = items.length ? items[items.length - 1]!.end : start + 1;
	const first = items.findIndex((_, k) => effort(k));
	if (first >= 0 && path.startsWith("efforts/")) {
		let k = first;
		while (k < items.length && effort(k) && items[k]!.path! < path) k++;
		at = k < items.length ? items[k]!.at : at;
	}
	lines.splice(at, 0, item);
	return `${lines.join("\n")}\n`;
}

/**
 * A `roots:` block without a root, in either form, a block mapping's further lines included (and without `roots:` when
 * it was the last). A flow-style `roots: [...]` it drops from is rewritten as a block; a config without the path is
 * left as it is.
 */
export function dropRootsLine(config: string, path: string): string {
	const same = `${config.replace(/\n*$/, "")}\n`;
	const lines = rootsLines(config);
	const start = rootsKey(lines);
	if (start < 0) return same;
	const items = blockItems(lines, start);
	const drop = items.filter((it) => it.path === path);
	if (!drop.length) return same;
	for (const it of drop.reverse()) lines.splice(it.at, it.end - it.at);
	if (drop.length === items.length) lines.splice(start, 1);
	return `${lines.join("\n")}\n`;
}

/** The front matter's lines and the rest of a doc, for a meta edit. */
function splitFront(text: string): { fm: string[]; rest: string } {
	const t = text.replace(/\r\n/g, "\n");
	const end = t.indexOf("\n---", 4);
	if (!t.startsWith("---\n") || end < 0) throw new Error("not a doc with front matter");
	return { fm: t.slice(4, end).split("\n"), rest: t.slice(end) };
}

/** The index of meta key `key`'s line (`  key:`, a direct child of `meta:`), or -1: never a line outside the meta block. */
function metaIndex(fm: string[], key: string): number {
	const m = fm.findIndex((l) => /^meta:[ \t]*$/.test(l));
	if (m < 0) return -1;
	for (let i = m + 1; i < fm.length && /^[ \t]/.test(fm[i]!); i++) if (fm[i]!.startsWith(`  ${key}:`)) return i;
	return -1;
}

/** An effort doc with one meta key set (added after `meta:`'s last scalar key when absent), or removed with `null`. */
export function setMeta(text: string, key: string, value: string | null): string {
	const { fm, rest } = splitFront(text);
	const at = metaIndex(fm, key);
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

/** The iteration meta keys: the current pair, then the deprecated ones it replaces. Writing the pair drops them all. */
const ITERATION_KEYS = ["current-iteration", "iterations", "iteration", "hero-pr", "past-prs"] as const;

/** A new, open iteration entry with no PR. */
const openEntry = (n: number): IterationEntry => ({ n, heroPr: null, heroPrUrl: null, state: "open", closed: null });

/**
 * An effort doc with its iterations written in the current form (katy#324): `meta.current-iteration: <current>` and
 * `meta.iterations`, every entry kept (no cap), newest first, each `n`, `hero-pr` (its URL, else null), `state` unless
 * open, and `closed` when known. The deprecated `iteration`, `hero-pr` and `past-prs` go, and the pair is rewritten
 * whole: each key's line and its indented entries removed, the new pair put where the first of them stood, else at
 * meta's end.
 */
export function withIterations(text: string, current: number, entries: readonly IterationEntry[]): string {
	const { fm, rest } = splitFront(text);
	const ranges = ITERATION_KEYS.map((key) => metaIndex(fm, key))
		.filter((at) => at >= 0)
		.sort((a, b) => b - a)
		.map((at) => {
			let end = at + 1;
			while (end < fm.length && (/^ {3,}\S/.test(fm[end]!) || /^ {2}- /.test(fm[end]!))) end++;
			return [at, end] as const;
		});
	for (const [at, end] of ranges) fm.splice(at, end - at);
	const sorted = [...entries].sort((a, b) => b.n - a.n);
	const list = sorted.length
		? ["  iterations:", ...sorted.flatMap((e) => [`    - n: ${e.n}`, `      hero-pr: ${e.heroPrUrl ?? "null"}`, ...(e.state !== "open" ? [`      state: ${e.state}`] : []), ...(e.closed ? [`      closed: ${e.closed}`] : [])])]
		: ["  iterations: []"];
	if (ranges.length) {
		fm.splice(Math.min(...ranges.map(([at]) => at)), 0, `  current-iteration: ${current}`, ...list);
		return `---\n${fm.join("\n")}${rest}`;
	}
	const placed = splitFront(setMeta(`---\n${fm.join("\n")}${rest}`, "current-iteration", String(current)));
	placed.fm.splice(metaIndex(placed.fm, "current-iteration") + 1, 0, ...list);
	return `---\n${placed.fm.join("\n")}${placed.rest}`;
}

/** The date an iteration closed, as `meta.iterations` writes it: `YYYY-MM-DD`, in UTC. */
export const closedOn = (at: Date = new Date()): string => at.toISOString().slice(0, 10);

/**
 * An effort doc once iteration `closed`'s PR merged and its close cuts `next` (katy#324): the closed entry gets `state:
 * merged` and `closed: <date>`, an entry for `next` is added with no PR, and `meta.current-iteration` points at it, all
 * in the current form, so a root still in the deprecated one is rewritten by the same edit (its `past-prs` kept as
 * merged entries). Nothing moves from one field to another, so a close can't leave a merged PR in the open slot. The
 * merged PR is `merged` (`url` as the host gave it; `id` its number), else the closed entry's own when its number is
 * `merged.id` (or no id is known); none (a deprecated bare number has no URL to keep): `hero-pr: null`.
 */
export function withClosedIteration(text: string, closed: number, next: number, merged: { id?: string | null; url?: string | null } = {}, date: string = closedOn()): string {
	const its = iterationsOf(metaLines(frontOf(text)), closed);
	rewritable(its);
	const was = its.entries.find((e) => e.n === closed) ?? openEntry(closed);
	const given = heroPrOf(merged.url ?? "");
	const id = merged.id ? Number(String(merged.id).replace(/^#/, "")) : null;
	const own = was.heroPrUrl && (id === null || was.heroPr === id) ? was : null;
	const pr = given.heroPrUrl ? given : own;
	const done: IterationEntry = { n: closed, heroPr: pr?.heroPr ?? null, heroPrUrl: pr?.heroPrUrl ?? null, state: "merged", closed: was.state === "merged" && was.closed ? was.closed : date };
	// An older entry still naming the merged PR as open (an iteration the root never moved on from) no longer holds it.
	const others = its.entries.filter((e) => e.n !== closed && e.n !== next).map((e) => (e.state === "open" && done.heroPrUrl && e.heroPrUrl === done.heroPrUrl ? { ...e, heroPr: null, heroPrUrl: null } : e));
	return withIterations(text, next, [its.entries.find((e) => e.n === next) ?? openEntry(next), done, ...others]);
}

/**
 * An effort doc with `url` as its current iteration's PR (`katy:pr --ensure` and `--attach`): only the
 * `meta.current-iteration` entry changes (a new one when it has none), in the current form, so a root in the deprecated
 * one is rewritten by the same edit. `fallback`: the current iteration when the root names none (the one the checkout
 * records to). A PR other than the entry's own reopens it (`state` open, no `closed`).
 */
export function withCurrentPr(text: string, url: string, fallback: number | null = null): string {
	const its = iterationsOf(metaLines(frontOf(text)), fallback);
	rewritable(its);
	const cur = its.entries.find((e) => e.n === its.n) ?? openEntry(its.n);
	const pr = heroPrOf(url);
	const set: IterationEntry = cur.heroPrUrl === pr.heroPrUrl ? cur : { ...cur, heroPr: pr.heroPr, heroPrUrl: pr.heroPrUrl, state: "open", closed: null };
	return withIterations(text, its.n, [set, ...its.entries.filter((e) => e.n !== its.n)]);
}

/**
 * An effort doc in the current iteration form (`katy:effort --migrate`): a root keeping any deprecated key (`iteration`,
 * `hero-pr`, `past-prs`) is rewritten with the iterations read from them (`meta.iterations` winning when it has both);
 * one with none is returned as it was.
 */
export function withMigratedIterations(text: string, fallback: number | null = null): string {
	const its = iterationsOf(metaLines(frontOf(text)), fallback);
	if (!its.legacy.length) return text;
	rewritable(its);
	return withIterations(text, its.n, its.entries);
}

/**
 * An effort doc with its lead set to `lead` as `meta.lead`: a deprecated `meta.pilot` is renamed where it stands (or
 * dropped when the doc has `meta.lead` too), so a handover leaves no `pilot` behind.
 */
export function withLead(text: string, lead: string): string {
	const { fm, rest } = splitFront(text);
	const pilot = metaIndex(fm, "pilot");
	if (pilot >= 0 && metaIndex(fm, "lead") < 0) fm[pilot] = `  lead: ${lead}`;
	return setMeta(setMeta(`---\n${fm.join("\n")}${rest}`, "lead", lead), "pilot", null);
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
		// -f: the temporary index is `base`'s, never the checkout's, so it may differ from HEAD and the working tree (a
		// retire run from an iteration whose root moved on): only the temporary index changes.
		for (const path of o.remove ?? []) await must(main, ["rm", "-q", "-r", "-f", "--cached", "--ignore-unmatch", "--", path], undefined, env);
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

/** A made effort. `lead`: who leads it (its root's `meta.lead`); `pilot`, the same, kept for apps reading the older field. */
export type Created = { effort: string; branch: string; local: string; base: string; split: boolean; pushed: boolean; commit: string; path: string; lead: string; pilot: string };

/**
 * Makes an effort: its root (`efforts/<name>/<id>.md`, of katy's effort kind, minted by core's crud: effort-mint.ts) and its sorted `roots:` line in one
 * bookkeeping commit built with plumbing on its branch's base, and a local branch recording to the effort's branch.
 * `branch` defaults to `nosedive/effort/<name>`: a new branch starts at the trunk's tip (or `from`'s effort's tip) and is
 * pushed (a create, never forced); an existing origin branch is built on and not pushed (the pilot pushes it). Never
 * switches to it, never touches the trunk.
 */
export async function createEffort(o: EffortOpts, name: string, opts: { branch?: string | null; lead?: string | null; pilot?: string | null; from?: string | null } = {}): Promise<Created> {
	const bad = effortName(name);
	if (bad) throw new Error(bad);
	// `--lead` names the effort's lead; `--pilot` is its older alias, still taken. Both naming different leads is refused.
	const named = opts.lead?.trim() || "";
	const alias = opts.pilot?.trim() || "";
	if (named && alias && named !== alias) throw new KatyError(`--lead ${named} and --pilot ${alias} name different leads: --pilot is --lead's older alias, so give one`, 400, "invalid");
	// The lead is written as one meta line: a line break or other control character would not read back as written.
	if (/[\u0000-\u001f\u007f]/.test(named || alias)) throw new KatyError("--lead (or --pilot) holds a line break or another control character: give the lead's name on one line", 400, "invalid");
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(o.main);
	// The pilot asking leads it by default.
	const lead = named || alias || o.pilot;
	const remoteBranch = opts.branch?.trim() || `nosedive/effort/${name}`;
	if (remoteBranch === trunk) throw new Error(`${trunk} is the trunk: an effort's branch is one its PR comes from`);
	if ((await git(o.main, ["check-ref-format", "--branch", remoteBranch])).code !== 0) throw new Error(`"${remoteBranch}" isn't a branch name`);
	if (DIVE_BRANCH.test(remoteBranch)) throw new Error(`"${remoteBranch}" is a dive branch's shape`);
	const efforts = await readEfforts(o);
	const same = efforts.find((e) => e.name === name);
	if (same) throw new Error(`there's already an effort named ${name} (branch ${same.branch})`);
	const held = efforts.find((e) => e.branch === remoteBranch);
	if (held) throw new Error(`the effort ${held.name} already has the branch ${remoteBranch}`);
	const from = opts.from?.trim() ? efforts.find((e) => e.name === opts.from!.trim()) : null;
	if (opts.from?.trim() && !from) throw new Error(`no effort named ${opts.from} to start from`);
	if (await out1(o.main, ["rev-parse", "-q", "--verify", `refs/heads/${name}`])) throw new Error(`a local branch named ${name} already exists`);
	await must(o.main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`]);
	const exists = (await git(o.main, ["ls-remote", "--exit-code", remote, `refs/heads/${remoteBranch}`])).code === 0;
	if (exists && from) throw new Error(`${remoteBranch} already exists on ${remote}: --from starts a new branch only`);
	const baseBranch = exists ? remoteBranch : from ? from.branch : trunk;
	if (baseBranch !== trunk) await must(o.main, ["fetch", "-q", remote, `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`]);
	const base = await must(o.main, ["rev-parse", "--verify", `refs/remotes/origin/${baseBranch}^{commit}`]);
	// Core's crud mints the root (its id, and its text in the canonical form, pinned as core pins katy's effort kind);
	// katy commits it as crud wrote it, its meta.lead the lead, never the deprecated meta.pilot.
	const root = await effortMint.mint(o.main, { name, lead, branch: remoteBranch, gist: `The ${name} effort: say what it is for` });
	const path = `efforts/${name}/${root.id}.md`;
	const commit = await bookkeepingCommit(o.main, base, { files: new Map([[path, root.text]]), config: (c) => addRootsLine(c, path), message: `feat(${name}): mint the ${name} effort\n` });
	const head = await headBranch(o.main);
	const split = head && head !== trunk ? await isSplit(o.main, head) : null;
	let pushed = false;
	if (!exists) {
		const push = await git(o.main, ["push", "-q", remote, `${commit}:refs/heads/${remoteBranch}`]);
		if (push.code !== 0) throw new Error(`couldn't push ${remoteBranch}: ${push.stderr.trim().split("\n").pop()}`);
		await must(o.main, ["fetch", "-q", remote, `+refs/heads/${remoteBranch}:refs/remotes/origin/${remoteBranch}`]);
		pushed = true;
	}
	await must(o.main, ["branch", "--no-track", name, commit]);
	await setRecordTarget(o.main, name, remoteBranch, split);
	return { effort: name, branch: remoteBranch, local: name, base, split: !!split, pushed, commit, path, lead, pilot: lead };
}

// ---- switching

/** Where katy records the effort it last switched to (null for the hero mode), machine-local: apps and the rpc's `effort` event read it. */
export const markerFile = (main: string) => join(main, ".nosedive", "local", "katy", "effort.json");
/**
 * The marker: the effort (its name, and its `id` when it has one), the branch, and who switched (`pilot`) and whether as
 * a helper (`helper`: the effort was another pilot's). A marker an older katy wrote has neither.
 */
export type Marker = { effort: string | null; branch: string | null; at: string; id?: string; pilot?: string; helper?: boolean };
export type MarkerWho = { id?: string; pilot?: string; helper?: boolean };
export function readMarker(main: string): Marker | null {
	try {
		const v = JSON.parse(read(markerFile(main)) ?? "") as Partial<Marker>;
		if (!v || typeof v !== "object" || !("effort" in v)) return null;
		// The hero mode is null; an older app or katy may have written `main` (or `hero`) for it.
		const m: Marker = { effort: typeof v.effort === "string" && !isHeroMode(v.effort) ? v.effort : null, branch: typeof v.branch === "string" ? v.branch : null, at: String(v.at ?? "") };
		if (typeof v.id === "string" && v.id) m.id = v.id;
		if (typeof v.pilot === "string" && v.pilot) m.pilot = v.pilot;
		if (v.helper === true) m.helper = true;
		return m;
	} catch {
		return null;
	}
}
export const writeMarker = (main: string, effort: string | null, branch: string | null, who: MarkerWho = {}) => {
	mkdirSync(dirname(markerFile(main)), { recursive: true });
	const extra = { ...(effort && who.id ? { id: who.id } : {}), ...(who.pilot ? { pilot: who.pilot } : {}), ...(effort && who.helper ? { helper: true } : {}) };
	writeFileSync(markerFile(main), `${JSON.stringify({ effort, branch, at: new Date().toISOString(), ...extra }, null, 2)}\n`);
};

/**
 * The effort a helper's marker keeps current for `pilot` on `branch` (the trunk), else null. Only a marker written by a
 * helper switch (`helper`), by this very pilot, on this branch, naming an effort that still exists (by name, and by id
 * when both have one) and still led by another pilot: a marker from an own switch (an effort handed over since), from
 * another pilot on a shared checkout, or naming a retired effort never overrides the trunk effort the pilot leads. The
 * caller still checks that it records here (effortOn). modeOf and find-work's modeOf read it alike. The marker's
 * `pilot` is who switched, never an effort's lead.
 */
export function helperMarked<E extends { name: string; id?: string; lead: string }>(marker: Marker | null, list: readonly E[], branch: string | null, pilot: string): E | null {
	if (!marker?.effort || !marker.helper || !pilot || marker.pilot !== pilot || !branch || marker.branch !== branch) return null;
	const e = list.find((x) => x.name === marker.effort && (!marker.id || !x.id || x.id === marker.id));
	return e && e.lead !== pilot ? e : null;
}

/**
 * `helper` is true when the switch went to an effort another pilot leads: this pilot helps on it, and its `meta.lead`
 * stays as it was (only a handover, `effort --assign`, changes it).
 */
export type Switched = { from: string | null; to: string | null; branch: string; switched: boolean; helper: boolean; left?: { branch: string; ahead: number; behind: number }[]; forwarded?: number; diverged?: { ahead: number; behind: number }; behind?: { count: number; why: string } };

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
			if (!ours()) return;
			const tmp = staged(file, `${JSON.stringify({ ...mine, thread })}\n`);
			try {
				renameBusySync(tmp, file);
			} catch (error) {
				rmSync(tmp, { force: true });
				throw error;
			}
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
 * the checkout can't move (uncommitted changes, a merge or rebase in progress, a dive on deck), when the effort is
 * unknown, or when the local branch named like the effort records elsewhere and holds commits its
 * record target lacks (repointing it would strand them). An effort another pilot leads is switched to as its helper (`helper`),
 * its lead unchanged; one worked on the trunk stays current for the helper by the marker. Makes the local branch when only origin has it,
 * `git switch`es, and records the marker (the rpc's `effort` event).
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
		// An effort another pilot leads (one worked on the trunk too): this pilot helps on it; its lead stays theirs (only a
		// handover changes it). The marker keeps a trunk one current for them (modeOf).
	}
	const helper = !!effort && effort.lead !== o.pilot;
	// Who switched, and as what: the marker keeps a helper's trunk effort current for them alone (helperMarked).
	const who: MarkerWho = { ...(effort?.id ? { id: effort.id } : {}), ...(o.pilot ? { pilot: o.pilot } : {}), helper };
	const mode = await modeOf(o, efforts);
	const from = mode.mode === "effort" ? mode.effort.name : null;
	const to = effort ? effort.name : null;
	let branch: string | null;
	// An effort worked on the trunk lands on current trunk, on a branch named for it (trunkLocalOf): one behind is
	// fast-forwarded to origin's trunk; when each such branch has diverged, a fresh one is made from origin's trunk and
	// they are left untouched (`left`), never landed on.
	const onTrunk = !!effort && effort.branch === trunk;
	const trunkRef = `refs/remotes/origin/${trunk}`;
	let fresh: string | null = null;
	let left: { branch: string; ahead: number; behind: number }[] = [];
	if (effort && onTrunk) {
		const t = await trunkLocalOf(o.main, effort, trunk);
		fresh = t.fresh;
		left = t.fresh ? t.diverged : [];
		branch = t.fresh ? null : t.branch;
	} else if (effort) branch = await localBranchOf(o.main, effort, efforts);
	else branch = (await out1(o.main, ["rev-parse", "-q", "--verify", `refs/heads/${trunk}`])) ? trunk : null;
	const leftOut = left.length ? { left } : {};
	const forwardTo = onTrunk ? trunkRef : undefined;
	if (branch && (await headBranch(o.main)) === branch) {
		// Already there: fast-forward only a checkout free to move; otherwise say how far behind it stays, and why.
		const ahead = opts.forward || onTrunk ? await forward(o.main, branch, await canMove(o.main), forwardTo) : {};
		if (mark) writeMarker(o.main, to, branch, who);
		return { from, to, branch, switched: false, helper, ...leftOut, ...ahead };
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
	let ahead: Awaited<ReturnType<typeof forwardRef>> = {};
	if (branch && (opts.forward || onTrunk)) ahead = await forwardRef(o.main, branch, forwardTo);
	let made: { local: string; oldSha: string | null; oldConfig: string[]; oldPush: string[] } | null = null;
	if (!branch) {
		const remoteBranch = effort ? effort.branch : trunk;
		// The switchover fetched already, under its network deadline (`fetched`): never an unbounded fetch here.
		if (!opts.fetched) await git(o.main, ["fetch", "-q", remote, `+refs/heads/${remoteBranch}:refs/remotes/origin/${remoteBranch}`]);
		if (!(await out1(o.main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${remoteBranch}`]))) throw new Error(`${remoteBranch} isn't on ${remote}: push it first`);
		const local = fresh ?? (effort ? effort.name : trunk);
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
		await setRecordTarget(o.main, local, remoteBranch, effort && !onTrunk && head && head !== trunk ? await isSplit(o.main, head) : null);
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
	if (mark) writeMarker(o.main, to, branch, who);
	const { from: _f, to: _t, ...forwarded } = ahead;
	return { from, to, branch, switched: true, helper, ...leftOut, ...forwarded };
}

/**
 * How `branch` stands against its upstream: null when it has none (or is a split home, whose upstream is the trunk).
 * `to` names the ref to stand it against instead (origin's trunk, for an effort worked on the trunk).
 */
async function against(main: string, branch: string, to?: string): Promise<{ ahead: number; behind: number; upstream: string } | null> {
	if (!to && (await isSplit(main, branch))) return null;
	const upstream = to ?? (await out1(main, ["rev-parse", "--symbolic-full-name", `${branch}@{upstream}`]));
	const counts = upstream ? await out1(main, ["rev-list", "--left-right", "--count", `refs/heads/${branch}...${upstream}`]) : null;
	if (!upstream || !counts) return null;
	const [ahead, behind] = counts.split(/\s+/).map(Number) as [number, number];
	return { ahead, behind, upstream };
}

/**
 * Fast-forwards a branch that isn't checked out to its upstream when strictly behind: its ref only (`update-ref` with
 * the old value, so a concurrent change fails it), never a diverged one (then it says by how much).
 */
async function forwardRef(main: string, branch: string, to?: string): Promise<{ forwarded?: number; diverged?: { ahead: number; behind: number }; from?: string; to?: string }> {
	const a = await against(main, branch, to);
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
async function forward(main: string, branch: string, blocked: string | null = null, to?: string): Promise<{ forwarded?: number; diverged?: { ahead: number; behind: number }; behind?: { count: number; why: string } }> {
	const a = await against(main, branch, to);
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

/** A dash's `meta.efforts` map: effort name to its lead. */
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
 * Applies a dash's `meta.efforts` (effort name to its lead): for each effort whose lead differs, one bookkeeping commit
 * on its branch's tip on origin changing only its lead, written `meta.lead` (a deprecated `meta.pilot` renamed where it
 * stands), and the plain push (never forced) that publishes it, for katy to run. Pushes nothing itself; `dryRun` builds
 * no commit.
 */
export async function assignEfforts(o: EffortOpts, dash: string, dryRun = false): Promise<{ dash: string; assigned: Assigned[] }> {
	const doc = findDoc(o.main, dash);
	if (!doc) throw new Error(`no doc ${dash} in ${o.main}`);
	const map = dashEfforts(doc.text);
	if (!map.size) throw new Error(`${doc.path} has no meta.efforts (effort: lead) to assign`);
	const remote = o.remote ?? "origin";
	const efforts = await readEfforts(o);
	const assigned: Assigned[] = [];
	for (const [name, lead] of map) {
		const e = efforts.find((x) => x.name === name);
		if (!e) {
			assigned.push({ effort: name, branch: "", from: "", to: lead, commit: null, command: null, skipped: "no effort of that name" });
			continue;
		}
		if (e.lead === lead) continue;
		const row: Assigned = { effort: name, branch: e.branch, from: e.lead, to: lead, commit: null, command: null };
		if (!dryRun) {
			const f = await git(o.main, ["fetch", "-q", remote, `+refs/heads/${e.branch}:refs/remotes/origin/${e.branch}`]);
			const tip = f.code === 0 ? await out1(o.main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${e.branch}^{commit}`]) : null;
			const text = tip ? await out1(o.main, ["show", `${tip}:${e.path}`]) : null;
			if (!tip || text === null) {
				assigned.push({ ...row, skipped: `${e.branch} on ${remote} has no ${e.path}` });
				continue;
			}
			row.commit = await bookkeepingCommit(o.main, tip, { files: new Map([[e.path, `${withLead(text, lead).replace(/\n*$/, "")}\n`]]), message: `feat(${name}): hand the ${name} effort to ${lead}\n` });
			row.command = `git -C ${o.main} push ${remote} ${row.commit}:refs/heads/${e.branch}`;
		}
		assigned.push(row);
	}
	return { dash: doc.path, assigned };
}

/**
 * What `--retire` answers. `via` is the branch the retire commit goes up on, never the trunk: its PR into the trunk lands
 * it (a hero whose trunk refuses direct pushes takes nothing else). `pushed` once origin's `via` holds the commit: then
 * the commands delete the effort's branches, and katy opens the PR. `then` says what to run next.
 */
export type Retired = { effort: string; branch: string; trunk: string; pr: string | null; commit: string | null; via: string; pushed: boolean; commands: string[]; then: string; landed?: boolean };

/** The branch an effort's retire commit goes up on, for its PR into the trunk. */
export const retireBranch = (name: string) => `nosedive/katy/retire/${name}`;

/**
 * What a retire deletes for a root: its own directory, only when that is `efforts/<name>` exactly; otherwise the root
 * file alone. A root kept elsewhere (a legacy one in `kb/`, or `efforts/<id>.md`) never takes its neighbours with it.
 */
export const rootRemoval = (path: string, name: string): string => (posix.dirname(path) === `efforts/${name}` ? `efforts/${name}` : path);

/**
 * The trunk commit (at `tip`) that retired effort `e`, or null: the newest commit deleting its root's path must be a
 * retire of its name (`root(<name>): retire the <name> effort…`, or the older `feat(<name>): …`), whatever sha the merge
 * gave it, and the root it deleted must carry `e`'s own id, so an earlier effort of the same name never counts.
 */
export async function retiredOnTrunk(main: string, tip: string, e: Pick<Effort, "name" | "id" | "path">): Promise<string | null> {
	const r = await git(main, ["log", "-1", "--format=%H", "--diff-filter=D", tip, "--", e.path]);
	const sha = r.code === 0 ? r.stdout.trim() : "";
	return sha && (await isRetireOf(main, sha, e)) ? sha : null;
}

/**
 * Whether commit `sha` is the retire of effort `e`: its subject is a retire of its name (`root(<name>): retire the
 * <name> effort…`, or the older `feat(<name>): …`), it deletes `e`'s root path, and the root it deleted carries `e`'s own
 * id, never an earlier effort's of the same name.
 */
export async function isRetireOf(main: string, sha: string, e: Pick<Effort, "name" | "id" | "path">): Promise<boolean> {
	const subject = await out1(main, ["log", "-1", "--format=%s", sha]);
	const n = e.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	if (!new RegExp(`^(?:root|feat)\\(${n}\\): retire the ${n} effort\\b`).test(subject ?? "")) return false;
	const deleted = await out1(main, ["diff", "--name-only", "--diff-filter=D", `${sha}^`, sha, "--", e.path]);
	if (deleted !== e.path) return false;
	const was = await git(main, ["show", `${sha}^:${e.path}`]);
	return was.code === 0 && /^id:[ \t]*["']?([^\s"']+)/m.exec(was.stdout)?.[1] === e.id;
}

/**
 * Retires an effort whose PR merged, in two runs, never pushing the trunk (a hero's trunk may refuse direct pushes, and
 * takes its commits by PR only). The first run builds one bookkeeping commit, `root(<name>): …`, on the trunk's tip
 * deleting its directory and its `roots:` line, and the plain push of it to its own branch (`retireBranch`), for a subagent
 * of katy's to run under the pilot's prompts. Run again once origin has that branch: the commit is found there (`pushed`),
 * its PR into the trunk is katy's to open (team.ts), and the commands delete the effort's branch and its local one.
 * `merged` says whether its PR merged (the PR provider asks); refused otherwise, and when the trunk doesn't hold its root yet.
 */
export async function retireEffort(o: EffortOpts, name: string, merged: { merged: boolean | null; pr: string | null; hint?: string }, dryRun = false): Promise<Retired> {
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(o.main);
	const e = (await readEfforts(o)).find((x) => x.name === name);
	if (!e) throw new Error(`no effort named ${name}`);
	if (merged.merged !== true) throw new Error(`${name}'s PR from ${e.branch} into ${trunk} hasn't merged${merged.hint ? ` (${merged.hint})` : ""}: an effort retires once its PR merges`);
	const via = retireBranch(name);
	if (via === trunk) throw new Error(`${trunk} is the trunk: katy never pushes it`);
	const base = { effort: name, branch: e.branch, trunk, pr: merged.pr, via };
	await must(o.main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`]);
	const tip = await must(o.main, ["rev-parse", "--verify", `refs/remotes/origin/${trunk}^{commit}`]);
	const onTrunk = (await effortsAt(o.main, tip)).find((x) => x.name === name);
	const deletes = async (more: string[] = []) => {
		const out = [...more, `git -C ${o.main} push ${remote} --delete ${e.branch}`];
		const local = await localBranchOf(o.main, e);
		if (local) out.push(`git -C ${o.main} branch -D ${local}`);
		return out;
	};
	const landed = async (commit: string, viaUp: boolean): Promise<Retired> => ({ ...base, commit, pushed: true, landed: true, commands: await deletes(viaUp ? [`git -C ${o.main} push ${remote} --delete ${via}`] : []), then: `${trunk} already retired ${name}: its root is gone from it, so there is no PR to open. The commands delete what is left (branch deletes): run them only on the pilot's word, in order, stopping at the first failure.` });
	const listed = await git(o.main, ["ls-remote", "--exit-code", remote, `refs/heads/${via}`]);
	if (listed.code !== 0 && listed.code !== 2) throw new Error(`can't read ${via} from ${remote}: ${listed.stderr.trim().split("\n").pop() || "git failed"}`);
	if (!onTrunk) {
		// The root is gone from the trunk. Landed only when THIS effort's retire took it: the trunk commit that deleted its
		// root is a retire of this name (by any merge: rebase, squash, fast-forward; new shas or not) and deleted this
		// effort's own root (its id), never an earlier effort's of the same name, nor a root the trunk never held.
		const gone = await retiredOnTrunk(o.main, tip, e);
		if (gone) return landed(gone, listed.code === 0);
		throw new Error(`${trunk} doesn't hold ${name}'s root yet: bring the merge in (fetch) and retire it after`);
	}
	// Run again once pushed: origin's `via`, no longer holding the root, is the retire commit, waiting for its PR.
	if (listed.code === 0) {
		await must(o.main, ["fetch", "-q", remote, `+refs/heads/${via}:refs/remotes/origin/${via}`]);
		const viaTip = await must(o.main, ["rev-parse", "--verify", `refs/remotes/origin/${via}^{commit}`]);
		// In the trunk, with the root still there: a stale branch an earlier effort of this name left, which a new retire
		// commit on the trunk's tip fast-forwards (below).
		if ((await git(o.main, ["merge-base", "--is-ancestor", viaTip, tip])).code !== 0) {
			// Off the trunk: it must be THIS effort's retire commit (an earlier effort of the same name may have left its own).
			if (!(await isRetireOf(o.main, viaTip, e))) throw new Error(`${via} on ${remote} isn't ${name}'s retire commit (a stale branch, or one still holding its root): delete it (git -C ${o.main} push ${remote} --delete ${via}, a branch delete, on the pilot's word) and retire again`);
			return { ...base, commit: viaTip, pushed: true, commands: await deletes(), then: `The retire commit is on ${via}: its PR into ${trunk} lands it, merged as ${trunk}'s branch policy says (rebase and fast-forward where it allows only that). The commands delete branches: run them only on the pilot's word, in order, stopping at the first failure.` };
		}
	}
	const again = `katy:effort --retire ${name} again: it opens the PR from ${via} into ${trunk} and gives the commands that delete ${e.branch}`;
	if (dryRun) return { ...base, commit: null, pushed: false, commands: [], then: `A dry run: no commit yet. A real run builds the retire commit and its push to ${via} (a branch of its own, never ${trunk}); run that push, then ${again}.` };
	const commit = await bookkeepingCommit(o.main, tip, { remove: [rootRemoval(onTrunk.path, name)], config: (c) => dropRootsLine(c, onTrunk.path), message: `root(${name}): retire the ${name} effort, its PR merged\n` });
	return { ...base, commit, pushed: false, commands: [`git -C ${o.main} push ${remote} ${commit}:refs/heads/${via}`], then: `Run the push (a branch of its own, never ${trunk}), then ${again}.` };
}

export type RetiredInto = Omit<Retired, "trunk" | "via" | "pushed" | "then" | "landed"> & { into: { effort: string; branch: string; tip: string }; run: string; warnings: string[]; hint?: string };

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
	for (const b of [...targets].filter(([b, t]) => branchOfRef(t) === branch || b === branch).map(([b]) => b).sort()) {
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
 * it plainly to the target's branch, delete the retiring branch and the idle local branches recording to it, for a
 * subagent of katy's to run under the pilot's prompts; warnings for the ones it leaves. Pushes nothing itself; `dryRun` builds no commit.
 */
export async function retireEffortInto(o: EffortOpts, name: string, into: string, dryRun = false): Promise<RetiredInto> {
	const remote = o.remote ?? "origin";
	if (isHeroMode(into) || into === name) throw new KatyError(`--into names ${isHeroMode(into) ? `${into}, the hero mode, which isn't an effort` : `${name} itself`}: name the effort ${name}'s branch was brought into`, 400, "invalid");
	const efforts = await readEfforts(o);
	const e = efforts.find((x) => x.name === name);
	if (!e) throw new KatyError(`no effort named ${name}`, 404, "missing");
	const t = efforts.find((x) => x.name === into);
	if (!t) throw new KatyError(`no effort named ${into} to retire ${name} into`, 404, "missing");
	// Katy never pushes the trunk (it may refuse direct pushes): an effort worked on the trunk is retired into by PR.
	const trunk = await trunkOf(o.main);
	if (t.branch === trunk) throw new KatyError(`${into} is on the trunk, ${trunk}, which katy never pushes: retire ${name} with --retire once its PR into ${trunk} merges`, 409, "trunk");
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
		commit = await bookkeepingCommit(o.main, tip, { remove: [rootRemoval(root.path, name)], config: (c) => dropRootsLine(c, root.path), message: `root(${name}): retire the ${name} effort into ${into}, its branch merged into ${t.branch}\n` });
		commands.push(`git -C ${o.main} push ${remote} ${commit}:refs/heads/${t.branch}`);
	}
	commands.push(`git -C ${o.main} push ${remote} --delete ${e.branch}`);
	const { deletes, warnings } = await holdersOf(o.main, e.branch, tip, into);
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
	const revs = ["HEAD", ...efforts.map((e) => `refs/remotes/origin/${e.branch}`), ...(await Promise.all(efforts.map((e) => localBranchOf(main, e, efforts)))).filter((b): b is string => !!b)];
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
