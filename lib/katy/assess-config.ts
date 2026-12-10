// The hero's opt-in to katy's quality assessment (goal katy-quality-assessment, katy-md-section; Dan Stace, 2026-12-10:
// "can we base this on a section in a hero's katy.md file, so it's opt-in and covers the parameters of the assessment?
// and maybe that doc can link to past reports. so katy sees how it is performing"). A `## Quality assessment` section in
// the hero root's KATY.md holds the parameters as simple list items, and its `### Reports` lists past reports, newest
// first. Pure text in, text out: assess.ts reads it from git (the trunk's for the config, the target branch's for the
// reports) and writes it back by plumbing.

export const SECTION_TITLE = "Quality assessment";
export const DEFAULT_CADENCE_DAYS = 14;
export const DEFAULT_BUDGET_MS = 8 * 60_000;

/** What a hero adds to opt in: the parameters, each optional, with values a reader can copy. */
export const TEMPLATE = [
	"## Quality assessment",
	"",
	"- **Repos**: app, api",
	"- **Adopted**: 2026-11-01",
	"- **Cadence**: 14d",
	"- **Reports to**: quality",
	"- **Budget**: 8m",
	"",
	"### Reports",
	"",
].join("\n");

/** What each parameter means, for the refusal's hint. */
export const TEMPLATE_HELP: Record<string, string> = {
	Repos: "repo docs' names or ids, comma-separated (leave out for every implementation repo doc)",
	Adopted: "YYYY-MM-DD, the day pilots began relying on katy: the baseline is the 90 days before it",
	Cadence: "how often it is due: 14d (the default), 2w, 7 days",
	"Reports to": "the branch reports land on, or an effort's name for its branch (a perpetual effort such as quality); leave out for the trunk",
	Budget: "the pull's time budget: 8m (the default), 20m, 1h",
};

export type QualityConfig = {
	/** Repo docs' names or ids; null for the default (every implementation repo doc). */
	repos: string[] | null;
	/** The baseline cut, YYYY-MM-DD; null to fall back (the newest assessment's, then when katy came). */
	adopted: string | null;
	cadenceDays: number;
	/** A branch or an effort's name; null for the trunk. */
	reportsTo: string | null;
	budgetMs: number;
	/** Lines it couldn't read, each with the default it used instead. */
	warnings: string[];
};

export type ReportLink = { assessed: string; name: string; path: string; line: string };

export type Section = {
	/** Line indexes: the heading, and the first line past the section. */
	start: number; end: number; level: number;
	lines: string[];
};

const split = (text: string) => text.replace(/\r\n?/g, "\n").split("\n");
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const titleIs = (title: string, want: string) => title.replace(/[*_`]/g, "").trim().toLowerCase() === want.toLowerCase();

/**
 * The lines inside code fences, as the rules fold reads them (pilot-rules.ts takes this very helper): a fence opens on
 * three or more backticks or tildes and closes on a line of the same character at least as long; one never closed is
 * plain text.
 */
export function fencedLines(lines: readonly string[]): { opens: Set<number>; inside: Set<number> } {
	const opens = new Set<number>();
	const inside = new Set<number>();
	const closes: { at: number; ch: string; n: number }[] = [];
	lines.forEach((line, at) => {
		const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
		if (close) closes.push({ at, ch: close[1]![0]!, n: close[1]!.length });
	});
	let from = 0;
	for (let i = 0; i < lines.length; i++) {
		const open = /^\s*(`{3,}|~{3,})/.exec(lines[i]!);
		if (!open) continue;
		while (from < closes.length && closes[from]!.at <= i) from++;
		const close = closes.slice(from).find((c) => c.ch === open[1]![0] && c.n >= open[1]!.length);
		if (!close) continue;
		opens.add(i);
		for (let j = i; j <= close.at; j++) inside.add(j);
		i = close.at;
	}
	return { opens, inside };
}

/**
 * The `## Quality assessment` section of a KATY.md: a level-2 heading of that title (any case), outside code fences, up
 * to the next heading of level 1 or 2; null with none. Only level 2, so a heading can't swallow the rest of the file.
 */
export function findSection(text: string | null | undefined): Section | null {
	if (!text) return null;
	const lines = split(text);
	const { inside } = fencedLines(lines);
	let start = -1;
	for (let i = 0; i < lines.length; i++) {
		if (inside.has(i)) continue;
		const h = HEADING.exec(lines[i]!);
		if (!h) continue;
		const level = h[1]!.length;
		if (start >= 0 && level <= 2) return { start, end: i, level: 2, lines: lines.slice(start, i) };
		if (start < 0 && level === 2 && titleIs(h[2]!, SECTION_TITLE)) start = i;
	}
	return start >= 0 ? { start, end: lines.length, level: 2, lines: lines.slice(start) } : null;
}

/** A section's lines outside its code fences, by index within the section. */
const unfenced = (section: Section) => {
	const { inside } = fencedLines(section.lines);
	return (i: number) => !inside.has(i);
};

/** A parameter's key, as the section may spell it, to its canonical name. */
const KEYS: [RegExp, keyof Omit<QualityConfig, "warnings" | "cadenceDays" | "budgetMs"> | "cadence" | "budget" | "reports"][] = [
	[/^(?:repos?|repositories|repo docs?)$/, "repos"],
	[/^(?:adopted(?: on)?|adoption(?: date)?|baseline(?: until| cut)?|since|katy since)$/, "adopted"],
	[/^(?:cadence|every|interval|frequency)$/, "cadence"],
	[/^(?:reports? to|reports? target|target(?: branch)?|branch|effort|reports? branch|reports? on)$/, "reportsTo"],
	[/^(?:(?:time )?budget|timeout|time limit)$/, "budget"],
	[/^(?:reports|past reports)$/, "reports"],
];

/** One list item's key and value: `- **Key**: value`, `- **Key:** value`, `- Key: value`, `* key = value`. */
function keyValue(line: string): { key: string; value: string } | null {
	const m = /^[-*+]\s+(?:\*\*|__)?([A-Za-z][A-Za-z ]{0,30}?)\s*(?:(?:\*\*|__)\s*[:=]|[:=]\s*(?:\*\*|__)?)\s*(.*)$/.exec(line.trim());
	if (!m) return null;
	return { key: m[1]!.trim().toLowerCase().replace(/\s+/g, " "), value: m[2]!.trim() };
}

/** A value without its markdown dressing: backticks, quotes, a trailing period or comment. */
const plain = (value: string) => value.replace(/\s+(?:#|\/\/).*$/, "").replace(/^[`"'*_]+|[`"'*_]+$/g, "").replace(/\.$/, "").trim();

const DAY = 86_400_000;
/** A real day: `2026-02-30` isn't one (Date.parse would roll it into March). */
const isDay = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && Number.isFinite(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text;

/** `14d`, `2w`, `14 days`, `14`: days, or null. */
export function parseCadence(value: string): number | null {
	const m = /^(\d+(?:\.\d+)?)\s*(d|days?|w|wks?|weeks?)?$/i.exec(plain(value));
	if (!m) return null;
	const n = Number(m[1]) * (/^w/i.test(m[2] ?? "") ? 7 : 1);
	return Number.isInteger(n) && n >= 1 && n <= 365 ? n : null;
}

/** `8m`, `90s`, `1h`, `20 minutes`, `8` (minutes): ms, or null. Between 10 seconds and 4 hours. */
export function parseBudget(value: string): number | null {
	const m = /^(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?)?$/i.exec(plain(value));
	if (!m) return null;
	const unit = (m[2] ?? "m").toLowerCase();
	const ms = Number(m[1]) * (unit.startsWith("s") ? 1000 : unit.startsWith("h") ? 3_600_000 : 60_000);
	return ms >= 10_000 && ms <= 4 * 3_600_000 ? Math.round(ms) : null;
}

/** A branch name git would take (check-ref-format's rules, as far as a line of text can show them), or null. */
export function branchName(value: string): string | null {
	const v = plain(value).replace(/^refs\/heads\//, "");
	if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v)) return null;
	// `HEAD` and a full ref (`refs/tags/...`) aren't branches: a push there would land somewhere else.
	if (v === "HEAD" || v.startsWith("refs/")) return null;
	if (/\.\.|\/\/|\/\.|@\{|\.lock(?:\/|$)|[/.]$/.test(v) || v.length > 200) return null;
	return v;
}

/** The section's parameters, each read robustly: what it can't read is a warning, and the default stands. */
export function parseConfig(section: Section): QualityConfig {
	const out: QualityConfig = { repos: null, adopted: null, cadenceDays: DEFAULT_CADENCE_DAYS, reportsTo: null, budgetMs: DEFAULT_BUDGET_MS, warnings: [] };
	let sub = false;
	const open = unfenced(section);
	for (const [n, raw] of section.lines.entries()) {
		if (n === 0 || !open(n)) continue;
		const h = HEADING.exec(raw);
		if (h) {
			// Parameters sit directly under the section; a subsection (`### Reports`) holds no parameter.
			sub = true;
			continue;
		}
		// Top-level list items only: nested ones are a Reports list's.
		if (sub || /^\s/.test(raw)) continue;
		const kv = keyValue(raw);
		if (!kv) continue;
		const hit = KEYS.find(([re]) => re.test(kv.key))?.[1];
		const say = (what: string) => out.warnings.push(`${raw.trim()}: ${what}`);
		if (!hit) {
			say(`katy reads no parameter "${kv.key}" (it reads Repos, Adopted, Cadence, Reports to and Budget)`);
			continue;
		}
		const value = plain(kv.value);
		if (hit === "reports") {
			if (value) say("Reports is the list of past reports, under it: no value here");
			continue;
		}
		if (!value) {
			say("no value: the default stands");
			continue;
		}
		if (hit === "repos") {
			const list = value.split(/[,;\s]+/).map((r) => r.replace(/^[`"']+|[`"']+$/g, "")).filter(Boolean);
			if (list.length === 1 && /^(?:all|every|\*|default)$/i.test(list[0]!)) continue;
			out.repos = [...new Set(list)];
		} else if (hit === "adopted") {
			const day = /\d{4}-\d{2}-\d{2}/.exec(value)?.[0];
			if (day && isDay(day)) out.adopted = day;
			else say("not a day (YYYY-MM-DD): the baseline falls back to the newest assessment's, then to when katy came");
		} else if (hit === "cadence") {
			const days = parseCadence(value);
			if (days) out.cadenceDays = days;
			else say(`not a cadence (14d, 2w; 1 to 365 days): ${DEFAULT_CADENCE_DAYS} days stand`);
		} else if (hit === "budget") {
			const ms = parseBudget(value);
			if (ms) out.budgetMs = ms;
			else say(`not a budget (8m, 90s, 1h; 10 seconds to 4 hours): ${DEFAULT_BUDGET_MS / 60_000} minutes stand`);
		} else if (hit === "reportsTo") {
			if (/^(?:the )?trunk$/i.test(value)) continue;
			const branch = branchName(value);
			if (branch) out.reportsTo = branch;
			else say("not a branch or effort name: reports go to the trunk");
		}
	}
	return out;
}

/** Where the section's Reports list is: after a `Reports` subheading, or under a `- **Reports**:` item. */
function reportsAt(section: Section): { kind: "heading" | "item"; at: number; end: number } | null {
	const lines = section.lines;
	const open = unfenced(section);
	for (let i = 1; i < lines.length; i++) {
		if (!open(i)) continue;
		const h = HEADING.exec(lines[i]!);
		if (h && titleIs(h[2]!, "Reports")) {
			let end = i + 1;
			while (end < lines.length && !(open(end) && HEADING.exec(lines[end]!))) end++;
			return { kind: "heading", at: i, end };
		}
		const kv = !/^\s/.test(lines[i]!) ? keyValue(lines[i]!) : null;
		if (kv && /^(?:reports|past reports)$/.test(kv.key) && !plain(kv.value)) {
			let end = i + 1;
			while (end < lines.length && (/^\s+\S/.test(lines[end]!) || (!lines[end]!.trim() && /^\s+\S/.test(lines[end + 1] ?? "")))) end++;
			return { kind: "item", at: i, end };
		}
	}
	return null;
}

/** The section's past reports, as listed (newest first): each item with a day and a link to a `.md` doc. */
export function parseReports(section: Section | null): ReportLink[] {
	if (!section) return [];
	const where = reportsAt(section);
	if (!where) return [];
	const out: ReportLink[] = [];
	for (const raw of section.lines.slice(where.at + 1, where.end)) {
		if (!/^\s*[-*+]\s/.test(raw)) continue;
		const link = /\[([^\]\n]+)\]\(\s*<?([^)\s>]+\.md)>?\s*\)/.exec(raw);
		const day = /\b(\d{4}-\d{2}-\d{2})\b/.exec(raw)?.[1];
		if (!link || !day || !isDay(day)) continue;
		const path = link[2]!.replace(/^\.?\//, "");
		// A path that climbs out of the hero, or names a scheme, is no report of this hero's.
		if (/(?:^|\/)\.\.(?:\/|$)|^[a-z][a-z0-9+.-]*:/i.test(path)) continue;
		out.push({ assessed: day, name: link[1]!.trim(), path, line: raw.trim() });
	}
	return out;
}

/** The section's text without its Reports list: the config, as the trunk holds it, for a target branch that has none. */
export function configText(section: Section): string {
	const where = reportsAt(section);
	const lines = where ? [...section.lines.slice(0, where.at), ...section.lines.slice(where.end)] : section.lines;
	return lines.join("\n").replace(/\n+$/, "");
}

/**
 * KATY.md with `item` (one list item's text, without its marker) first in its section's Reports list: under the Reports
 * subheading or item, else a new `### Reports` at the section's end. A KATY.md with no section gets `fallback` (the
 * trunk's section, its config) appended first; with neither, null: nothing to link from.
 */
export function addReport(text: string | null, item: string, fallback: string | null): string | null {
	const out = addReportLf(text, item, fallback);
	// A CRLF KATY.md stays CRLF: the commit touches only the lines it adds.
	return out !== null && text && /\r\n/.test(text) ? out.replace(/\n/g, "\r\n") : out;
}

function addReportLf(text: string | null, item: string, fallback: string | null): string | null {
	let base = text ?? "";
	let section = findSection(base);
	if (!section) {
		if (!fallback) return null;
		base = `${base.replace(/\n*$/, "")}${base.trim() ? "\n\n" : ""}${fallback.replace(/\n+$/, "")}\n`;
		section = findSection(base);
		if (!section) return null;
	}
	const lines = split(base);
	const where = reportsAt(section);
	if (!where) {
		// A new Reports subheading at the section's end, one level under it.
		let end = section.end;
		while (end > section.start + 1 && !lines[end - 1]!.trim()) end--;
		const sub = "#".repeat(Math.min(section.level + 1, 6));
		const add = ["", `${sub} Reports`, "", `- ${item}`];
		const rest = lines.slice(section.end);
		lines.splice(end, section.end - end, ...add, ...(rest.length && rest.some((l) => l.trim()) ? [""] : []));
		return finish(lines);
	}
	const at = section.start + where.at;
	const end = section.start + where.end;
	const indent = where.kind === "item" ? "  " : "";
	// Before the first existing item, else right under the heading or item (after one blank line for a heading).
	let first = -1;
	for (let i = at + 1; i < end; i++) if (/^\s*[-*+]\s/.test(lines[i]!)) { first = i; break; }
	if (first >= 0) {
		const lead = /^(\s*)/.exec(lines[first]!)![1]!;
		lines.splice(first, 0, `${lead}- ${item}`);
	} else if (where.kind === "heading") {
		let i = at + 1;
		while (i < end && !lines[i]!.trim()) i++;
		lines.splice(at + 1, i - (at + 1), "", `- ${item}`, ...(i < lines.length ? [""] : []));
	} else lines.splice(at + 1, 0, `${indent}- ${item}`);
	return finish(lines);
}

const finish = (lines: string[]) => `${lines.join("\n").replace(/\n+$/, "")}\n`;

/** The section's line range in KATY.md text, for the rules fold to leave out: [start, end) of its lines, or null. */
export function sectionRange(text: string): [number, number] | null {
	const s = findSection(text);
	return s ? [s.start, s.end] : null;
}

