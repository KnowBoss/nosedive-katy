// An effort root's front matter, read one way for every reader (efforts.ts, find-work.ts): the kind, the lead rule
// (meta.lead, else the deprecated meta.pilot, warned of once per doc), the deprecated meta names still read, and meta
// read from the `meta:` block alone. A line parser: katy has no YAML library.

export type Category = { key: string; label: string; hint: string };

/**
 * An effort's stage (design (shape), implement (build), verify (test), evaluate (monitor); design is the default): a
 * progression, forward one stage at a time on the dash's word.
 */
export const STAGES = ["design", "implement", "verify", "evaluate"] as const;
export type Stage = (typeof STAGES)[number];
/** A stage from meta.stage's text: `design` when absent or unknown (the kind's default). */
export const stageOf = (v: string | null | undefined): Stage => ((STAGES as readonly string[]).includes(v ?? "") ? (v as Stage) : "design");

/** The kind an effort root's `kind:` names: katy's (`katy:effort`, or `effort` as crud writes a cape's kind), or the bridge cape's `bridge:effort`, read the same until re-kinded. */
export const EFFORT_KIND = /^kind:\s*(?:(?:katy|bridge):)?effort\s*$/m;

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
 * Where katy warns of an effort root that names its lead by the deprecated `meta.pilot` alone: stderr, once per doc (by
 * its id, else its path) per process, however often it is read. `warn` is swappable for tests.
 */
export const legacyLead = { warned: new Set<string>(), warn: (line: string) => void process.stderr.write(`${line}\n`) };

/** Warns, once per doc (`doc`: its id, else its path), that the effort root at `path` has `meta.pilot` and no `meta.lead`. */
export function warnLegacyLead(doc: string, path = doc): void {
	if (legacyLead.warned.has(doc)) return;
	legacyLead.warned.add(doc);
	// The id and path come from a committed doc: control characters are dropped before they reach a terminal.
	const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
	legacyLead.warn(`katy: effort root ${plain(path)}${doc !== path ? ` (${plain(doc)})` : ""} names its lead as meta.pilot, which is deprecated: rename it meta.lead (a later katy drops the fallback)`);
}

/**
 * An effort root as read from its doc: `lead` is its meta.lead (else the deprecated meta.pilot; lead wins when both are
 * set); `branch` its meta.hero-branch (else the deprecated meta.branch); `heroPr` and `heroPrUrl` from meta.hero-pr (a
 * bare number, deprecated, gives no URL); `deprecated` names the meta keys written in a deprecated form (`pilot`,
 * `branch`, `hero-pr`); `findWork` its own `meta.find-work` list; `goals` the docs it links `goals.feat`.
 */
export type EffortRoot = { name: string; id: string; kind: string; gist: string; lead: string; branch: string; heroPr: number | null; heroPrUrl: string | null; deprecated: string[]; stage: Stage; findWork: Category[]; goals: string[] };

/**
 * An effort root's front matter (`path`: where it lives, for the deprecation warning), or null when the doc isn't one:
 * not of an effort kind, or with no name, branch or lead. Meta keys are read from the `meta:` block only. A root naming
 * its lead by `meta.pilot` alone is read, and warned of once per doc.
 */
export function readEffortRoot(text: string, path: string): EffortRoot | null {
	const fm = frontOf(text);
	if (!fm || !EFFORT_KIND.test(fm)) return null;
	const top = (k: string) => unq(fm.match(new RegExp(`^${k}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const block = metaLines(fm);
	const meta = (k: string) => unq(block.match(new RegExp(`^  ${k}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const name = top("name");
	const branch = meta("hero-branch") || meta("branch");
	const lead = meta("lead") || meta("pilot");
	if (!name || !branch || !lead) return null;
	const pr = heroPrOf(meta("hero-pr"));
	const deprecated = [...(!meta("lead") ? ["pilot"] : []), ...(!meta("hero-branch") ? ["branch"] : []), ...(pr.bare ? ["hero-pr"] : [])];
	if (!meta("lead")) warnLegacyLead(top("id") || path, path || top("id"));
	const findWork: Category[] = [];
	// Only `meta.find-work`'s own rows: its lines run until the next direct meta key.
	const list = block.match(/^  find-work:[ \t]*\n((?: {3,}.*(?:\n|$))*)/m)?.[1] ?? "";
	for (const m of list.matchAll(/^ {4}- key: (.+)\n {6}label: (.+)\n {6}hint: (.+)$/gm)) findWork.push({ key: unq(m[1]!.trim()), label: unq(m[2]!.trim()), hint: unq(m[3]!.trim()) });
	const goals: string[] = [];
	for (const m of fm.matchAll(/^ {2}- (\S+\.md):\n {6}rel: goals\.feat\s*$/gm)) goals.push(m[1]!);
	return { name, id: top("id"), kind: top("kind"), gist: top("gist").replace(/\\"/g, '"'), lead, branch, heroPr: pr.heroPr, heroPrUrl: pr.heroPrUrl, deprecated, stage: stageOf(meta("stage")), findWork, goals };
}
