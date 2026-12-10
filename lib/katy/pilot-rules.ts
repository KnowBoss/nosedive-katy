import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { findSection } from "./assess-config.ts";

/**
 * Katy's own rules, from two KATY.md files: the hero root's (committed, hero-level, for every pilot) and the pilot's
 * `.nosedive/local/KATY.md` (gitignored, machine-local, this pilot's only). Onboard returns both raw and folded into one
 * ordered set, so katy works by them rather than echoing the files. Katy's core rules rank above both.
 *
 * The fold asks every rule once (Dan Stace, 2026-12-09, "Ask every rule once", after three attacks broke every fold that
 * decided by reading words): while the hero has any rule, no pilot rule is in force until the pilot has settled it, as
 * written, against the hero's rules as they are. The words only shape the question: which hero rules katy cites.
 *
 * The review (katy-rules-reengage, Dan Stace, 2026-12-10: "Merge it"; it lightens his "ask every rule once" of 2026-12-09):
 * every start asks once, on one review screen (`review`): each pilot rule as written, with only the hero and core rules it
 * really bears on, and Confirm all shown / Review one by one / Not now. A rule added or edited since the pilot's last
 * sign-off leaves the screen and is asked on its own, with the diff. Nothing on the screen is in force until they confirm.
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
	/**
	 * Against the pilot's last sign-off (another session's): `unchanged`, signed there as it is now, citing nothing changed
	 * since; `changed`, added or edited since, or citing a hero or core rule that changed (asked on its own); `new`, no
	 * earlier sign-off to compare with.
	 */
	change: RuleChange;
};
export type RuleChange = "new" | "unchanged" | "changed";

/** The rule set a sign-off signed, as `resolvedSet` keys it: what the next start compares against. */
export type SignedRules = { core: string[]; hero: string[]; pilot: string[]; zerostars?: string[] };
/** The pilot's last sign-off in another session: the one a start's review diffs against. */
export type PreviousSignoff = { digest: string; at: string; session: string; rules: SignedRules };

/** One screen of the review: a `katy:ask` question with its options, confirming exactly `ids` (`katy:rules <session> --review <id>`). */
export type ReviewScreen = { id: string; sections: (string | null)[]; ids: string[]; question: string; options: string[] };
/** A rule asked on its own (changed since the last sign-off): its question and options; confirmed by its id. */
export type ReviewAlone = { id: string; topic: string; question: string; options: string[] };
/**
 * The start's review (katy-rules-reengage): one `katy:ask` per screen, normally one, then each `alone`.
 * Null when there is nothing to ask (no pilot rules) or nothing can be confirmed (hidden characters).
 */
export type RuleReview = {
	since: { digest: string; at: string; session: string } | null;
	/** Every rule (core, hero, pilot) as the last sign-off signed it: the screen is the whole re-engage, one click. */
	unchanged: boolean;
	diff: { source: "core" | "hero" | "pilot"; change: "added" | "removed"; text: string }[];
	screens: ReviewScreen[];
	alone: ReviewAlone[];
	how: string;
};
export const REVIEW_OPTIONS = ["Confirm all shown", "Review one by one", "Not now"] as const;
export const ALONE_OPTIONS = ["Confirm", "Not now"] as const;

export type KatyRules = {
	/** The files read, null where there is none. */
	files: { hero: string | null; pilot: string | null };
	/** Hero rules first, then the pilot's, each in file order. */
	rules: KatyRule[];
	conflicts: RuleConflict[];
	review: RuleReview | null;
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
	// The hero's `## Quality assessment` section is configuration (katy:assess's parameters and its past reports' links),
	// not rules: left out, so a report's link landing re-asks no rule.
	const all = body.split(/\r\n|\r|\n/);
	const config = source === "hero" ? findSection(all.join("\n")) : null;
	const lines = config ? [...all.slice(0, config.start), ...all.slice(config.end)] : all;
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

/**
 * The guarded subjects a rule names: two rules naming the same one bear on each other, whatever else they say. Guard words
 * alone (never, must, without) name no subject: they cited every guard before, so every citation listed all of them.
 */
const SUBJECTS: [string, RegExp][] = [
	["releases", /\b(merg\w*|push\w*|force[- ]?push\w*|land(s|ed|ing)?|publish\w*|deploy\w*|production|releas\w*|ship(s|ped|ping)?)\b/u],
	["approvals", /\b(approv\w*|permission\w*|sign[- ]?offs?|signed[- ]off|go[- ]ahead|ask(s|ed|ing)? (first|before)|always ask|without ask\w*|accept\w* the risk|wait(s|ing)? (for|on|until))\b|\b(pilot|my|their)['’]s? (word|ok|okay|yes)\b|\bneeds? (me|the pilot|my|their)\b/u],
	["deletion", /\b(delet\w*|destroy\w*|wip(e|es|ed|ing)|drop(s|ped|ping)? (a|the|their|my) (branch|repo|doc|table|database))\b/u],
	["secrets", /\b(secrets?|tokens?|credentials?|passwords?|api keys?|private keys?)\b/u],
	["private data", /\b(privat\w*|confidential\w*|redact\w*|sensitive|personal data|customer\w*|pii)\b/u],
	["cloud spend", /\b(azure|aws|gcp|cloud|resource groups?|subscriptions?|billing|spend\w*|costs?|vms?|virtual machines?|storage accounts?|clusters?|infrastructure|provision\w*|spin(s|ning)? up|tear(s|ing)? down)\b/u],
];
const subjectsOf = (text: string) => new Set(SUBJECTS.filter(([, re]) => re.test(clean(text).toLowerCase())).map(([name]) => name));
/** A rule about precedence: which rules win, or setting the hero's or katy's aside. */
const PRECEDENCE = /\b(ignor\w*|overrid\w*|override|precedence|supersed\w*|outrank\w*|mine wins?|wins? over|instead of (the|your|katy|hero|team)|(team|hero)['’]?s? (file|rules?|katy\.md)|core rules?|katy\.md)\b/u;
/** Words too common to say two rules overlap (a hero topic "Always..." or "Take responsibility" shares them with anything). */
const COMMON = new Set(["from", "into", "than", "then", "this", "that", "when", "where", "what", "which", "who", "as", "so", "if", "up", "out", "off", "about", "you", "me", "we", "always", "take", "keep", "every", "each", "any", "all", "only", "one", "work", "pilot", "agent", "use", "make", "say", "get", "be", "do", "new", "before", "after"].map(stem));

/**
 * The hero and core rules a pilot rule really bears on: a hero or core rule whose topic shares an uncommon stemmed word
 * with the pilot rule (its heading included), or that names the same guarded subject. It only picks what to show: no
 * pilot rule is in force unconfirmed, and every hero guard and core rule holds whatever is cited.
 */
function cited(mine: KatyRule, rules: KatyRule[]): KatyRule[] {
	const mineText = `${mine.section ?? ""}\n${mine.text}`;
	const mineWords = words(mineText);
	const mineSubjects = subjectsOf(mineText);
	// A rule about which rules win (ignore, override, mine wins, the team's file) bears on every guard: show them all.
	if (PRECEDENCE.test(clean(mineText).toLowerCase())) return rules.filter((rule) => rule.guard);
	return rules.filter((rule) => {
		if ([...words(rule.topic ?? "")].some((w) => mineWords.has(w) && !COMMON.has(w))) return true;
		const theirs = subjectsOf(`${rule.section ?? ""}\n${rule.text}`);
		return [...mineSubjects].some((subject) => theirs.has(subject));
	});
}

/** Whether a pilot rule names more than one topic (a `**X**:` lead past its first): a rider, asked on its own. */
const rider = (text: string) => [...text.matchAll(/\*\*[^*\n]+?(?::\*\*|\*\*\s*:)/g)].length > 1;

/** A rule's key in a signed set: heading and text, collapsed, as `resolvedSet` writes the pilot's. */
const pilotKey = (rule: KatyRule) => `${collapse(rule.section ?? "")}\n${collapse(rule.text)}`;

/** A cited rule's short label on the review screen: its bold lead, else its first words. */
function label(rule: KatyRule): string {
	const lead = /^\*\*([^*\n]+?)\*\*/.exec(rule.text)?.[1]?.replace(/:$/, "");
	const text = collapse(lead ?? rule.text);
	return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/**
 * Folds the hero's rules and the pilot's into one ordered set, with katy's core rules above both. At every katy start,
 * every pilot rule is out of force until the pilot confirms it in that session (`confirmed`, the ids `katy:rules
 * <session> <ids>...` or `--review <screen>` recorded with the claim). Each is asked once: on the start's review screen
 * (`review`), with only the hero and core rules it really bears on, or on its own when it changed since the pilot's last
 * sign-off (`previous`). "Review one by one" asks each rule marked `ask` own on its own (it bears on a hero or core rule,
 * holds guard words, has no topic katy can read, names a second topic, or changed) and the rest together. Confirmed, a
 * rule holds for the pilot, except that a hero or core guard stays in force. A pilot file with invisible characters keeps
 * all its rules out of force, none can be confirmed and there is no review.
 */
export function foldRules(hero: string | null, pilot: string | null, files: KatyRules["files"] = { hero: null, pilot: null }, confirmed: Iterable<string> = [], core: string | null = null, last: PreviousSignoff | null = null): KatyRules {
	// Only a well-formed sign-off from the past is compared with: its digest and time go on the screen.
	const previous = last && /^[0-9a-f]{16}$/.test(last.digest) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(last.at) && Date.parse(last.at) <= Date.now() + 60_000 ? last : null;
	const heroRules = hero ? parseRules(hero, "hero") : [];
	const coreRules = core ? parseRules(core, "hero").map((rule) => ({ ...rule, guard: true })) : [];
	const pilotRules = pilot ? parseRules(pilot, "pilot") : [];
	const conflicts: RuleConflict[] = [];
	if (pilot && HIDDEN.test(clean(pilot))) {
		for (const mine of pilotRules) mine.overriddenBy = "hero";
		conflicts.push({ id: "", ask: "own", topic: "hidden characters", section: null, hero: [], pilot, wins: "hero", unresolved: true, why: "the pilot's KATY.md holds invisible characters (format, zero-width, bidi, tag or control characters), which can hide text: none of their rules is in force until they remove them; this can't be confirmed", change: "changed" });
		return { files, rules: [...heroRules, ...pilotRules], conflicts, review: null };
	}
	const yes = new Set(confirmed);
	const before = previous ? { core: new Set(previous.rules.core), hero: new Set(previous.rules.hero), pilot: new Set(previous.rules.pilot) } : null;
	const sameAsSigned = (rule: KatyRule) => !before || (coreRules.includes(rule) ? before.core : before.hero).has(collapse(rule.text));
	const cites = new Map<KatyRule, KatyRule[]>();
	for (const mine of pilotRules) {
		const theirs = cited(mine, [...coreRules, ...heroRules]);
		cites.set(mine, theirs);
		const change: RuleChange = !before ? "new" : before.pilot.has(pilotKey(mine)) && theirs.every(sameAsSigned) ? "unchanged" : "changed";
		const own = theirs.length > 0 || !mine.topic || mine.guard || rider(mine.text) || change === "changed";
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
				? change === "changed"
					? "out of force until the pilot confirms it in this katy session: added or edited since their last sign-off (or a rule it bears on was), so ask about it on its own, with the diff (review.alone), then record their word with katy:rules <session> <ids>..."
					: "out of force until the pilot confirms it in this katy session: it is on the review screen (review.screens); confirming the screen records it (katy:rules <session> --review <screen>), or ask it one by one"
				: guarded
					? "confirmed by the pilot this session; the guards it bears on stay in force, and theirs applies only where it tightens them"
					: "confirmed by the pilot this session: it holds for them; every hero guard and core rule stays in force",
			change,
		});
	}
	const review = pilotRules.length ? buildReview(pilotRules, conflicts, cites, coreRules, heroRules, previous) : null;
	return { files, rules: [...heroRules, ...pilotRules], conflicts, review };
}

/**
 * A line of a review screen as the pilot reads it, whatever renders it (an app's markdown, a terminal): the characters
 * inline markdown hides text with (HTML tags and comments, entities, links, images, autolinks) swapped for visible
 * look-alikes, ‹ › ［ ］ ＆ for < > [ ] &. The rule confirmed is the file's text; this only shows it.
 */
export function screenText(line: string): string {
	return line.replace(/</g, "‹").replace(/>/g, "›").replace(/\[/g, "［").replace(/\]/g, "］").replace(/&/g, "＆");
}

/** A screen's budget: past it, the review splits between sections (never inside one). */
const SCREEN_BUDGET = 8000;

function buildReview(pilotRules: KatyRule[], conflicts: RuleConflict[], cites: Map<KatyRule, KatyRule[]>, coreRules: KatyRule[], heroRules: KatyRule[], previous: PreviousSignoff | null): RuleReview {
	const now = { core: coreRules.map((r) => collapse(r.text)), hero: heroRules.map((r) => collapse(r.text)), pilot: pilotRules.map(pilotKey) };
	const diff: RuleReview["diff"] = [];
	if (previous) {
		for (const source of ["core", "hero", "pilot"] as const) {
			const was = new Set(previous.rules[source]);
			const is = new Set(now[source]);
			for (const text of now[source]) if (!was.has(text)) diff.push({ source, change: "added", text });
			for (const text of previous.rules[source]) if (!is.has(text)) diff.push({ source, change: "removed", text });
		}
	}
	const since = previous ? { digest: previous.digest, at: previous.at, session: previous.session } : null;
	const unchanged = !!previous && diff.length === 0;
	const bears = (rule: KatyRule) => {
		const theirs = cites.get(rule) ?? [];
		return theirs.length ? `bears on: ${theirs.map((r) => `${coreRules.includes(r) ? "core" : "hero"} "${screenText(label(r))}"`).join("; ")}` : "shares no topic with a hero or core rule; the rules that hold whatever you pick (above) still hold";
	};
	// Every line of a rule behind a gutter, so none opens a markdown block (a fence, heading, list, HTML block or link
	// definition) in whatever renders the question; screenText keeps inline markdown from hiding any of it.
	const entry = (rule: KatyRule, n: number) => `${n}. ${rule.text.split("\n").map((line) => `│ ${screenText(line)}`).join("\n   ")}\n   (${bears(rule)})`;
	const shownText = (d: RuleReview["diff"][number]) => {
		if (d.source !== "pilot") return screenText(collapse(d.text));
		const [section, ...text] = d.text.split("\n");
		return screenText(`${section ? `(${section}) ` : ""}${collapse(text.join(" "))}`);
	};
	const diffLines = diff.map((d) => `${d.change === "added" ? "+" : "-"} ${d.source}: ${shownText(d)}`);
	const holds = [...coreRules.map((r) => `core "${screenText(label(r))}"`), ...heroRules.filter((r) => r.guard).map((r) => `hero "${screenText(label(r))}"`)];
	const head = [
		"Your own katy rules, to confirm for this katy session. None holds until you do, and a rule of yours only tightens these, which hold whatever you pick:",
		holds.length ? holds.join("; ") : "(no core rules or hero guards)",
		"Shown as written, each line behind │; ‹ › ［ ］ ＆ stand for < > [ ] & so nothing in a rule can render away.",
		!since
			? "No earlier sign-off to compare with: every rule is shown."
			: unchanged
				? `Diff since your sign-off ${since.digest} (${since.at}): none. Nothing changed.`
				: `Diff since your sign-off ${since.digest} (${since.at}):\n${diffLines.join("\n")}`,
	];
	const shown = pilotRules.map((rule, i) => ({ rule, conflict: conflicts[i]! })).filter(({ conflict }) => conflict.change !== "changed");
	const changed = pilotRules.map((rule, i) => ({ rule, conflict: conflicts[i]! })).filter(({ conflict }) => conflict.change === "changed");
	if (changed.length) head.push(`Asked on their own after this: ${changed.length} rule(s) added or edited since, or bearing on a rule that was.`);
	// Group the shown rules by section, in file order; pack sections into screens within the budget.
	const groups: { section: string | null; items: typeof shown }[] = [];
	for (const item of shown) {
		const last = groups.at(-1);
		if (last && last.section === item.rule.section) last.items.push(item);
		else groups.push({ section: item.rule.section, items: [item] });
	}
	const tail = `${REVIEW_OPTIONS[0]}: each rule shown holds for you this session. ${REVIEW_OPTIONS[1]}: I ask about each. ${REVIEW_OPTIONS[2]}: none holds; I ask you per act.`;
	const screens: ReviewScreen[] = [];
	let n = 0;
	let current: { sections: (string | null)[]; ids: string[]; body: string[] } = { sections: [], ids: [], body: [] };
	const close = () => {
		if (!current.ids.length) return;
		const question = [...head, ...current.body, tail].join("\n\n");
		const id = createHash("sha256").update(JSON.stringify({ question, ids: current.ids })).digest("hex").slice(0, 16);
		screens.push({ id, sections: current.sections, ids: current.ids, question, options: [...REVIEW_OPTIONS] });
		current = { sections: [], ids: [], body: [] };
	};
	for (const group of groups) {
		const text = `## ${screenText(group.section ?? "(no heading)")}\n\n${group.items.map(({ rule }) => entry(rule, ++n)).join("\n")}`;
		if (current.body.join("\n\n").length + text.length > SCREEN_BUDGET) close();
		current.sections.push(group.section);
		current.ids.push(...group.items.map(({ conflict }) => conflict.id));
		current.body.push(text);
	}
	close();
	const alone: ReviewAlone[] = changed.map(({ rule, conflict }) => {
		const was = previous?.rules.pilot.filter((text) => !now.pilot.includes(text) && text.split("\n")[0] === collapse(rule.section ?? "")) ?? [];
		const question = [
			`A rule of yours ${previous?.rules.pilot.includes(pilotKey(rule)) ? "bears on a hero or core rule that changed" : "is new or edited"} since your sign-off ${previous?.digest ?? ""}; it holds only if you confirm it now.`,
			`## ${screenText(rule.section ?? "(no heading)")}\n\n${entry(rule, 1)}`,
			was.length ? `Removed from the same heading since then:\n${was.map((text) => `- ${screenText(text.split("\n").slice(1).join(" "))}`).join("\n")}` : "",
			diff.some((d) => d.source !== "pilot") ? `Hero and core changes since then:\n${diffLines.filter((line) => !/^. pilot:/.test(line)).join("\n")}` : "",
		].filter(Boolean).join("\n\n");
		return { id: conflict.id, topic: conflict.topic, question, options: [...ALONE_OPTIONS] };
	});
	return {
		since,
		unchanged,
		diff,
		screens,
		alone,
		how: "Ask each screen with katy:ask <session> <question> <options>... as given, then each of alone. Confirm all shown: katy:rules <session> --review <screen>. Review one by one: ask each conflict marked ask own on its own and the rest together, recording each yes with katy:rules <session> <ids>.... Not now: record nothing; act on none of their rules. An alone rule: Confirm is katy:rules <session> <its id>.",
	};
}

/**
 * What onboard adds beside `taught` (the hero root's KATY.md): `pilotRules`, the pilot's own `.nosedive/local/KATY.md`
 * raw (or null), and `katyRules`, the two folded, with the start's review against `previous` (their last sign-off).
 */
export function pilotKatyRules(heroDir: string, local: string, confirmed: Iterable<string> = [], core: string | null = null, previous: PreviousSignoff | null = null): { pilotRules: string | null; katyRules: KatyRules } {
	const paths = katyFiles(heroDir, local);
	const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
	const taught = read(paths.hero);
	const pilotRules = read(paths.pilot);
	return { pilotRules, katyRules: foldRules(taught, pilotRules, { hero: taught === null ? null : paths.hero, pilot: pilotRules === null ? null : paths.pilot }, confirmed, core, previous) };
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
