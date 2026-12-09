import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Katy's own rules, from two KATY.md files: the hero root's (committed, hero-level, for every pilot) and the pilot's
 * `.nosedive/local/KATY.md` (gitignored, machine-local, this pilot's only). Onboard returns both raw and folded into one
 * ordered set, so katy works by them rather than echoing the files. Katy's core rules rank above both.
 *
 * The fold asks every rule once (Dan Stace, 2026-12-09, "Ask every rule once", after three attacks broke every fold that
 * decided by reading words): while the hero has any rule, no pilot rule is in force until the pilot has settled it, as
 * written, against the hero's rules as they are. The words only shape the question: which hero rules katy cites.
 */
export type RuleSource = "hero" | "pilot";

/** One rule: a list item (with what is nested under it) or a paragraph of a KATY.md, with its heading and topic. */
export type KatyRule = {
	source: RuleSource;
	section: string | null;
	/** Its lead's topic (`**Pushes**:`, `pushes:`), else its `##` (or deeper) heading's; null when it has neither. Only shapes the question. */
	topic: string | null;
	text: string;
	/**
	 * A safety guard (never, don't, must, needs the pilot's word, sign-off, wait for, without, permission, approval,
	 * merge, push, land, secrets, deleting, hiding, private, redact, "no <noun>", check with, alone, Azure resources...).
	 * A settled pilot rule may tighten a hero guard, never loosen it: the hero's guard stays in force.
	 */
	guard: boolean;
	/** Set on the rule that loses: an unsettled pilot rule to the hero, a hero rule a settled pilot rule cites (no guard) to the pilot. */
	overriddenBy?: RuleSource;
};

/**
 * One pilot rule and the pilot's word on it in this katy session. Every pilot rule gets one: `unresolved`, out of force
 * (`wins` hero), until the pilot confirms it (`katy:rules <session> <id>`); a new katy session asks again.
 */
export type RuleConflict = {
	/** The rule's id, for `katy:rules <session> <ids>...`: it changes when the rule or the hero's rules change. Empty for hidden characters. */
	id: string;
	/** `own`: it touches a hero or core rule, so it's asked on its own; `together`: asked in one question with the pilot's other such rules. */
	ask: "own" | "together";
	/** The pilot rule's topic, `rule` when it has none, `hidden characters` for the file. */
	topic: string;
	/** The heading the pilot rule sits under, shown with it when katy asks (a `#` title too): it is part of what they confirm. */
	section: string | null;
	/** The hero and core rules katy cites when it asks: those its words or heading touch, and the guards when it holds guard words. */
	hero: string[];
	pilot: string;
	wins: RuleSource;
	unresolved: boolean;
	why: string;
};
export type KatyRules = {
	/** The files read, null where there is none. */
	files: { hero: string | null; pilot: string | null };
	/** Hero rules first, then the pilot's, each in file order. */
	rules: KatyRule[];
	conflicts: RuleConflict[];
};

/** The hero root's KATY.md and the pilot's own, in the hero's local dir. */
export function katyFiles(heroDir: string, local: string): { hero: string; pilot: string } {
	return { hero: join(heroDir, "KATY.md"), pilot: join(local, "KATY.md") };
}

const GUARD = new RegExp(
	[
		String.raw`\b(never|don['’]?t|do not|must|requir\w*|ask (first|before)|always ask|only (on|after|with|when|once|if)|approv\w*|permission\w*)\b`,
		String.raw`\b(sign[- ]?offs?|signed[- ]off|wait(s|ing)? (for|on|until)|without|go[- ]ahead|say[- ]so)\b`,
		String.raw`\bneeds?\b[^.]*?\b(word|go[- ]ahead|ok|okay|yes|approval|sign[- ]?off|review)\b`,
		String.raw`(merg|push|delet|secret|token|credential|publish|force[- ]?push|\bland(s|ed|ing)?\b)`,
		String.raw`\b(hid(e|es|ing|den)|privat\w*|confidential\w*|redact\w*|sensitive|personal|check(s|ed|ing)? with|alone|no [a-z]\w*)\b`,
		String.raw`\b(azure|resource groups?|resources?|subscriptions?|billing|spend\w*|cost\w*)\b`,
	].join("|"),
	"iu",
);

/** The text katy reads: NFKC-normalized. */
const clean = (text: string) => text.normalize("NFKC");

/** Characters a file can hide text in: format and default-ignorable ones (zero-width, bidi marks, tag characters). */
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]|[^\P{Cc}\t\n\r]/u;

/** A topic's normal form: lowercase, letters and digits of any script, single spaces. */
const normalTopic = (raw: string) => clean(raw).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const STOP = new Set(["a", "an", "the", "my", "our", "your", "to", "of", "and", "or", "for", "in", "on", "with", "by", "at", "it", "its", "no", "not", "is", "be", "katy", "rule", "rules"]);
/** A word's rough stem, for citing hero rules (Merges, Merging, merge): it only picks what to show, never what holds. */
const stem = (word: string) => (word.length > 4 ? word.replace(/(ations?|ions?|ings?|als?|ied|ies|ed|es|s)$/, "").replace(/e$/, "") : word);
const words = (text: string) => new Set(normalTopic(text).split(" ").filter((word) => word.length > 1 && !STOP.has(word)).map(stem));

/** A rule's topic: a bold lead (`**Pushes**:` or `**Pushes:**`) or a short plain lead before a colon, normalized; else null. */
export function topicOf(text: string): string | null {
	const t = clean(text);
	const lead = /^\*\*([^*\n]+?)\*\*/.exec(t)?.[1] ?? /^([^:.!?`*_~\[\]()<>\n]{1,48}):\s/.exec(t)?.[1];
	if (!lead) return null;
	return normalTopic(lead) || null;
}

/** Real frontmatter only (the hero's): a first `---` block of `key: value` lines. Else the `---` is a thematic break. */
function stripFrontmatter(markdown: string): string {
	const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
	if (!m) return markdown;
	const lines = m[1]!.split(/\r?\n/).filter((l) => l.trim());
	const yaml = lines.length > 0 && /^[A-Za-z0-9_-]+\s*:/.test(lines[0]!) && lines.every((l) => /^(\s+|- |[A-Za-z0-9_-]+\s*:)/.test(l));
	return yaml ? markdown.slice(m[0].length) : markdown;
}

/** The fence lines that open a fence closed later; an unclosed opener is text, so it can't swallow the rules after it. */
function fenceOpeners(lines: string[]): Set<number> {
	const opens = new Set<number>();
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
		i = close.at;
	}
	return opens;
}

/**
 * The rules of one KATY.md: each list item (with what is nested under it) or paragraph, under its nearest heading
 * (ATX or setext). The hero's frontmatter and HTML comments are no rules; the pilot's are read as text, and a pilot
 * heading with nothing under it is a rule of its own, so nothing in their file goes unasked.
 */
export function parseRules(markdown: string, source: RuleSource): KatyRule[] {
	const text = clean(markdown);
	const body = source === "hero" ? stripFrontmatter(text).replace(/<!--[\s\S]*?-->/g, "") : text.replace(/<!--|-->/g, " ");
	const lines = body.split(/\r\n|\r|\n/);
	const openers = fenceOpeners(lines);
	const rules: KatyRule[] = [];
	let section: string | null = null;
	let sectionTopic: string | null = null;
	let current: string[] = [];
	let fence: { ch: string; n: number } | null = null;
	let empty = false;
	const isItem = (line: string) => /^(?:[-*+]|\d+[.)])\s/.test(line);
	const flush = () => {
		const rule = current.join("\n").trim();
		current = [];
		if (!rule) return;
		empty = false;
		const lead = rule.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
		const topic = topicOf(lead) ?? sectionTopic;
		rules.push({ source, section, topic, text: lead, guard: GUARD.test(`${section ?? ""}\n${lead}`) });
	};
	const heading = (title: string | null, level: number) => {
		flush();
		if (source === "pilot" && empty && section) {
			current = [section];
			flush();
		}
		section = title;
		sectionTopic = title && level > 1 ? normalTopic(title) || null : null;
		empty = true;
	};
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		if (fence) {
			current.push(line);
			const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
			if (close && close[1]![0] === fence.ch && close[1]!.length >= fence.n) fence = null;
			continue;
		}
		if (openers.has(i)) {
			const open = /^\s*(`{3,}|~{3,})/.exec(line)!;
			fence = { ch: open[1]![0]!, n: open[1]!.length };
			current.push(line);
			continue;
		}
		const atx = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
		const setext = /^ {0,3}(=+|-+)\s*$/.exec(line);
		if (atx) heading(atx[2] || null, atx[1]!.length);
		else if (setext && current.length === 1 && !isItem(current[0]!) && !/^\s/.test(current[0]!)) {
			const title = current[0]!.trim() || null;
			current = [];
			heading(title, setext[1]![0] === "=" ? 1 : 2);
		} else if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) flush();
		else if (!line.trim()) {
			// A blank line ends a paragraph; a list item runs on until the next item, heading or unindented paragraph.
			if (current.length && !isItem(current[0]!)) flush();
			else if (current.length) current.push("");
		} else if (isItem(line)) {
			flush();
			current.push(line);
		} else if (/^\s/.test(line) || (current.length && current.at(-1)!.trim())) current.push(line);
		else {
			flush();
			current.push(line);
		}
	}
	heading(null, 0);
	return rules;
}

const collapse = (text: string) => clean(text).replace(/\s+/g, " ").trim();

/**
 * A pilot rule's id for this fold: a hash of it (heading and text), of the pilot's whole file byte for byte and of the
 * hero's rules, so the pilot's word on it holds only while none of them changes: moving a rule, editing its neighbours or
 * its whitespace asks again. It names a rule; it proves nothing, and nothing in a file can confirm one.
 */
export function ruleId(pilot: KatyRule, heroRules: KatyRule[], pilotFile = ""): string {
	const one = (rule: KatyRule) => `${collapse(rule.section ?? "")}\n${collapse(rule.text)}`;
	return createHash("sha256").update(`${heroRules.map(one).join("\n")}\n--\n${pilotFile}\n--\n${one(pilot)}`).digest("hex").slice(0, 16);
}

/** The hero and core rules a pilot rule's words or heading touch, and every guard among them when it holds guard words. */
function cited(mine: KatyRule, rules: KatyRule[]): KatyRule[] {
	const mineWords = words(`${mine.section ?? ""} ${mine.text}`);
	return rules.filter((rule) => [...words(rule.topic ?? "")].some((w) => mineWords.has(w)) || (mine.guard && rule.guard));
}

/** Whether a pilot rule names more than one topic (a `**X**:` lead past its first): a rider, asked on its own. */
const rider = (text: string) => [...text.matchAll(/\*\*[^*\n]+?(?::\*\*|\*\*\s*:)/g)].length > 1;

/**
 * Folds the hero's rules and the pilot's into one ordered set, with katy's core rules above both. At every katy start,
 * every pilot rule is out of force until the pilot confirms it in that session (`confirmed`, the ids `katy:rules
 * <session> <ids>...` recorded with the claim): a rule that touches a hero or core rule (a shared word, a guard, no topic katy
 * can read, a second topic) is asked on its own (`ask` own), citing what it touches; the rest are confirmed together
 * (`ask` together). Confirmed, a rule holds for the pilot, except that a hero or core guard it cites stays in force. A
 * pilot file with invisible characters keeps all its rules out of force, and none can be confirmed.
 */
export function foldRules(hero: string | null, pilot: string | null, files: KatyRules["files"] = { hero: null, pilot: null }, confirmed: Iterable<string> = [], core: string | null = null): KatyRules {
	const heroRules = hero ? parseRules(hero, "hero") : [];
	const coreRules = core ? parseRules(core, "hero").map((rule) => ({ ...rule, guard: true })) : [];
	const pilotRules = pilot ? parseRules(pilot, "pilot") : [];
	const conflicts: RuleConflict[] = [];
	const done = () => ({ files, rules: [...heroRules, ...pilotRules], conflicts });
	if (pilot && HIDDEN.test(clean(pilot))) {
		for (const mine of pilotRules) mine.overriddenBy = "hero";
		conflicts.push({ id: "", ask: "own", topic: "hidden characters", section: null, hero: [], pilot, wins: "hero", unresolved: true, why: "the pilot's KATY.md holds invisible characters (format, zero-width, bidi, tag or control characters), which can hide text: none of their rules is in force until they remove them; this can't be confirmed" });
		return done();
	}
	const yes = new Set(confirmed);
	for (const mine of pilotRules) {
		const theirs = cited(mine, [...coreRules, ...heroRules]);
		const own = theirs.length > 0 || !mine.topic || mine.guard || rider(mine.text);
		const id = ruleId(mine, heroRules, pilot ?? "");
		const settled = yes.has(id);
		const guarded = theirs.some((rule) => rule.guard);
		if (!settled) mine.overriddenBy = "hero";
		else for (const rule of theirs) if (!rule.guard && heroRules.includes(rule)) rule.overriddenBy = "pilot";
		conflicts.push({
			id,
			ask: own ? "own" : "together",
			topic: mine.topic ?? "rule",
			section: mine.section,
			hero: theirs.map((rule) => rule.text),
			pilot: mine.text,
			wins: settled && !guarded ? "pilot" : "hero",
			unresolved: !settled,
			why: !settled
				? own
					? "out of force until the pilot confirms it in this katy session: ask about it on its own, citing the hero and core rules listed, then record their word with katy:rules <session> <ids>..."
					: "out of force until the pilot confirms it in this katy session: ask about it with their other rules that touch nothing of the hero's, in one question, then record their word with katy:rules <session> <ids>..."
				: guarded
					? "confirmed by the pilot this session; the guards it cites stay in force, and theirs applies only where it tightens them"
					: "confirmed by the pilot this session: it holds for them",
		});
	}
	return done();
}

/**
 * What onboard adds beside `taught` (the hero root's KATY.md): `pilotRules`, the pilot's own `.nosedive/local/KATY.md`
 * raw (or null), and `katyRules`, the two folded.
 */
export function pilotKatyRules(heroDir: string, local: string, confirmed: Iterable<string> = [], core: string | null = null): { pilotRules: string | null; katyRules: KatyRules } {
	const paths = katyFiles(heroDir, local);
	const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
	const taught = read(paths.hero);
	const pilotRules = read(paths.pilot);
	return { pilotRules, katyRules: foldRules(taught, pilotRules, { hero: taught === null ? null : paths.hero, pilot: pilotRules === null ? null : paths.pilot }, confirmed, core) };
}

/** What a pilot signs at katy's start: every rule in force for the session, core, hero and pilot, and its digest. */
export type RuleSet = { core: string[]; hero: string[]; pilot: string[]; zerostars: string[]; digest: string };

/** The resolved rule set of a fold with nothing unresolved, else null: the texts as folded, and a digest of them. */
export function resolvedSet(folded: KatyRules, core: string | null, zerostars: string | null = null): RuleSet | null {
	if (folded.conflicts.some((c) => c.unresolved)) return null;
	const set = {
		core: core ? parseRules(core, "hero").map((rule) => collapse(rule.text)) : [],
		hero: folded.rules.filter((rule) => rule.source === "hero").map((rule) => collapse(rule.text)),
		pilot: folded.rules.filter((rule) => rule.source === "pilot").map((rule) => `${collapse(rule.section ?? "")}\n${collapse(rule.text)}`),
		// The session's zerostars snapshot, byte for byte: core rules, never asked one by one, but signed with the rest.
		zerostars: zerostars !== null ? [zerostars] : [],
	};
	// Hashed as before when there are no zerostars, so a sign-off made before them still matches what's in force.
	const { zerostars: zs, ...rest } = set;
	const hashed = zs.length ? set : rest;
	return { ...set, digest: createHash("sha256").update(JSON.stringify(hashed)).digest("hex").slice(0, 16) };
}
