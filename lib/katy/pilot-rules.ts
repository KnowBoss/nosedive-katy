import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fencedLines, findSection } from "./assess-config.ts";
import { MAX_TEXT } from "./channel.ts";

/**
 * Katy's own rules, from two KATY.md files: the hero root's (committed, hero-level, for every pilot) and the pilot's
 * `.nosedive/local/KATY.md` (gitignored, machine-local, this pilot's only). Onboard returns both raw and folded into one
 * ordered set, so katy works by them rather than echoing the files. Katy's core rules rank above both.
 *
 * The fold asks every rule once (after three attacks broke every fold that
 * decided by reading words): while the hero has any rule, no pilot rule is in force until the pilot has settled it, as
 * written, against the hero's rules as they are. The words only shape the question: which hero rules katy cites.
 *
 * The review (katy-rules-reengage; it lightens "ask every rule once"):
 * one review screen (`review`): each pilot rule to sign as written, with only the hero and core rules it really bears on,
 * and Confirm all shown / Review one by one / Not now. Nothing on the screen is in force until they confirm.
 *
 * Only changes are signed (katy-rules-sign-changes: the pilot signs changes, not the whole set, and not every day): a
 * sign-off is the pilot's, durable across sessions and days. A rule signed as it is now
 * carries over; the screen shows only the diff against their last sign-off (added, changed with old and new text,
 * removed, and the hero's, core and zerostars changes); with nothing changed there is no screen.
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
 * One pilot rule and the pilot's word on it. Every pilot rule gets one: `unresolved`, out of force (`wins` hero), until
 * the pilot confirms it (`katy:rules <session> <id>`), or `carried` from their last sign-off, signed there as it is now.
 * One more, topic `changes since your sign-off`, signs the rules they removed and the hero's, core and zerostars changes.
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
	 * Against the pilot's last sign-off (any session's): `unchanged`, signed there as it is now, citing nothing changed
	 * since (carried, never asked); `changed`, added or edited since, or citing a hero or core rule that changed (on the
	 * screen, with the diff); `new`, no earlier sign-off to compare with.
	 */
	change: RuleChange;
	/** Carried over from the pilot's last sign-off: in force without asking again (`unchanged`). */
	carried?: boolean;
};
export type RuleChange = "new" | "unchanged" | "changed";

/** The rule set a sign-off signed, as `resolvedSet` keys it: what the next start compares against. */
export type SignedRules = { core: string[]; hero: string[]; pilot: string[]; zerostars?: string[] };
/** The pilot's last sign-off, from their verified signatures ref (any session): what a start carries and diffs against. */
export type PreviousSignoff = { digest: string; at: string; session: string; rules: SignedRules };

/**
 * One screen of the review: a `katy:ask` question with its options, confirming exactly `ids` (`katy:rules <session> --review
 * <id>`). An id on several screens (a rule or the diff too long for one) is confirmed only with every screen it is on.
 */
export type ReviewScreen = { id: string; sections: (string | null)[]; ids: string[]; question: string; options: string[] };
/**
 * One change since the last sign-off: a rule `added`, `removed`, or `changed` (`was` its old text, `text` its new); or a
 * source `reordered`, its rules the same but in another order or repeated (`was` and `text` the old and new lists, one per line).
 */
export type RuleDiff = { source: "core" | "hero" | "pilot" | "zerostars"; change: "added" | "removed" | "changed" | "reordered"; text: string; was?: string };
/**
 * The start's review: one `katy:ask` per screen, normally one, showing only what changed since the pilot's last sign-off
 * (`since`; every rule when there is none). Null when nothing changed since it (every rule carries over, no screen),
 * when there is nothing to ask (no pilot rules), or nothing can be confirmed (hidden characters).
 */
export type RuleReview = {
	since: { digest: string; at: string; session: string } | null;
	diff: RuleDiff[];
	screens: ReviewScreen[];
	how: string;
};
export const REVIEW_OPTIONS = ["Confirm all shown", "Review one by one", "Not now"] as const;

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
/** Where code fences open: assess-config.ts's reading, so the Quality assessment section is found as the fold finds headings. */
function fenceOpeners(lines: string[]): Set<number> {
	return fencedLines(lines).opens;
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
	// One act each (katy-rules-sign-changes, "One-line labels"): pushing, merging, landing and releasing were one "releases" subject, so a
	// rule about force pushes cited every rule that named a merge or a land.
	// Words that commonly mean a push as well as a release (ship, deploy, publish, release) count as both, so a rule that
	// ships or publishes a branch still cites a push or force-push guard.
	["pushes", /\b(push\w*|force[- ]?push\w*|ship(s|ped|ping)?|deploy\w*|publish\w*|releas\w*|upload\w*)\b/u],
	["merges", /\b(merg\w*)\b/u],
	["lands", /\b(land(s|ed|ing)?)\b/u],
	["releases", /\b(publish\w*|deploy\w*|production|releas\w*|ship(s|ped|ping)?)\b/u],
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

/** A pilot rule's name where only names are shown: its bold or plain lead (as `topicOf` reads it), else its heading, else its first words. */
function name(rule: KatyRule): string {
	const t = clean(rule.text);
	const lead = /^\*\*([^*\n]+?)\*\*/.exec(t)?.[1]?.replace(/:$/, "") ?? /^([^:.!?`*_~\[\]()<>\n]{1,48}):\s/.exec(t)?.[1];
	return label({ ...rule, text: lead ?? rule.section ?? rule.text });
}

/**
 * Folds the hero's rules and the pilot's into one ordered set, with katy's core rules above both. A pilot rule holds once
 * the pilot has signed it, and keeps holding across sessions and days while nothing about it changes
 * (katy-rules-sign-changes: the pilot signs changes, not the whole set, and not every day): one signed in their last
 * sign-off (`previous`, from their verified signatures ref) as it is now is carried (`carried`, never asked), whatever
 * it bears on (katy-rules-sign-changes, "One-line labels"). Every other rule is
 * out of force until they confirm it (`confirmed`, the ids `katy:rules <session> <ids>...` or `--review <screen>`
 * recorded with the claim). The start's review (`review`) shows only what changed since that sign-off, as a diff: added,
 * changed (old and new text) and removed rules, the hero's, core and zerostars changes too; with nothing changed there
 * is no review. Removed rules and the hero, core and zerostars changes are one more entry the pilot signs (topic
 * `changes since your sign-off`), so no change holds unseen; each hero or core change names the carried rules that bear
 * on it, one line of names, and no carried rule is in force until that entry is signed. With no earlier sign-off, every rule is shown. Confirmed, a
 * rule holds for the pilot, except that a hero or core guard stays in force. A pilot file with invisible characters
 * keeps all its rules out of force, none can be confirmed or carried and there is no review.
 */
export function foldRules(hero: string | null, pilot: string | null, files: KatyRules["files"] = { hero: null, pilot: null }, confirmed: Iterable<string> = [], core: string | null = null, last: PreviousSignoff | null = null, zerostars: string | null = null): KatyRules {
	const previous = wellFormed(last);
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
	const now: SignedRules = { core: coreRules.map((r) => collapse(r.text)), hero: heroRules.map((r) => collapse(r.text)), pilot: pilotRules.map(pilotKey), ...(zerostars !== null ? { zerostars: zerostarsLines([zerostars]) } : {}) };
	const diff = previous ? diffRules(previous.rules, now) : [];
	const before = previous ? new Set(previous.rules.pilot) : null;
	// Removed rules, reorders and the hero's, core and zerostars changes: one entry the pilot signs with the rest, so none
	// holds unseen; until they do, no carried rule is in force either (a hero or core change could give one new effect).
	const others = diff.filter((d) => d.source !== "pilot" || d.change === "removed" || d.change === "reordered");
	// Each hero or core change names the pilot's carried rules (signed as they are now) that bear on it, one line of names,
	// never their text (katy-rules-sign-changes, "One-line labels"), in the changes entry itself, so the screen and a
	// one-by-one ask of that entry both show them; they hold once the change is signed.
	const carriedRules = before ? pilotRules.filter((mine) => before.has(pilotKey(mine))) : [];
	const asRule = (d: RuleDiff, text: string) => (d.source === "core" ? coreRules : heroRules).find((r) => collapse(r.text) === text) ?? parseRules(`- ${text}\n`, "hero").map((r) => ({ ...r, guard: r.guard || d.source === "core" }))[0];
	const withTouches = (d: RuleDiff) => {
		if (d.source === "pilot" || d.source === "zerostars" || d.change === "reordered") return diffLine(d);
		const theirs = [d.text, ...(d.was !== undefined ? [d.was] : [])].map((t) => asRule(d, t)).filter((r): r is KatyRule => !!r);
		const names = [...new Set(carriedRules.filter((mine) => cited(mine, theirs).length > 0).map(name))];
		return names.length ? `${diffLine(d)}\n  touches your rules: ${names.map(screenText).join(", ")}` : diffLine(d);
	};
	const othersId = others.length ? createHash("sha256").update(JSON.stringify({ others, hero: now.hero, pilot: pilot ?? "" })).digest("hex").slice(0, 16) : null;
	const othersSigned = !othersId || yes.has(othersId);
	const cites = new Map<KatyRule, KatyRule[]>();
	for (const mine of pilotRules) {
		const theirs = cited(mine, [...coreRules, ...heroRules]);
		cites.set(mine, theirs);
		// Signed as it is now, it carries, whatever it bears on: a hero or core change it bears on is shown in the changes
		// block (its name under that change), and until that is signed no carried rule is in force (katy-rules-sign-changes, "One-line labels").
		const change: RuleChange = !before ? "new" : before.has(pilotKey(mine)) ? "unchanged" : "changed";
		const carried = change === "unchanged";
		const own = theirs.length > 0 || !mine.topic || mine.guard || rider(mine.text) || change === "changed";
		const id = ruleId(mine, heroRules, pilot ?? "");
		const settled = carried ? othersSigned : yes.has(id);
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
				? carried
					? "carried over from the pilot's last sign-off, but out of force until they sign the changes since it (the changes-since-your-sign-off entry on the review screen, which names this rule under any hero or core change it bears on)"
					: change === "changed"
					? "out of force until the pilot confirms it: added or edited since their last sign-off, so it is on the review screen with the diff (review.screens); confirming the screen records it (katy:rules <session> --review <screen>), or ask it on its own"
					: "out of force until the pilot confirms it: it is on the review screen (review.screens); confirming the screen records it (katy:rules <session> --review <screen>), or ask it one by one"
				: carried
					? `carried over from the pilot's sign-off ${previous!.digest} (${previous!.at}): signed there as it is now, so it is not asked again (a hero or core change it bears on is signed in the changes since that sign-off)${guarded ? "; the guards it bears on stay in force" : ""}`
					: guarded
						? "confirmed by the pilot; the guards it bears on stay in force, and theirs applies only where it tightens them"
						: "confirmed by the pilot: it holds for them; every hero guard and core rule stays in force",
			change,
			...(carried ? { carried: true } : {}),
		});
	}
	if (othersId) {
		conflicts.push({ id: othersId, ask: "own", topic: CHANGES_TOPIC, section: null, hero: [], pilot: others.map(withTouches).join("\n"), wins: "hero", unresolved: !othersSigned, why: othersSigned ? "the pilot has seen these changes since their last sign-off" : "the changes since the pilot's last sign-off that no rule of theirs carries (rules they removed or reordered; the hero's, core and zerostars changes): on the review screen, signed with it", change: "changed" });
	}
	// A first sign-off asks every pilot rule; after one, any change at all (to any source, its order included) is a screen.
	const review = (previous ? diff.length > 0 : pilotRules.length > 0) ? buildReview(pilotRules, conflicts, cites, coreRules, heroRules, previous, diff, withTouches) : null;
	return { files, rules: [...heroRules, ...pilotRules], conflicts, review };
}

/** Only a well-formed sign-off from the past is compared with, or carried: its digest and time go on the screen. */
export function wellFormed<T extends { digest: string; at: string }>(last: T | null): T | null {
	return last && /^[0-9a-f]{16}$/.test(last.digest) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(last.at) && Date.parse(last.at) <= Date.now() + 60_000 ? last : null;
}

/** The topic of the entry that signs removed rules and the hero's, core and zerostars changes. */
export const CHANGES_TOPIC = "changes since your sign-off";

/** The zerostars as signed (one snapshot text each, as `resolvedSet` keeps it): one line per zerostar. */
const zerostarsLines = (texts: string[]) => texts.flatMap((text) => text.split("\n")).filter(Boolean);

/** What a rule pairs on across a change: its heading (a pilot rule's) and its lead (`**X**`, a zerostar's `[name]`). */
function pairKey(source: RuleDiff["source"], text: string): string {
	const [section, body] = source === "pilot" ? [text.split("\n")[0]!, text.split("\n").slice(1).join(" ")] : ["", text];
	const lead = /^\*\*([^*\n]+?)\*\*/.exec(body)?.[1] ?? /^- \[([^\]\n]+)\]/.exec(body)?.[1] ?? "";
	return `${section}\n${lead.replace(/:$/, "").trim().toLowerCase()}`;
}

/**
 * The diff between what the last sign-off signed and what's in force now, per source: a rule only in the new set is
 * `added`, only in the old one `removed`; an added and a removed one under the same heading with the same lead (or the
 * only two under that heading) are one `changed`, with `was`. Zerostars are compared only when `now` has them.
 */
export function diffRules(was: SignedRules, now: SignedRules): RuleDiff[] {
	const out: RuleDiff[] = [];
	for (const source of ["core", "hero", "pilot", "zerostars"] as const) {
		if (source === "zerostars" && !now.zerostars) continue;
		const old = source === "zerostars" ? zerostarsLines(was.zerostars ?? []) : was[source];
		const is = source === "zerostars" ? now.zerostars! : now[source];
		const added = is.filter((text) => !old.includes(text));
		const removed = old.filter((text) => !is.includes(text));
		const pairs = new Map<string, string>();
		const taken = new Set<string>();
		for (const text of added) {
			const match = removed.find((r) => !taken.has(r) && pairKey(source, r) === pairKey(source, text) && pairKey(source, text).split("\n")[1]);
			if (match) { pairs.set(text, match); taken.add(match); }
		}
		const heading = (text: string) => (source === "pilot" ? text.split("\n")[0]! : "");
		for (const text of added) {
			if (pairs.has(text)) continue;
			const free = (list: string[], h: string) => list.filter((t) => heading(t) === h && (list === added ? !pairs.has(t) : !taken.has(t)));
			const [a, r] = [free(added, heading(text)), free(removed, heading(text))];
			if (source === "pilot" && a.length === 1 && r.length === 1) { pairs.set(text, r[0]!); taken.add(r[0]!); }
		}
		for (const text of added) out.push(pairs.has(text) ? { source, change: "changed", text, was: pairs.get(text)! } : { source, change: "added", text });
		for (const text of removed) if (!taken.has(text)) out.push({ source, change: "removed", text });
		// The digest is over the lists in order: the same rules moved or repeated are a change too, never an empty diff.
		if (!added.length && !removed.length && JSON.stringify(old) !== JSON.stringify(is)) out.push({ source, change: "reordered", text: is.join("\n\n"), was: old.join("\n\n") });
	}
	return out;
}

/** A diff entry's text as the pilot reads it: a pilot rule with its heading. */
function shownRule(source: RuleDiff["source"], text: string): string {
	if (source !== "pilot") return screenText(collapse(text));
	const [section, ...body] = text.split("\n");
	return screenText(`${section ? `(${section}) ` : ""}${collapse(body.join(" "))}`);
}

/** One line of the diff: `+` added, `-` removed, `~` changed (was, then now), `↕` reordered or repeated (the new order). */
const diffLine = (d: RuleDiff) => d.change === "reordered"
	? `↕ ${d.source}: the same rules in another order, or one repeated; now, in order:\n${d.text.split("\n\n").map((t, i) => `  ${i + 1}. ${shownRule(d.source, t)}`).join("\n")}`
	: d.change === "changed" ? `~ ${d.source}: ${shownRule(d.source, d.was!)}\n  → ${shownRule(d.source, d.text)}` : `${d.change === "added" ? "+" : "-"} ${d.source}: ${shownRule(d.source, d.text)}`;

/**
 * A line of a review screen as the pilot reads it, whatever renders it (an app's markdown, a terminal): the characters
 * inline markdown hides text with (HTML tags and comments, entities, links, images, autolinks) swapped for visible
 * look-alikes, ‹ › ［ ］ ＆ for < > [ ] &. The rule confirmed is the file's text; this only shows it.
 */
export function screenText(line: string): string {
	return line.replace(/</g, "‹").replace(/>/g, "›").replace(/\[/g, "［").replace(/\]/g, "］").replace(/&/g, "＆");
}

/** A screen's soft budget, for reading: past it, the review splits between sections. */
const SCREEN_BUDGET = 8000;
/** The longest list of the rules that hold whatever the pilot picks repeated on every screen; longer, it is listed once. */
const HOLDS_MAX = 4000;
/** The longest section heading a screen's title carries; longer, it is cut there and shown in full under it. */
const HEADING_MAX = 200;

/** A run of a review screen's body: a title, then its items one per line, each item's id (if any) with its last part. */
type ReviewBlock = { section?: string | null; title: string; cont: string; sep: string; items: { text: string; id?: string }[] };

/** Text cut into parts of at most `max` characters: between lines where it can, inside a line only when one is longer. */
function cutText(text: string, max: number): string[] {
	const parts: string[] = [];
	let part = "";
	for (let line of text.split("\n")) {
		while (line.length > max) {
			if (part) { parts.push(part); part = ""; }
			// After a space where there is one late enough, and never between the halves of a surrogate pair.
			const space = line.lastIndexOf(" ", max - 1);
			const at = space > max / 2 ? space + 1 : /[\uD800-\uDBFF]/.test(line[max - 1]!) ? max - 1 : max;
			parts.push(line.slice(0, at));
			// The rest goes on behind …, so it opens no markdown block where it starts a line.
			line = `… ${line.slice(at)}`;
		}
		if (part && part.length + 1 + line.length > max) { parts.push(part); part = ""; }
		part = part ? `${part}\n${line}` : line;
	}
	if (part || !parts.length) parts.push(part);
	return parts;
}

function buildReview(pilotRules: KatyRule[], conflicts: RuleConflict[], cites: Map<KatyRule, KatyRule[]>, coreRules: KatyRule[], heroRules: KatyRule[], previous: PreviousSignoff | null, diff: RuleDiff[], withTouches: (d: RuleDiff) => string): RuleReview {
	const since = previous ? { digest: previous.digest, at: previous.at, session: previous.session } : null;
	const bears = (rule: KatyRule) => {
		const theirs = cites.get(rule) ?? [];
		return theirs.length ? `bears on: ${theirs.map((r) => `${coreRules.includes(r) ? "core" : "hero"} "${screenText(label(r))}"`).join("; ")}` : "shares no topic with a hero or core rule; the rules that hold whatever you pick (above) still hold";
	};
	// Every line of a rule behind a gutter, so none opens a markdown block (a fence, heading, list, HTML block or link
	// definition) in whatever renders the question; screenText keeps inline markdown from hiding any of it.
	const gutter = (text: string) => text.split("\n").map((line) => `│ ${screenText(line)}`).join("\n   ");
	const changedFrom = new Map(diff.filter((d) => d.source === "pilot" && d.change === "changed").map((d) => [d.text, d.was!]));
	const entry = (rule: KatyRule, n: number) => {
		const was = previous ? changedFrom.get(pilotKey(rule)) : undefined;
		const mark = !previous ? "" : was !== undefined ? "changed, now:\n   " : "added:\n   ";
		const old = was !== undefined ? `\n   was:\n   ${gutter(was.split("\n").slice(1).join("\n"))}` : "";
		return `${n}. ${mark}${gutter(rule.text)}${old}\n   (${bears(rule)})`;
	};
	const holds = [...coreRules.map((r) => `core "${screenText(label(r))}"`), ...heroRules.filter((r) => r.guard).map((r) => `hero "${screenText(label(r))}"`)];
	const removed = diff.filter((d) => d.source === "pilot" && d.change === "removed");
	const moved = diff.filter((d) => d.source === "pilot" && d.change === "reordered");
	const others = diff.filter((d) => d.source !== "pilot");
	const change = conflicts[pilotRules.length];
	const head = [
		!since
			? "Your own katy rules, to sign. None holds until you do, and a rule of yours only tightens these, which hold whatever you pick:"
			: `Your katy rules changed since you signed them (sign-off ${since.digest}, ${since.at}). Only what changed is shown: every other rule of yours carries over from that sign-off, as signed. A rule of yours only tightens these, which hold whatever you pick:`,
		// Too long to repeat on every screen, they are listed once, first.
		!holds.length ? "(no core rules or hero guards)" : holds.join("; ").length <= HOLDS_MAX ? holds.join("; ") : "(too many to repeat on every screen: listed on the first)",
		"Shown as written, each line behind │; ‹ › ［ ］ ＆ stand for < > [ ] & so nothing in a rule can render away.",
		!since ? "No earlier sign-off to compare with: every rule is shown." : "",
	].filter(Boolean);
	// The diff is shown once, first, and the changes entry goes on every screen that shows part of it.
	const diffBlocks: ReviewBlock[] = [
		{ title: "Removed from your rules (they stop applying):", cont: "Removed from your rules (cont.):", sep: "\n", items: removed.map((d) => ({ text: diffLine(d) })) },
		{ title: "Moved in your rules (the same rules, so nothing else changes; signing records the new order):", cont: "Moved in your rules (cont.):", sep: "\n", items: moved.map((d) => ({ text: diffLine(d) })) },
		{ title: "Changed in the hero's rules, katy's core rules or the zerostars (they hold for every pilot; signing says you've seen them, with your unchanged rules each touches, named under it: those carry over as signed and hold again once you sign):", cont: "Changed in the hero's rules, katy's core rules or the zerostars (cont.):", sep: "\n", items: others.map((d) => ({ text: withTouches(d) })) },
	].filter((block) => block.items.length);
	if (change) for (const block of diffBlocks) for (const item of block.items) item.id = change.id;
	const blocks: ReviewBlock[] = [
		...(holds.join("; ").length > HOLDS_MAX ? [{ title: "These hold whatever you pick:", cont: "These hold whatever you pick (cont.):", sep: "\n", items: holds.map((text) => ({ text })) }] : []),
		...diffBlocks,
	];
	// The rules to sign: every one with no earlier sign-off, else only those added or edited.
	const shown = pilotRules.map((rule, i) => ({ rule, conflict: conflicts[i]! })).filter(({ conflict }) => !conflict.carried);
	// Group the shown rules by section, in file order.
	let n = 0;
	for (const { rule, conflict } of shown) {
		const last = blocks.at(-1);
		const item = { text: entry(rule, ++n), id: conflict.id };
		if (last && "section" in last && last.section === rule.section) last.items.push(item);
		else {
			// A heading too long for a title is cut there, and shown in full as the section's first line.
			const heading = screenText(rule.section ?? "(no heading)");
			const short = heading.length > HEADING_MAX ? `${[...heading].slice(0, HEADING_MAX).join("")}…` : heading;
			const items = short === heading ? [item] : [{ text: `(the heading in full: ${heading})` }, item];
			blocks.push({ section: rule.section, title: `## ${short}`, cont: `## ${short} (cont.)`, sep: "\n\n", items });
		}
	}
	const tail = since
		? `${REVIEW_OPTIONS[0]}: what's shown holds for you from now on, with the rest of your rules. ${REVIEW_OPTIONS[1]}: I ask about each. ${REVIEW_OPTIONS[2]}: nothing is signed; I ask you per act.`
		: `${REVIEW_OPTIONS[0]}: each rule shown holds for you from now on, across sessions, until it changes. ${REVIEW_OPTIONS[1]}: I ask about each. ${REVIEW_OPTIONS[2]}: none holds; I ask you per act.`;
	const screens: ReviewScreen[] = [];
	// A screen's body has what MAX_TEXT leaves once the head and tail every screen repeats are counted.
	const room = MAX_TEXT - [...head, "", tail].join("\n\n").length;
	let current: { sections: (string | null)[]; ids: string[]; body: string[] } = { sections: [], ids: change && !diffBlocks.length ? [change.id] : [], body: [] };
	const close = () => {
		if (!current.body.length && !current.ids.length) return;
		const question = [...head, ...current.body, tail].join("\n\n");
		const id = createHash("sha256").update(JSON.stringify({ question, ids: current.ids })).digest("hex").slice(0, 16);
		screens.push({ id, sections: current.sections, ids: current.ids, question, options: [...REVIEW_OPTIONS] });
		current = { sections: [], ids: [], body: [] };
	};
	for (const block of blocks) {
		const whole = `${block.title}${block.sep}${block.items.map((item) => item.text).join("\n")}`;
		// A section that would take the screen past its soft budget starts the next one, as it always did.
		if (block.section !== undefined && current.body.length && current.body.join("\n\n").length + 2 + whole.length > SCREEN_BUDGET) close();
		let title = block.title;
		let lines: string[] = [];
		const put = () => {
			if (!lines.length) return;
			current.body.push(`${title}${block.sep}${lines.join("\n")}`);
			if (block.section !== undefined) current.sections.push(block.section);
			[title, lines] = [block.cont, []];
		};
		const fits = (piece: string) => [...current.body, `${title}${block.sep}${[...lines, piece].join("\n")}`].join("\n\n").length <= room;
		// Past the cap, a block goes on under its (cont.) title, between its items; an item longer than a screen alone, between
		// its lines. The head is bounded (HOLDS_MAX) and so are titles (HEADING_MAX), so a screen always has this much room.
		const most = room - Math.max(block.title.length, block.cont.length) - block.sep.length;
		for (const item of block.items) {
			for (const piece of cutText(item.text, most)) {
				if (!fits(piece)) { put(); close(); }
				lines.push(piece);
				// Its id goes on every screen that shows part of it: katy:rules confirms it only with all of them.
				if (item.id && !current.ids.includes(item.id)) current.ids.push(item.id);
			}
		}
		put();
	}
	close();
	return {
		since,
		diff,
		screens,
		how: "Ask each screen, in order, with katy:ask <session> <question> <options>... as given (a long question with --text-file); each fits one ask. Confirm all shown: katy:rules <session> --review <screen>; screens that share an id (a rule or the diff split across them) are confirmed together, --review <screen> for each, once the pilot confirmed every one. Review one by one: ask each open conflict marked ask own on its own (the changes-since-your-sign-off entry among them) and the rest together, recording each yes with katy:rules <session> <ids>.... Not now: record nothing; act on none of their unsigned rules and ask per act. Rules carried from the last sign-off are never asked again: they hold once the changes-since-your-sign-off entry (if any) is confirmed.",
	};
}

/**
 * What onboard adds beside `taught` (the hero root's KATY.md): `pilotRules`, the pilot's own `.nosedive/local/KATY.md`
 * raw (or null), and `katyRules`, the two folded, with the start's review against `previous` (their last sign-off).
 */
export function pilotKatyRules(heroDir: string, local: string, confirmed: Iterable<string> = [], core: string | null = null, previous: PreviousSignoff | null = null, zerostars: string | null = null): { pilotRules: string | null; katyRules: KatyRules } {
	const paths = katyFiles(heroDir, local);
	const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
	const taught = read(paths.hero);
	const pilotRules = read(paths.pilot);
	return { pilotRules, katyRules: foldRules(taught, pilotRules, { hero: taught === null ? null : paths.hero, pilot: pilotRules === null ? null : paths.pilot }, confirmed, core, previous, zerostars) };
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
	return { ...set, digest: rulesDigest(set) };
}

/** A rule set's digest, as `resolvedSet` and a sign-off's `rulesDigest` take it: a signed set carries while it matches. */
export function rulesDigest(set: { core: string[]; hero: string[]; pilot: string[]; zerostars?: string[] }): string {
	// Hashed as before when there are no zerostars, so a sign-off made before them still matches what's in force.
	const { core, hero, pilot, zerostars = [] } = set;
	const hashed = zerostars.length ? { core, hero, pilot, zerostars } : { core, hero, pilot };
	return createHash("sha256").update(JSON.stringify(hashed)).digest("hex").slice(0, 16);
}
