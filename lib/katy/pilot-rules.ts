import { createHash } from "node:crypto";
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
	/**
	 * Every topic the rule names: its own (or its heading's) first, then any other `**X**:` lead inside it. Each pairs with
	 * the hero's rules on its own, so a second lead can't ride along with a settled first one.
	 */
	topics: string[];
	text: string;
	/**
	 * A safety guard (never, don't, must, require, needs the pilot's word, sign-off, wait for, without, permission, ask first,
	 * only on, approval, merge, push, land, force push, secrets, deleting, hide, private, confidential, redact, "no <noun>",
	 * check with, alone, Azure resources): a pilot rule may tighten it, never loosen it. Guard words in other languages can't
	 * all be listed: every shared topic is asked anyway, and the guard only keeps a hero rule in force once settled.
	 */
	guard: boolean;
	/** Set on the rule that lost a conflict: the source whose rule wins over it. */
	overriddenBy?: RuleSource;
};

/**
 * A hero rule and a pilot rule on the same topic, and which one katy works by. Every such pair is the pilot's to settle:
 * until they have, the hero's rule stays in force (`wins` hero) and the conflict is `unresolved`, for katy to ask them
 * once. Their answer goes into their own KATY.md as a rule carrying `settle`, the marker that cites this hero rule; the
 * next fold finds it and marks the conflict settled. A marker for an older wording of the hero rule settles nothing.
 */
export type RuleConflict = {
	topic: string;
	hero: string;
	pilot: string;
	wins: RuleSource;
	unresolved: boolean;
	/** The marker a pilot rule carries to settle this conflict: `(settles hero: <topic>@<hash of the hero rule>)`. */
	settle: string;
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
		String.raw`\bneeds?\b[^.]*\b(word|go[- ]ahead|ok|okay|yes|approval|sign[- ]?off|review)\b`,
		String.raw`\b(merg\w*|push\w*|land(s|ed|ing)?|force[- ]?push\w*|secrets?|credentials?|tokens?|delet\w*|publish\w*)\b`,
		String.raw`\b(hid(e|es|ing|den)|privat\w*|confidential\w*|redact\w*|sensitive|personal|check(s|ed|ing)? with|alone|no [a-z]\w*)\b`,
		String.raw`\b(azure|resource groups?|resources?|subscriptions?|billing|spend\w*|cost\w*)\b`,
	].join("|"),
	"i",
);

/** A topic's normal form: lowercase, letters and digits of any script, single spaces. */
const normalTopic = (raw: string) => raw.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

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
	const topic = normalTopic(plain);
	return topic || null;
}

/** Every `**X**:` lead inside a rule's text (each a topic of its own), normalized. */
export function leadsIn(text: string): string[] {
	return [...outsideCode(text).matchAll(/\*\*([^*\n]+?)\*\*\s*:/g)].map((m) => normalTopic(m[1]!)).filter(Boolean);
}

/** A rule's text with its code spans and fenced blocks blanked: markers and leads there don't count. */
export function outsideCode(text: string): string {
	return text.replace(/(```|~~~)[\s\S]*?(\1|$)/g, " ").replace(/`[^`\n]*`/g, " ");
}

/** A line that starts a rule of its own inside an item or paragraph: a nested item or a continuation line with a `**X**:` lead, or a nested item with a short plain lead. */
const OWN_LEAD = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\*\*[^*]+\*\*\s*:|^\s+(?:[-*+]|\d+[.)])\s+[^:.!?`*]{1,48}:\s/;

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
		const topic = topicOf(lead.replace(SETTLE_MARKER, "")) ?? sectionTopic;
		const topics = [...new Set([...(topic ? [topic] : []), ...leadsIn(lead.replace(SETTLE_MARKER, ""))])];
		rules.push({ source, section, topic, topics, text: lead, guard: GUARD.test(lead) });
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
			sectionTopic = section && heading[1]!.length > 1 ? normalTopic(section) || null : null;
		} else if (!line.trim()) {
			// A blank line ends a paragraph; a list item runs on until the next item, heading or unindented paragraph.
			if (current.length && !/^(?:[-*+]|\d+[.)])\s/.test(current[0]!)) flush();
			else if (current.length) current.push("");
		} else if (/^(?:[-*+]|\d+[.)])\s/.test(line)) {
			flush();
			current.push(line);
		} else if (current.length && OWN_LEAD.test(line)) {
			// A nested item or continuation line with a lead of its own is a rule of its own (the rider, a moot on #30):
			// otherwise it would ride along with its parent's topic and win when that one is settled.
			flush();
			current.push(line.trim());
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

/** The short hash a settle marker pins a hero rule's wording by: its text, whitespace collapsed. */
export function ruleHash(text: string): string {
	return createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex").slice(0, 8);
}

/** The marker a pilot rule carries to say it settles a hero rule: `(settles hero: <topic>@<hash>)`. */
export function settleMarker(hero: KatyRule): string {
	return `(settles hero: ${hero.topic ?? ""}@${ruleHash(hero.text)})`;
}

/** A settle marker in a rule's text, stripped before reading its topic. */
const SETTLE_MARKER = /\s*\(settles hero: [^@()]*@[0-9a-f]{8}\)/g;

/** The settle markers a pilot rule carries, outside code: each one's topic label and the hero-rule hash it cites. */
function markersIn(text: string): { topic: string; hash: string }[] {
	return [...outsideCode(text).matchAll(/\(settles hero: ([^@()]*)@([0-9a-f]{8})\)/g)].map((match) => ({ topic: normalTopic(match[1]!), hash: match[2]! }));
}

/** Whether a pilot rule's markers settle this hero rule: one citing its hash and its own topic (the label must match too). */
function settlesRule(markers: { topic: string; hash: string }[], hero: KatyRule): boolean {
	return markers.some((m) => m.hash === ruleHash(hero.text) && m.topic === (hero.topic ?? ""));
}

/**
 * Folds the hero's rules and the pilot's into one ordered set. Every pilot rule sharing a topic with a hero rule (matched
 * by stem, a shared stemmed word, or a heading's topic) is the pilot's to settle: the hero's rule stays in force and the
 * conflict is `unresolved`, for katy to ask them once, whatever either rule says. No reading of the words decides it.
 * Once the pilot rule carries the conflict's `settle` marker it is settled: their rule holds for them, except that a hero
 * safety guard stays in force, theirs applying only where it tightens it.
 */
export function foldRules(hero: string | null, pilot: string | null, files: KatyRules["files"] = { hero: null, pilot: null }): KatyRules {
	const heroRules = hero ? parseRules(hero, "hero") : [];
	const pilotRules = pilot ? parseRules(pilot, "pilot") : [];
	const conflicts: RuleConflict[] = [];
	for (const mine of pilotRules) {
		if (!mine.topics.length) continue;
		const settles = markersIn(mine.text);
		// Each topic the rule names pairs on its own; a hero rule two of them match is one conflict.
		const paired = new Map<KatyRule, string>();
		for (const topic of mine.topics) for (const rule of heroRules) if (!paired.has(rule) && rule.topics.some((t) => topicsMatch(t, topic))) paired.set(rule, topic);
		for (const [theirs, topic] of paired) {
			const settled = settlesRule(settles, theirs);
			const wins: RuleSource = settled && !theirs.guard ? "pilot" : "hero";
			// Fail closed: a pilot rule any unsettled (or guarded) conflict keeps the hero's rule over stays overridden.
			if (wins === "hero") mine.overriddenBy = "hero";
			else theirs.overriddenBy = "pilot";
			conflicts.push({
				topic,
				hero: theirs.text,
				pilot: mine.text,
				wins,
				unresolved: !settled,
				settle: settleMarker(theirs),
				why: !settled
					? settles.length
						? "the pilot's rule carries a settle marker, but none cites this hero rule's current wording and topic (an older wording, another rule or topic): the hero's stays in force; ask the pilot again"
						: "a hero rule and the pilot's share a topic: the hero's stays in force until the pilot settles it; ask them once and record the answer with `settle`"
					: theirs.guard
						? "settled by the pilot, but the hero's rule is a safety guard: it stays in force, and the pilot's applies only where it tightens it"
						: "settled by the pilot: their rule holds for them",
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
