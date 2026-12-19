// An effort root's front matter, read one way for every reader (efforts.ts, find-work.ts): the kind, the lead rule
// (meta.lead, else the deprecated meta.pilot, warned of once per doc), the deprecated meta names still read, and meta
// read from the `meta:` block alone. A line parser: katy has no YAML library.

import { corePins, idOf, type KatyKind, kindForm, type KindForm, plain, rekindFix } from "./canonical-kind.ts";

export type Category = { key: string; label: string; hint: string };

/**
 * An effort's stage (design (shape), implement (build), verify (test), evaluate (monitor); design is the default): a
 * progression, forward one stage at a time on the dash's word.
 */
export const STAGES = ["design", "implement", "verify", "evaluate"] as const;
export type Stage = (typeof STAGES)[number];
/** A stage from meta.stage's text: `design` when absent or unknown (the kind's default). */
export const stageOf = (v: string | null | undefined): Stage => ((STAGES as readonly string[]).includes(v ?? "") ? (v as Stage) : "design");

/**
 * Katy's effort kind (.nosedive/kinds/01a25bfc-3708-7610-a3e8-ba64a97a03b1.md). Its current pin is core's, never katy's
 * own: corePins.get("effort"), the version and schema digest core recorded for the katy that runs, which its crud
 * writes. Literal kinds read as katy's: `katy:effort`, as katy first wrote roots, and the bridge cape's `bridge:effort`.
 */
export const EFFORT: KatyKind = { name: "effort", literal: ["katy:effort", "bridge:effort"] };

/** The effort kind's current schema digest as core says it, for a message: only a learnt pin makes a root stale. */
const currentSchema = () => corePins.get(EFFORT.name)?.schema ?? "unknown";

/**
 * How an effort root's front matter is of katy's effort kind: canonical (maybe stale), literal, foreign, bare, or none.
 * The one test of what is an effort root: any form but `none` is read as one. A `foreign` root (a bare `kind: effort`
 * another cape owns canonically) is read as before, but never warned of or named to re-kind: it isn't katy's to take.
 */
export const effortForm = (fm: string | null | undefined): KindForm => kindForm(fm, EFFORT);

/** What katy says of an effort root of the bare `kind: effort` with no canonical scope, and how to fix it. */
export function bareEffortMessage(path: string, id?: string): string {
	return `katy: effort root ${plain(path)} is of a bare kind effort with no owner's scope: make it katy's (${rekindFix(id || path, "effort")})`;
}

/** What katy says of an effort root pinning a schema other than the effort kind's current one, and how to re-pin it. */
export function staleEffortMessage(path: string, pinned: string, id?: string): string {
	return `katy: effort root ${plain(path)} pins katy's effort schema ${plain(pinned)}, not the current ${currentSchema()}: re-pin it (${rekindFix(id || path, "effort")})`;
}

/**
 * Where katy warns of an effort root of a bare `kind: effort` with no canonical scope, or pinning a stale schema:
 * stderr, once per doc (by its id, else its path) per process, however often it is read. The literal `katy:effort` is
 * never warned of here (katy:doctor names it), nor a foreign root. `warn` is swappable for tests.
 */
export const effortKindWarn = { warned: new Set<string>(), warn: (line: string) => void process.stderr.write(`${line}\n`) };

/** Warns, once per doc, when the effort root at `path` (front matter `fm`, of form `form`) is bare or stale. */
export function warnEffortKind(fm: string, path: string, form: KindForm = effortForm(fm)): void {
	const stale = form.form === "canonical" ? form.stale : null;
	if (form.form !== "bare" && !stale) return;
	const id = idOf(fm);
	const key = id || path;
	if (effortKindWarn.warned.has(key)) return;
	effortKindWarn.warned.add(key);
	effortKindWarn.warn(stale ? staleEffortMessage(path || key, stale, id) : bareEffortMessage(path || key, id));
}

/**
 * Whether an effort root needs re-kinding to the canonical form, and why: `bare` (no owner's scope), `stale` (an old
 * schema pinned), or `literal` (the legacy `katy:effort`, or the bridge cape's `bridge:effort`); null when it is current
 * or foreign (another cape's, never katy's to re-kind).
 */
export function rekindReason(form: EffortRoot["form"]): { why: "bare" | "stale" | "literal"; detail: string } | null {
	if (form.form === "bare") return { why: "bare", detail: "a bare kind: effort with no owner's scope" };
	if (form.form === "literal") return { why: "literal", detail: `the literal kind: ${form.kind}, the legacy form, still read` };
	if (form.form === "canonical" && form.stale) return { why: "stale", detail: `katy's effort kind pinning schema ${form.stale}, not the current ${currentSchema()}` };
	return null;
}

export const unq = (v: string) => v.replace(/^["']|["']$/g, "");

/** A doc's front matter, CRLF read as LF; "" when it has none. */
export const frontOf = (text: string | null | undefined) => (text ?? "").replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---(\n|$)/)?.[1] ?? "";

/**
 * The lines of a front matter's `meta:` block, its direct keys two spaces in (`  key: value`): only these are meta, so an
 * indented line elsewhere (a block-scalar gist, a link's rel) is never read or written as one.
 */
export function metaLines(fm: string): string {
	return fm.match(/^meta:[ \t]*\n((?:[ \t]+.*(?:\n|$))*)/m)?.[1] ?? "";
}

/**
 * An effort's meta.hero-pr: a PR's URL (GitHub's `/pull/<n>`, Azure DevOps's `/pullrequest/<n>`), its number read from
 * it; or, deprecated, the bare number alone (`bare`). Nothing for anything else.
 */
export function heroPrOf(raw: string): { heroPr: number | null; heroPrUrl: string | null; bare: boolean } {
	const v = raw.trim();
	// The kind's schema pattern, the same case-sensitive one: ^https://\S+/(pull|pullrequest)/[0-9]+/?$
	const url = v.match(/^https:\/\/\S+\/(?:pull|pullrequest)\/(\d+)\/?$/);
	const digits = url ? url[1]! : /^\d+$/.test(v) ? v : "";
	const n = Number(digits);
	const heroPr = digits && Number.isSafeInteger(n) && n > 0 ? n : null;
	return { heroPr, heroPrUrl: url && heroPr ? v : null, bare: !url && heroPr !== null };
}

/** One of an effort's merged PRs, as the deprecated `meta.past-prs` kept it: its URL, its number, the iteration it closed. */
export type PastPr = { url: string; number: number; iteration: number | null };

/**
 * The effort's last merged PR, as `katy:efforts` and `katy:pr` report it (`lastPr`): the newest `meta.iterations` entry
 * whose state is `merged` and that names a PR, `iteration` its `n`.
 */
export type LastPr = { number: number; url: string; state: "merged"; iteration: number | null };

/** The deprecated `meta.past-prs`' entries (`- url: <PR URL>` with `iteration: <n>`), newest first; one with no PR URL is skipped. */
export function pastPrsOf(block: string): PastPr[] {
	const list = block.match(/^ {2}past-prs:[ \t]*\n((?: {3,}.*(?:\n|$))*)/m)?.[1] ?? "";
	const out: PastPr[] = [];
	for (const m of list.matchAll(/^ {4}- url: (.+)\n(?: {6}iteration: (\d+)[ \t]*(?:\n|$))?/gm)) {
		const pr = heroPrOf(unq(m[1]!.trim()));
		if (!pr.heroPr || !pr.heroPrUrl) continue;
		const n = m[2] ? Number(m[2]) : NaN;
		out.push({ url: pr.heroPrUrl, number: pr.heroPr, iteration: Number.isSafeInteger(n) && n > 0 ? n : null });
	}
	return out;
}

/** An iteration's state in `meta.iterations`: `open` (written as no `state`), `merged`, or `closed` (its PR closed unmerged). */
export const ITERATION_STATES = ["open", "merged", "closed"] as const;
export type IterationState = (typeof ITERATION_STATES)[number];

/**
 * One `meta.iterations` entry: its number `n`, its PR (`hero-pr`, the URL, its number read from it; null for none), its
 * `state` and the date it `closed` (`YYYY-MM-DD`), else null.
 */
export type IterationEntry = { n: number; heroPr: number | null; heroPrUrl: string | null; state: IterationState; closed: string | null };

/** The meta keys of the old iteration form, deprecated since `meta.current-iteration` and `meta.iterations` (katy#324). */
export const LEGACY_ITERATION_KEYS = ["iteration", "hero-pr", "past-prs"] as const;

/**
 * An effort root's iterations, as read: `entries` newest first (by `n`), `n` the current entry's number and `current` the
 * number the root records (`meta.current-iteration`, else the deprecated `meta.iteration`; null when it names none).
 * `legacy` names the deprecated keys the root keeps, `bare` says its deprecated `meta.hero-pr` is a bare number.
 */
export type Iterations = { n: number; current: number | null; entries: IterationEntry[]; legacy: string[]; bare: boolean };

/** A positive integer from a meta value (quoted or not), else null. */
const posInt = (v: string | null | undefined): number | null => {
	const s = unq((v ?? "").trim());
	const n = Number(s);
	return /^\d+$/.test(s) && Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** `meta.iterations`' entries (`- n: <n>`, then `hero-pr`, `state`, `closed`), as written; one with no valid `n` is skipped. */
function iterationEntriesOf(block: string): IterationEntry[] {
	const list = block.match(/^ {2}iterations:[ \t]*\n((?: {3,}.*(?:\n|$))*)/m)?.[1] ?? "";
	const out: IterationEntry[] = [];
	for (const item of list.split(/^ {4}- /m).slice(1)) {
		const fields = new Map<string, string>();
		for (const [i, line] of item.split("\n").entries()) {
			// The first key rides the dash; the rest are the entry's own, six spaces in.
			const m = (i === 0 ? line : /^ {6}\S/.test(line) ? line.slice(6) : "").match(/^([a-z-]+):[ \t]*(.*?)[ \t]*$/);
			if (m) fields.set(m[1]!, unq(m[2]!));
		}
		const n = posInt(fields.get("n"));
		if (!n) continue;
		const raw = fields.get("hero-pr") ?? "";
		const pr = heroPrOf(raw === "null" || raw === "~" ? "" : raw);
		const state = (ITERATION_STATES as readonly string[]).includes(fields.get("state") ?? "") ? (fields.get("state") as IterationState) : "open";
		const closed = fields.get("closed");
		out.push({ n, heroPr: pr.heroPr, heroPrUrl: pr.heroPrUrl, state, closed: closed && closed !== "null" && closed !== "~" ? closed : null });
	}
	return out;
}

/** Entries newest first by `n`, the first of each `n` kept. */
const newestFirst = (list: IterationEntry[]): IterationEntry[] => {
	const seen = new Set<number>();
	return list.filter((e) => (seen.has(e.n) ? false : (seen.add(e.n), true))).sort((a, b) => b.n - a.n);
};

/**
 * An effort root's iterations from its `meta:` block. With `meta.iterations`, those (and `meta.current-iteration`, else
 * the newest entry) win and the deprecated keys are ignored, as `lead` wins over `pilot`. Without, they are built from
 * the deprecated keys: the current iteration (`meta.iteration`, else `fallback`, else one past the newest `past-prs`
 * entry, else 1) holding `meta.hero-pr`, then each `past-prs` entry as a merged iteration (one with no iteration takes
 * the number below the entry before it). A `hero-pr` that `past-prs` already holds is that merged PR, never the open one
 * (the drift a close by an older katy left behind: katy#324).
 */
export function iterationsOf(block: string, fallback: number | null = null): Iterations {
	const has = (k: string) => new RegExp(`^ {2}${k}:`, "m").test(block);
	const meta = (k: string) => block.match(new RegExp(`^ {2}${k}:[ \\t]*(.*)$`, "m"))?.[1]?.trim() ?? "";
	const legacy = LEGACY_ITERATION_KEYS.filter(has);
	if (has("iterations")) {
		const entries = newestFirst(iterationEntriesOf(block));
		const current = posInt(meta("current-iteration"));
		return { n: current ?? entries[0]?.n ?? fallback ?? 1, current, entries, legacy, bare: false };
	}
	const pr = heroPrOf(unq(meta("hero-pr")));
	const past = pastPrsOf(block);
	const current = posInt(meta("current-iteration")) ?? posInt(meta("iteration"));
	const n = current ?? fallback ?? Math.max(0, ...past.map((p) => p.iteration ?? 0)) + 1;
	const merged = !!pr.heroPrUrl && past.some((p) => p.url === pr.heroPrUrl);
	const open: IterationEntry = { n, heroPr: merged ? null : pr.heroPr, heroPrUrl: merged ? null : pr.heroPrUrl, state: "open", closed: null };
	const byN = new Map<number, IterationEntry>([[n, open]]);
	let below = n;
	for (const p of past) {
		const at = p.iteration ?? Math.max(1, below - 1);
		below = at;
		const there = byN.get(at);
		// The open entry gives way to a merged PR of its own number only when it holds no other PR.
		if (there && !(there === open && (!open.heroPrUrl || open.heroPrUrl === p.url))) continue;
		byN.set(at, { n: at, heroPr: p.number, heroPrUrl: p.url, state: "merged", closed: null });
	}
	return { n, current, entries: newestFirst([...byN.values()]), legacy, bare: pr.bare };
}

/** The current entry's PR (`heroPr`, `heroPrUrl`) unless it merged, and `lastPr`: the newest merged entry naming a PR. */
export function prsOf(its: Pick<Iterations, "n" | "entries">): { heroPr: number | null; heroPrUrl: string | null; lastPr: LastPr | null } {
	const cur = its.entries.find((e) => e.n === its.n);
	const open = cur && cur.state !== "merged" ? cur : null;
	const last = its.entries.find((e) => e.state === "merged" && e.heroPr !== null && e.heroPrUrl !== null);
	return { heroPr: open?.heroPr ?? null, heroPrUrl: open?.heroPrUrl ?? null, lastPr: last ? { number: last.heroPr!, url: last.heroPrUrl!, state: "merged", iteration: last.n } : null };
}

/**
 * Where katy warns of an effort root that names its lead by the deprecated `meta.pilot` alone: stderr, once per doc (by
 * its id, else its path) per process, however often it is read. `warn` is swappable for tests.
 */
export const legacyLead = { warned: new Set<string>(), warn: (line: string) => void process.stderr.write(`${line}\n`) };

/** Warns, once per doc (`doc`: its id, else its path), that the effort root at `path` has `meta.pilot` and no `meta.lead`. */
export function warnLegacyLead(doc: string, path = doc): void {
	if (legacyLead.warned.has(doc)) return;
	legacyLead.warned.add(doc);
	legacyLead.warn(`katy: effort root ${plain(path)}${doc !== path ? ` (${plain(doc)})` : ""} names its lead as meta.pilot, which is deprecated: rename it meta.lead (a later katy drops the fallback)`);
}

/**
 * An effort root as read from its doc: `lead` is its meta.lead (else the deprecated meta.pilot; lead wins when both are
 * set); `branch` its meta.hero-branch (else the deprecated meta.branch); `iterations` its `meta.iterations` (newest
 * first; built from the deprecated meta.iteration, meta.hero-pr and meta.past-prs when it has none: iterationsOf),
 * `currentIteration` the iteration it records (`meta.current-iteration`, else meta.iteration), `heroPr` and `heroPrUrl`
 * the current iteration's PR unless it merged (a bare number, deprecated, gives no URL) and `lastPr` the newest merged
 * one; `deprecated` names the meta keys written in a deprecated form (`pilot`, `branch`, a bare `hero-pr`) and
 * `legacyIterations` the deprecated iteration keys it keeps; `findWork` its own `meta.find-work` list; `goals` the docs it
 * links `goals.feat`; `form` how its kind is written (canonical, maybe stale; literal; bare).
 */
export type EffortRoot = { name: string; id: string; kind: string; gist: string; lead: string; branch: string; heroPr: number | null; heroPrUrl: string | null; lastPr: LastPr | null; currentIteration: number | null; iterations: IterationEntry[]; legacyIterations: string[]; deprecated: string[]; stage: Stage; findWork: Category[]; goals: string[]; form: Exclude<KindForm, { form: "none" }> };

/**
 * An effort root's front matter (`path`: where it lives, for the deprecation warning), or null when the doc isn't one:
 * not of an effort kind, or with no name, branch or lead. Meta keys are read from the `meta:` block only. A root naming
 * its lead by `meta.pilot` alone is read, and warned of once per doc; so is one of a bare `kind: effort` with no katy
 * scope, or pinning a stale schema (the literal `katy:effort` is read with no warning).
 */
export function readEffortRoot(text: string, path: string): EffortRoot | null {
	const fm = frontOf(text);
	const form = effortForm(fm);
	if (form.form === "none") return null;
	const top = (k: string) => unq(fm.match(new RegExp(`^${k}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const block = metaLines(fm);
	const meta = (k: string) => unq(block.match(new RegExp(`^  ${k}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const name = top("name");
	const branch = meta("hero-branch") || meta("branch");
	const lead = meta("lead") || meta("pilot");
	if (!name || !branch || !lead) return null;
	const its = iterationsOf(block);
	const prs = prsOf(its);
	const deprecated = [...(!meta("lead") ? ["pilot"] : []), ...(!meta("hero-branch") ? ["branch"] : []), ...(its.bare ? ["hero-pr"] : [])];
	if (!meta("lead")) warnLegacyLead(top("id") || path, path || top("id"));
	warnEffortKind(fm, path, form);
	const findWork: Category[] = [];
	// Only `meta.find-work`'s own rows: its lines run until the next direct meta key.
	const list = block.match(/^  find-work:[ \t]*\n((?: {3,}.*(?:\n|$))*)/m)?.[1] ?? "";
	for (const m of list.matchAll(/^ {4}- key: (.+)\n {6}label: (.+)\n {6}hint: (.+)$/gm)) findWork.push({ key: unq(m[1]!.trim()), label: unq(m[2]!.trim()), hint: unq(m[3]!.trim()) });
	const goals: string[] = [];
	for (const m of fm.matchAll(/^ {2}- (\S+\.md):\n {6}rel: goals\.feat\s*$/gm)) goals.push(m[1]!);
	return { name, id: top("id"), kind: top("kind"), gist: top("gist").replace(/\\"/g, '"'), lead, branch, ...prs, currentIteration: its.current, iterations: its.entries, legacyIterations: its.legacy, deprecated, stage: stageOf(meta("stage")), findWork, goals, form };
}
