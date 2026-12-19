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

/**
 * The effort's last merged PR, as `katy:efforts` and `katy:pr` report it (`lastPr`): the newest `meta.iterations` entry
 * whose state is `merged` and that names a PR, `iteration` its `n`.
 */
export type LastPr = { number: number; url: string; state: "merged"; iteration: number | null };

/**
 * The items of the block list under the direct meta key `key`, each its keys and values (unquoted), in order. A list's
 * dashes may stand at any indent past the key's, an indentless list's at the key's own (`  - `), and an item's keys
 * come in any order, as YAML allows; a line that isn't `key: value` is kept in `odd`, so a writer can refuse what it
 * couldn't read. A value on the key's own line (a flow-style list, `key: [{...}]`) isn't read: it is `odd` too, unless
 * it is empty (`[]`, `null`, `~`). An item's key with no value followed by its own block list (`- <value>` lines, at
 * the key's indent or deeper) has those values in `lists`, the item's at the same index; its value in `items` is "".
 * `quoted` names, per item, the keys whose value was written in quotes: a YAML string, whatever it holds. No list: none.
 */
export function listItems(block: string, key: string): { items: Map<string, string>[]; lists: Map<string, string[]>[]; quoted: Set<string>[]; odd: string[] } {
	const lines = block.split("\n");
	const at = lines.findIndex((l) => new RegExp(`^ {2}${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:(?:[ \\t]|$)`).test(l));
	const items: Map<string, string>[] = [];
	const lists: Map<string, string[]>[] = [];
	const quoted: Set<string>[] = [];
	const odd: string[] = [];
	if (at < 0) return { items, lists, quoted, odd };
	const inline = lines[at]!.slice(key.length + 3).trim();
	if (inline && !["[]", "null", "~"].includes(inline)) return { items, lists, quoted, odd: [lines[at]!] };
	let dash = -1;
	// The item's key whose block list the lines below may hold: its name and indent.
	let nested: { key: string; indent: number } | null = null;
	for (let i = at + 1; i < lines.length; i++) {
		const line = lines[i]!;
		const indent = line.match(/^ */)![0].length;
		if (!line.trim()) continue;
		if (indent < 2 || (indent === 2 && !line.startsWith("  - "))) break;
		const item = line.slice(indent).match(/^- (.*)$/);
		if (nested && item && indent >= nested.indent && indent > dash) {
			const list = lists[lists.length - 1]!;
			list.set(nested.key, [...(list.get(nested.key) ?? []), unq(item[1]!.trim())]);
			continue;
		}
		nested = null;
		if (item && (dash < 0 || indent === dash)) {
			dash = indent;
			items.push(new Map());
			lists.push(new Map());
			quoted.push(new Set());
		} else if (dash < 0 || indent <= dash) {
			odd.push(line);
			continue;
		}
		const text = item && indent === dash ? item[1]! : line.trim();
		const kv = text.match(/^([A-Za-z0-9_-]+):[ \t]*(.*?)[ \t]*$/);
		// A key given twice in one item: YAML would keep one of them, so neither is taken as read.
		if (kv && !items[items.length - 1]!.has(kv[1]!)) {
			items[items.length - 1]!.set(kv[1]!, unq(kv[2]!));
			if (/^["']/.test(kv[2]!)) quoted[quoted.length - 1]!.add(kv[1]!);
			if (!kv[2]) nested = { key: kv[1]!, indent: item && indent === dash ? dash + 2 : indent };
		} else odd.push(line);
	}
	return { items, lists, quoted, odd };
}

/** An iteration's state in `meta.iterations`: `open` (written as no `state`), `merged`, or `closed` (its PR closed unmerged). */
export const ITERATION_STATES = ["open", "merged", "closed"] as const;
export type IterationState = (typeof ITERATION_STATES)[number];

/**
 * One `meta.iterations` entry: its number `n`, its PR (`hero-pr`, the URL, its number read from it; null for none), its
 * `state`, the date it `closed` (`YYYY-MM-DD`), else null, and `workPrs`, the PRs it brings in the scopes' repos
 * (`work-prs`, each a PR URL, in the order written; none when it lists none).
 */
export type IterationEntry = { n: number; heroPr: number | null; heroPrUrl: string | null; state: IterationState; closed: string | null; workPrs: string[] };

/**
 * The meta keys of the old iteration form (katy#324). Katy no longer reads or writes them: `katy:doctor` names a root
 * that keeps them, to convert by hand to `meta.current-iteration` and `meta.iterations`.
 */
export const LEGACY_ITERATION_KEYS = ["iteration", "hero-pr", "past-prs"] as const;

/**
 * An effort root's iterations, as read from `meta.current-iteration` and `meta.iterations` alone: `entries` newest first
 * (by `n`), `n` the current entry's number (`current`, else the newest entry, else `fallback`, else 1) and `current` the
 * number the root records (null when it names none). `legacy` names the old keys the root still keeps, unread; `unconverted` says it keeps them and neither new key.
 * `unkept` says what the entries can't hold (a second entry for one number, a value or line katy can't read): a rewrite
 * would drop it, so writers refuse (rewritable).
 */
export type Iterations = { n: number; current: number | null; entries: IterationEntry[]; legacy: string[]; unconverted: boolean; unkept: string[] };

/** The date pattern `meta.iterations` keeps `closed` in, the kind's schema's. */
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A positive integer from a meta value (quoted or not), else null. */
const posInt = (v: string | null | undefined): number | null => {
	const s = unq((v ?? "").trim());
	const n = Number(s);
	return /^\d+$/.test(s) && Number.isSafeInteger(n) && n > 0 ? n : null;
};

const ENTRY_KEYS = new Set(["n", "hero-pr", "state", "closed", "work-prs"]);

/** A PR URL as the kind's schema takes one (`hero-pr`'s and `work-prs`' pattern, case-sensitive). */
const PR_URL = /^https:\/\/\S+\/(?:pull|pullrequest)\/[0-9]+\/?$/;

/**
 * A flow list's items, split only at commas outside quotes, as YAML reads them (a plain item can't hold a comma in a flow
 * list; a quoted one can). Each item trimmed, and a whole-quoted one unquoted; one whose quotes don't close is kept as
 * written, so it fails the PR-URL check rather than being read as something else.
 */
function flowItems(flow: string): string[] {
	const items: string[] = [];
	let at = 0;
	let quote: string | null = null;
	for (let i = 0; i <= flow.length; i++) {
		const c = flow[i];
		if (quote) {
			if (c === quote) quote = null;
		} else if (c === '"' || c === "'") quote = c;
		else if (c === "," || c === undefined) {
			const item = flow.slice(at, i).trim();
			items.push(/^(["']).*\1$/s.test(item) && item.length >= 2 ? item.slice(1, -1) : item);
			at = i + 1;
		}
	}
	if (quote) items.push(flow.slice(at).trim());
	return items;
}

/**
 * An entry's `work-prs`: its block list (`lists`), else a flow one on the key's line (`[<url>, <url>]`), else none
 * (absent, `[]`, `null`, `~`). Each value unquoted; what isn't a PR URL, a value given twice or a value katy can't read
 * is named in `unkept`, so a rewrite refuses rather than drops it. A value written in quotes (`quoted`) is a YAML
 * string, whatever it holds, never a list: it is named too, so katy never rewrites a string as a list.
 */
function workPrsOf(raw: string | undefined, list: string[] | undefined, quoted: boolean, what: string, unkept: string[]): string[] {
	const v = (raw ?? "").trim();
	if (quoted) {
		unkept.push(`${what}: its work-prs ${JSON.stringify(v)}, a quoted string, not a list`);
		return [];
	}
	let given: string[] = list ?? [];
	if (!list && v && !["[]", "null", "~"].includes(v)) {
		const flow = v.match(/^\[(.*)\]$/)?.[1];
		if (flow === undefined) {
			unkept.push(`${what}: its work-prs ${JSON.stringify(v)}, not a list`);
			return [];
		}
		given = flow.trim() ? flowItems(flow) : [];
	}
	const out: string[] = [];
	for (const url of given) {
		if (!PR_URL.test(url)) unkept.push(`${what}: its work-prs ${JSON.stringify(url)}, not a PR URL`);
		else if (out.includes(url)) unkept.push(`${what}: its work-prs ${JSON.stringify(url)}, listed twice`);
		else out.push(url);
	}
	return out;
}

/**
 * `meta.iterations`' entries (`n`, `hero-pr`, `state`, `closed`, `work-prs`, in any order), as written. What an entry
 * can't keep is named in `unkept`: no valid `n`, a key the kind doesn't declare, a `hero-pr` that isn't a PR URL, a
 * `state` not open, merged or closed, a `closed` that isn't a date, a `work-prs` value that isn't a PR URL or is listed
 * twice, or a line the list parser couldn't read.
 */
function iterationEntriesOf(block: string): { entries: IterationEntry[]; unkept: string[] } {
	const { items, lists, quoted, odd } = listItems(block, "iterations");
	const entries: IterationEntry[] = [];
	const unkept = odd.map((l) => `the line ${JSON.stringify(l.trim())} in meta.iterations`);
	for (const [i, fields] of items.entries()) {
		const n = posInt(fields.get("n"));
		const what = `meta.iterations entry ${fields.get("n") ?? "with no n"}`;
		if (!n) {
			unkept.push(`${what}: no n`);
			continue;
		}
		for (const k of fields.keys()) if (!ENTRY_KEYS.has(k)) unkept.push(`${what}: its ${k}`);
		// Only work-prs holds a list: a list under another key is a value katy can't read.
		for (const k of lists[i]!.keys()) if (k !== "work-prs" && ENTRY_KEYS.has(k)) unkept.push(`${what}: its ${k}, a list`);
		const workPrs = workPrsOf(fields.get("work-prs"), lists[i]!.get("work-prs"), quoted[i]!.has("work-prs"), what, unkept);
		const raw = fields.get("hero-pr") ?? "";
		const empty = raw === "" || raw === "null" || raw === "~";
		const pr = heroPrOf(empty ? "" : raw);
		if (!empty && !pr.heroPrUrl) unkept.push(`${what}: its hero-pr ${JSON.stringify(raw)}, not a PR URL`);
		const given = fields.get("state");
		const state = (ITERATION_STATES as readonly string[]).includes(given ?? "") ? (given as IterationState) : "open";
		if (given !== undefined && state !== given) unkept.push(`${what}: its state ${JSON.stringify(given)}`);
		const closed = fields.get("closed");
		const date = closed && DATE.test(closed) ? closed : null;
		if (closed && !date && closed !== "null" && closed !== "~") unkept.push(`${what}: its closed ${JSON.stringify(closed)}, not a date`);
		entries.push({ n, heroPr: pr.heroPrUrl ? pr.heroPr : null, heroPrUrl: pr.heroPrUrl, state, closed: date, workPrs });
	}
	return { entries, unkept };
}

/** Entries newest first by `n`; a second entry for an `n` is named in `unkept`, never silently dropped. */
const newestFirst = (list: IterationEntry[], unkept: string[]): IterationEntry[] => {
	const seen = new Set<number>();
	const kept = list.filter((e) => {
		if (!seen.has(e.n)) return seen.add(e.n), true;
		unkept.push(`a second meta.iterations entry for ${e.n}`);
		return false;
	});
	return kept.sort((a, b) => b.n - a.n);
};

/**
 * An effort root's iterations from its `meta:` block: `meta.current-iteration` and `meta.iterations` alone. The old
 * `iteration`, `hero-pr` and `past-prs` are never read (`legacy` only names them): a root that keeps only those has no
 * iterations until it is converted by hand (`unconverted`: it keeps old keys and neither new one). A `current-iteration`
 * katy can't read (a trailing comment, or its value on the next line) is named in `unkept`, as is any entry it can't
 * hold, so a rewrite refuses rather than drops it.
 */
export function iterationsOf(block: string, fallback: number | null = null): Iterations {
	const has = (k: string) => new RegExp(`^ {2}${k}:`, "m").test(block);
	const meta = (k: string) => block.match(new RegExp(`^ {2}${k}:[ \\t]*(.*)$`, "m"))?.[1]?.trim() ?? "";
	const legacy = LEGACY_ITERATION_KEYS.filter(has);
	const read = has("iterations") ? iterationEntriesOf(block) : { entries: [], unkept: [] };
	const raw = meta("current-iteration");
	if (has("current-iteration") && !["", "null", "~"].includes(raw) && posInt(raw) === null) read.unkept.push(`meta.current-iteration: ${JSON.stringify(raw)}, which katy can't read`);
	if (/^ {2}current-iteration:[ \t]*\n {3,}\S/m.test(block)) read.unkept.push("meta.current-iteration's value on the line below it, which katy can't read");
	const entries = newestFirst(read.entries, read.unkept);
	const current = posInt(raw);
	const unconverted = legacy.length > 0 && !has("iterations") && !has("current-iteration");
	return { n: current ?? entries[0]?.n ?? fallback ?? 1, current, entries, legacy, unconverted, unkept: read.unkept };
}

/**
 * Throws, naming why, when a writer of `meta.iterations` must not touch the root: it keeps what the entries can't hold
 * (`unkept`), which a rewrite would drop; or it is `unconverted`, still on the old keys alone, where a new record beside
 * them would disagree with them. Fix the root by hand first. Every writer of `meta.iterations` calls it.
 */
export function rewritable(its: Pick<Iterations, "unkept" | "unconverted" | "legacy">, path = "the effort root"): void {
	if (its.unconverted) throw new Error(`${path} keeps meta.${its.legacy.join(", meta.")} and no meta.iterations, so it isn't rewritten: katy no longer reads the old keys, and a new record beside them would disagree with them; convert it by hand first (meta.current-iteration, and one meta.iterations entry per iteration), as katy:doctor says`);
	if (its.unkept.length) throw new Error(`${path} keeps what meta.iterations can't hold, so it isn't rewritten: ${its.unkept.join("; ")}; fix it by hand (one entry per iteration, each n, hero-pr as a PR URL or null, state, closed as YYYY-MM-DD, work-prs as a list of PR URLs, each once)`);
}

/**
 * The PRs the effort's current iteration brings in its scopes' repos: the `work-prs` of the `meta.iterations` entry
 * `meta.current-iteration` names (else the newest), from a doc's text. None when the root has no such entry or it lists
 * none. Scopes' `prs:` are never read (katy#340).
 */
export function currentWorkPrs(text: string): string[] {
	const its = iterationsOf(metaLines(frontOf(text)));
	return its.entries.find((e) => e.n === its.n)?.workPrs ?? [];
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
 * first), `currentIteration` its `meta.current-iteration`, `heroPr` and `heroPrUrl` the current iteration's PR unless
 * it merged and `lastPr` the newest merged one; `deprecated` names the meta keys written in a deprecated form (`pilot`,
 * `branch`) and `legacyIterations` the old iteration keys it still keeps, unread (iterationsOf); `findWork` its own `meta.find-work` list; `goals` the docs it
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
	const deprecated = [...(!meta("lead") ? ["pilot"] : []), ...(!meta("hero-branch") ? ["branch"] : [])];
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
