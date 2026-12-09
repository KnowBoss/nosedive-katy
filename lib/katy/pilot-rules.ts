import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Katy's own rules, from two KATY.md files: the hero root's (committed, hero-level, for every pilot) and the pilot's
 * `.nosedive/local/KATY.md` (gitignored, machine-local, this pilot's only). Onboard returns both raw and folded into one
 * ordered set, so katy works by them rather than echoing the files.
 */
export type RuleSource = "hero" | "pilot";

/** One rule: a top-level list item or a paragraph of a KATY.md, with the heading it sits under and its topic, if it leads with one. */
export type KatyRule = {
	source: RuleSource;
	section: string | null;
	topic: string | null;
	text: string;
	/**
	 * A safety guard (never, don't, must, require, needs the pilot's word, sign-off, wait for, without, permission, ask first,
	 * only on, approval, merge, push, land, force push, secrets, deleting): a pilot rule may tighten it, never loosen it.
	 */
	guard: boolean;
	/** Set on the rule that lost a conflict: the source whose rule wins over it. */
	overriddenBy?: RuleSource;
};

/**
 * A hero rule and a pilot rule on the same topic, and which one katy works by. It fails closed: unless the hero's rule is
 * clearly a preference, the hero's stays in force and the conflict is `unresolved`, for katy to ask the pilot.
 */
export type RuleConflict = { topic: string; hero: string; pilot: string; wins: RuleSource; unresolved: boolean; why: string };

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
		String.raw`\bneeds?\b[^.]*\b(word|go[- ]ahead|ok|okay|yes|approval|sign[- ]?off|review)\b`,
		String.raw`\b(merg\w*|push\w*|land(s|ed|ing)?|force[- ]?push\w*|secrets?|credentials?|tokens?|delet\w*|publish\w*)\b`,
	].join("|"),
	"i",
);

/** Topics that are about style, format or wording: only a hero rule on one of these can be a preference. */
const PREFERENCE_TOPIC = /\b(style|format\w*|tone|voice|wording|phrasing|repl(y|ies)|answers?|layout|headings?|bullets?|emoji|timezone|length|verbosity|greetings?|summar\w*)\b/i;

/**
 * The words a preference may be written in, and no others: tone and voice, length, format choices, timezone and greeting
 * phrasing, and the small words between them. It is an allowlist, so it fails closed: a hero rule using any other word
 * ("no", "skip", "omit", "mask", "redact", "strip", "hide", "leave out", "only", "avoid", any noun it doesn't know) is
 * not a preference, and stays the hero's.
 */
const PREFERENCE_WORDS = new Set(
	[
		// The small words between them.
		"a an the be is are it its them they their my our your you me us i to of in on at by with for as over than then and or per each every most more less fewer",
		"keep use used using prefer preferred write written lead start end put make sound stay give show",
		// Tone and voice.
		"tone voice wording phrasing style verbosity friendly warm concise formal informal casual terse direct polite neutral professional",
		"cheerful calm crisp clear simple plain upbeat relaxed dry light playful serious kind gentle frank blunt chatty",
		// Length.
		"short shorter shortest long longer brief briefer length lines line sentences sentence words word paragraphs paragraph",
		"characters chars under within max maximum min minimum few couple",
		"zero one two three four five six seven eight nine ten twelve twenty",
		// Format choices.
		"format formatting layout bullets bullet bulleted points point lists list numbered headings heading headers header",
		"tables table emoji emojis bold italics italic markdown prose code blocks block sections section first last top bottom",
		"result results detail details summary summaries answer answers reply replies response responses",
		// Timezone, greeting and sign-off phrasing.
		"timezone timezones time times zone local utc gmt am pm morning afternoon evening greeting greetings hi hello hey",
		"cheers thanks regards best",
	]
		.join(" ")
		.split(" "),
);

/** Nouns about data or security: a hero rule naming one is never just a preference, whatever its topic or words. */
const DATA_NOUN =
	/\b(passwords?|pass(phrase|code)s?|secrets?|tokens?|keys?|api|pii|personal|customers?|clients?|e-?mails?|phones?|names?|urls?|links?|internal|private|confidential|credentials?)\b/i;

/** IANA timezone areas: an `Area/City` word is a timezone only under a timezone topic and with one of these areas. */
const TIMEZONE_AREA = new Set(["africa", "america", "antarctica", "arctic", "asia", "atlantic", "australia", "europe", "indian", "pacific", "etc"]);

/** Characters a preference may use besides letters, digits and spaces: markdown and plain punctuation. Any other (a symbol, an emoji) fails closed. */
const PLAIN = /^[\p{L}\p{N}\s.,;:!?()'"`*_\-–—/]*$/u;

/**
 * Every word of a rule, its topic's (bold, plain or its heading's) and its text's, lowercased, in any script, so a word
 * the allowlist doesn't know fails it whatever its alphabet. A timezone like America/Toronto reads as "timezone" only
 * under a timezone topic and with a known IANA area; any other `a/b` word stays as its parts.
 */
function ruleWords(rule: KatyRule): string[] {
	const timezoneTopic = !!rule.topic && /\b(timezones?|time ?zones?|times?)\b/.test(rule.topic);
	const words = (text: string) =>
		text
			.toLowerCase()
			.replace(/[\p{L}\p{N}_]+(?:\/[\p{L}\p{N}_+-]+)+/gu, (word) => (timezoneTopic && TIMEZONE_AREA.has(word.split("/")[0]!) && /^[a-z_]+(\/[a-z_+-]+)+$/.test(word) ? "timezone" : word.replace(/\//g, " ")))
			.split(/[^\p{L}\p{N}]+/u)
			.filter(Boolean);
	return [...words(rule.topic ?? ""), ...words(rule.text)];
}

/**
 * Whether a hero rule is clearly a preference, the only kind a pilot rule may win over. An allowlist, failing closed: its
 * topic names a style, format or wording topic, it is no guard, it names no data or security noun, it uses no symbol, and
 * every word in it, its topic's included, is an allowlisted style word or a number. Anything else stays the hero's, unresolved.
 */
export function isPreference(rule: KatyRule): boolean {
	if (!rule.topic || !PREFERENCE_TOPIC.test(rule.topic) || rule.guard || DATA_NOUN.test(rule.text) || !PLAIN.test(rule.text)) return false;
	const words = ruleWords(rule);
	return words.length > 0 && words.every((word) => PREFERENCE_WORDS.has(word) || /^\p{N}+$/u.test(word));
}

/** A word's stem for matching topics: plurals and -ing/-ed forms meet (Merges, Merging and merge all match). */
function stem(word: string): string {
	if (word.length <= 3) return word;
	let w = word.replace(/ies$/, "y");
	if (w === word) w = w.replace(/(ing|ed|es|s)$/, "");
	if (w.length < 3) w = word;
	return w.replace(/e$/, "");
}

/** The key two topics are matched by: each word stemmed. */
export function topicKey(topic: string): string {
	return topic.split(" ").map(stem).join(" ");
}

const STOP = new Set(["a", "an", "the", "my", "our", "your", "to", "of", "and", "or", "for", "in", "on", "with", "by", "at", "it", "its"]);

/** Whether two topics are about the same thing: equal keys, or a shared stemmed word other than a stop word ("Merge PRs" and "Merges"). */
export function topicsMatch(a: string, b: string): boolean {
	if (topicKey(a) === topicKey(b)) return true;
	const words = (topic: string) => new Set(topic.split(" ").filter((word) => word && !STOP.has(word)).map(stem));
	const left = words(a);
	return [...words(b)].some((word) => left.has(word));
}

/** A rule's topic: a bold lead (`**Pushes**: ...`) or a short plain lead before a colon (`pushes: ...`), normalized. */
export function topicOf(text: string): string | null {
	const bold = /^\*\*([^*]+?)\*\*/.exec(text)?.[1];
	const plain = bold ?? /^([^:.!?`*]{1,48}):\s/.exec(text)?.[1];
	if (!plain || (!bold && plain.trim().split(/\s+/).length > 6)) return null;
	const topic = plain.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
	return topic || null;
}

/** The rules of one KATY.md: each top-level list item (with what is nested under it) or paragraph, under its nearest heading. */
export function parseRules(markdown: string, source: RuleSource): KatyRule[] {
	const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/<!--[\s\S]*?-->/g, "");
	const rules: KatyRule[] = [];
	let section: string | null = null;
	let sectionTopic: string | null = null;
	let current: string[] = [];
	let fence = false;
	const flush = () => {
		const text = current.join("\n").trim();
		current = [];
		if (!text) return;
		const lead = text.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
		// A rule with no lead of its own takes its heading's topic (a ## heading or deeper: the # title names the file).
		rules.push({ source, section, topic: topicOf(lead) ?? sectionTopic, text: lead, guard: GUARD.test(lead) });
	};
	for (const line of body.split(/\r?\n/)) {
		if (/^\s*(```|~~~)/.test(line)) fence = !fence;
		if (fence || /^\s*(```|~~~)/.test(line)) {
			current.push(line);
			continue;
		}
		const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
		if (heading) {
			flush();
			section = heading[2] || null;
			sectionTopic = section && heading[1]!.length > 1 ? section.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() || null : null;
		} else if (!line.trim()) {
			// A blank line ends a paragraph; a list item runs on until the next item, heading or unindented paragraph.
			if (current.length && !/^(?:[-*+]|\d+[.)])\s/.test(current[0]!)) flush();
			else if (current.length) current.push("");
		} else if (/^(?:[-*+]|\d+[.)])\s/.test(line)) {
			flush();
			current.push(line);
		} else if (/^\s/.test(line) || (current.length && current.at(-1)!.trim())) {
			current.push(line);
		} else {
			flush();
			current.push(line);
		}
	}
	flush();
	return rules;
}

/**
 * Folds the hero's rules and the pilot's into one ordered set. Where a pilot rule shares a topic with a hero rule (matched
 * by stem, or a shared stemmed word), it fails closed: the hero's rule stays in force and the conflict is `unresolved`, for
 * katy to ask the pilot, unless the hero's rule is clearly a preference (`isPreference`); then the pilot's wins.
 */
export function foldRules(hero: string | null, pilot: string | null, files: KatyRules["files"] = { hero: null, pilot: null }): KatyRules {
	const heroRules = hero ? parseRules(hero, "hero") : [];
	const pilotRules = pilot ? parseRules(pilot, "pilot") : [];
	const conflicts: RuleConflict[] = [];
	for (const mine of pilotRules) {
		if (!mine.topic) continue;
		for (const theirs of heroRules.filter((rule) => rule.topic && topicsMatch(rule.topic, mine.topic!))) {
			const preference = isPreference(theirs);
			const wins: RuleSource = preference ? "pilot" : "hero";
			(wins === "hero" ? mine : theirs).overriddenBy = wins;
			conflicts.push({
				topic: mine.topic,
				hero: theirs.text,
				pilot: mine.text,
				wins,
				unresolved: !preference,
				why: preference
					? "the hero's rule is a preference and the pilot's own preference wins"
					: theirs.guard
						? "the hero's rule is a safety guard: it stays in force; the pilot's may only tighten it, so ask the pilot before working by any part of theirs"
						: "not clearly a preference (a style, format or wording topic written only in known style words, naming no data or security noun): the hero's rule stays in force until the pilot settles it, so ask them",
			});
		}
	}
	return { files, rules: [...heroRules, ...pilotRules], conflicts };
}

/**
 * What onboard adds beside `taught` (the hero root's KATY.md): `pilotRules`, the pilot's own `.nosedive/local/KATY.md`
 * raw (or null), and `katyRules`, the two folded.
 */
export function pilotKatyRules(heroDir: string, local: string): { pilotRules: string | null; katyRules: KatyRules } {
	const paths = katyFiles(heroDir, local);
	const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);
	const taught = read(paths.hero);
	const pilotRules = read(paths.pilot);
	return { pilotRules, katyRules: foldRules(taught, pilotRules, { hero: taught === null ? null : paths.hero, pilot: pilotRules === null ? null : paths.pilot }) };
}
