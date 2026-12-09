import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Katy's own rules, from two KATY.md files: the hero root's (committed, hero-level, for every pilot) and the pilot's
 * `.nosedive/local/KATY.md` (gitignored, machine-local, this pilot's only). Onboard returns both raw and folded into one
 * ordered set, so katy works by them rather than echoing the files.
 *
 * The fold fails closed (Dan Stace, 2026-12-09: "Pin both, fail closed"): any topic a pilot rule shares with a hero rule,
 * anything in it katy can't read a topic from, and any guard word in it no shared topic covers are the pilot's to settle,
 * and nothing pilot-side is in force until they have. A settle marker pins both rules' texts: an edit to either asks again.
 */
export type RuleSource = "hero" | "pilot";

/** One rule: a list item (nested items are rules of their own) or a paragraph of a KATY.md, with its heading and topics. */
export type KatyRule = {
	source: RuleSource;
	section: string | null;
	/** Its own lead's topic, else its `##` (or deeper) heading's; null when katy can't read one. */
	topic: string | null;
	/**
	 * Every topic the rule names: its own (or its heading's) first, then any other `**X**:` or `**X:**` lead inside it.
	 * Each pairs with the hero's rules on its own, so a second lead can't ride along with a settled first one.
	 */
	topics: string[];
	text: string;
	/**
	 * A safety guard (never, don't, must, require, needs the pilot's word, sign-off, wait for, without, permission, ask first,
	 * only on, approval, merge, push, land, force push, secrets, deleting, hide, private, confidential, redact, "no <noun>",
	 * check with, alone, Azure resources): a pilot rule may tighten it, never loosen it. Guard words in other languages can't
	 * all be listed: every shared topic and every unreadable rule is asked anyway.
	 */
	guard: boolean;
	/** The guard words the rule's text (riders and marker labels included) and its heading hold, normalized. */
	guards: string[];
	/** Split off the rule before it (a nested item, or a continuation line with a lead): asked even with a topic of its own. */
	split?: boolean;
	/** Set on the rule that lost: the source whose rule wins over it. A pilot rule with anything unsettled is overridden by the hero. */
	overriddenBy?: RuleSource;
};

/**
 * What the pilot has to settle about one of their rules:
 * - `shared`: it shares a topic with a hero rule (`hero` is that rule);
 * - `unreadable`: katy can't read a topic from it (no lead, a sentence, an italic or dash lead, a long lead, under a `#` title only);
 * - `guard`: it holds guard words (`topic` lists them) that no shared topic of it covers;
 * - `rider`: a second topic in it that pairs with no hero rule.
 */
export type ConflictKind = "shared" | "unreadable" | "guard" | "rider";

/**
 * One thing the pilot settles about one of their rules. A pilot rule is settled only when every conflict it has carries its
 * marker: until then each of its conflicts is `unresolved`, the hero's rule stays in force (`wins` hero) and theirs isn't.
 * Settled, their rule holds for them (`wins` pilot), except that a hero safety guard stays in force (`wins` hero).
 */
export type RuleConflict = {
	kind: ConflictKind;
	/** The conflict's topic, which its marker's label must be: the shared or rider topic, else `unreadable` or `guard`. */
	topic: string;
	/** The hero rule's text, for a shared topic; else null. */
	hero: string | null;
	pilot: string;
	wins: RuleSource;
	unresolved: boolean;
	/**
	 * The marker the pilot rule carries to settle this conflict: `(settles hero: <topic>@<hash>)`, the hash pinning both the
	 * hero rule's text (or the kind) and the pilot rule's text without its markers.
	 */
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

const GUARD_SOURCES = [
	String.raw`\b(never|don['’]?t|do not|must|requir\w*|ask (first|before)|always ask|only (on|after|with|when|once|if)|approv\w*|permission\w*)\b`,
	String.raw`\b(sign[- ]?offs?|signed[- ]off|wait(s|ing)? (for|on|until)|without|go[- ]ahead|say[- ]so)\b`,
	String.raw`\bneeds?\b[^.]*?\b(word|go[- ]ahead|ok|okay|yes|approval|sign[- ]?off|review)\b`,
	String.raw`\b(merg\w*|push\w*|land(s|ed|ing)?|force[- ]?push\w*|secrets?|credentials?|tokens?|delet\w*|publish\w*)\b`,
	String.raw`\b(hid(e|es|ing|den)|privat\w*|confidential\w*|redact\w*|sensitive|personal|check(s|ed|ing)? with|alone|no [a-z]\w*)\b`,
	String.raw`\b(azure|resource groups?|resources?|subscriptions?|billing|spend\w*|cost\w*)\b`,
];
const GUARD = new RegExp(GUARD_SOURCES.join("|"), "iu");
const GUARDS = new RegExp(GUARD_SOURCES.join("|"), "giu");

/**
 * Guard stems found inside any word, after the text is squashed to its letters (digits read as the letters they stand
 * for): automerge, gitPush, auto_push, API_TOKEN, preapproved, p.u.s.h and pu5h all hold one.
 */
const GUARD_STEMS = ["merg", "push", "delet", "secret", "token", "credential", "password", "apikey", "approv", "publish", "permission", "privat", "confidential", "redact", "azure", "subscription", "resource", "billing", "signoff", "forcepush", "rmrf", "drop", "wipe", "destroy", "teardown", "purge"];
const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s" };
function stemsIn(text: string): string[] {
	const squashed = text.toLowerCase().replace(/[013457@$]/g, (c) => LEET[c]!).replace(/[^\p{L}]+/gu, "");
	return GUARD_STEMS.filter((stem) => squashed.includes(stem));
}

/** Scripts a letter in a word may come from; a word with letters from two of them (a homoglyph) is read as a guard. */
const SCRIPTS = ["Latin", "Cyrillic", "Greek", "Armenian", "Lisu", "Cherokee", "Coptic", "Georgian", "Glagolitic", "Runic", "Ogham", "Vai", "Bamum", "Tifinagh"].map((name) => new RegExp(`\\p{Script=${name}}`, "u"));
/** Letters that look like plain Latin ones: IPA, phonetic and Latin extension blocks, small capitals, dotless i and j, fullwidth forms. */
const LOOKALIKE = /[\u0131\u0237\u0250-\u02AF\u1D00-\u1DBF\u2C60-\u2C7F\uA720-\uA7FF\uAB30-\uAB6F\uFF00-\uFFEF]/u;
function suspicious(text: string): boolean {
	if (LOOKALIKE.test(text)) return true;
	return [...text.matchAll(/[\p{L}\p{M}]+/gu)].some((m) => [...m[0]].reduce((seen, ch) => {
		const i = SCRIPTS.findIndex((re) => re.test(ch));
		if (i >= 0) seen.add(i);
		return seen;
	}, new Set<number>()).size > 1);
}

/** Characters a file can hide text in: format and default-ignorable ones (zero-width, bidi marks, tag characters). */
const HIDDEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

/** The text katy reads: NFKC-normalized, format characters (zero-width joiners, bidi marks, ...) removed. */
export const clean = (text: string) => text.normalize("NFKC").replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");

/** Text as guard words and topics are matched: clean, then decomposed with its combining marks dropped (pu͏sh, pùsh: push). */
const plain = (text: string) => clean(text).normalize("NFKD").replace(/\p{M}/gu, "").normalize("NFKC");



/** A topic's normal form: lowercase, letters and digits of any script, single spaces. */
const normalTopic = (raw: string) => plain(raw).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A word's stem for matching topics: plurals and -ing/-ed forms meet (Merges, Merging and merge; PRs and PR). */
function stem(word: string): string {
	if (word.length <= 2) return word;
	if (word.length === 3) return /[^s]s$/.test(word) ? word.slice(0, 2) : word;
	let w = word.replace(/ie[sd]$/, "y");
	// The longest suffix that leaves three letters: deletions, deleting and delete meet, as do approvals and approving.
	if (w === word) for (const suffix of ["ations", "ation", "ions", "ion", "ings", "ing", "als", "al", "ed", "es", "s"]) if (w.endsWith(suffix) && w.length - suffix.length >= 3) {
		w = w.slice(0, -suffix.length);
		// A doubled last consonant (committ, plann) is one.
		if (/([b-df-hj-np-tv-z])\1$/.test(w) && !/(ll|ss|zz|ff)$/.test(w)) w = w.slice(0, -1);
		break;
	}
	return w.length > 3 ? w.replace(/e$/, "") : w;
}

/** The key two topics are matched by: each word stemmed. */
export function topicKey(topic: string): string {
	return topic.split(" ").map(stem).join(" ");
}

const STOP = new Set(["a", "an", "the", "my", "our", "your", "to", "of", "and", "or", "for", "in", "on", "with", "by", "at", "it", "its", "no", "not"]);
const words = (topic: string) => new Set(topic.split(" ").filter((word) => word && !STOP.has(word)).map(stem));

/** Whether two topics are about the same thing: equal keys, or a shared stemmed word other than a stop word ("Merge PRs" and "Merges"). */
export function topicsMatch(a: string, b: string): boolean {
	if (topicKey(a) === topicKey(b)) return true;
	const left = words(a);
	return [...words(b)].some((word) => left.has(word));
}

/** A bold lead with its colon outside (`**X**:`) or inside (`**X:**`). */
const BOLD_LEAD = /^\*\*([^*\n]+?)(?::\*\*|\*\*\s*:)/;
/** A short plain lead before a colon (`pushes: ...`): no markup, no sentence punctuation. */
const PLAIN_LEAD = /^([^:.!?`*_~\[\]()<>\n]{1,48}):\s/;

/**
 * A rule's topic: a bold lead (`**Pushes**: ...`, `**Pushes:** ...`, or a bold lead with no colon) or a short plain lead
 * before a colon (`pushes: ...`, six words at most), normalized; null when it has neither (a sentence, an italic or dash
 * lead, a longer lead), which katy can't read a topic from.
 */
export function topicOf(text: string): string | null {
	const t = clean(text);
	const bold = BOLD_LEAD.exec(t)?.[1] ?? /^\*\*([^*\n]+?)\*\*(?!\*)/.exec(t)?.[1];
	const lead = bold ?? PLAIN_LEAD.exec(t)?.[1];
	if (!lead || (!bold && lead.trim().split(/\s+/).length > 6)) return null;
	const topic = normalTopic(lead);
	return readable(topic);
}

/** A topic katy can read: one with a word that isn't a stop word ("the", "it" alone say nothing); else null. */
function readable(topic: string | null): string | null {
	return topic && words(topic).size ? topic : null;
}

/** Every `**X**:` or `**X:**` lead inside a rule's text, outside code (each a topic of its own), normalized. */
export function leadsIn(text: string): string[] {
	return [...outsideCode(text).matchAll(/\*\*([^*\n]+?)(?::\*\*|\*\*\s*:)/g)].map((m) => normalTopic(m[1]!)).filter(Boolean);
}

/**
 * A rule's text with its code blanked, each code character a space so positions hold: fenced blocks (three or more
 * backticks or tildes, closed by a run as long; an unclosed one runs to the end), indented code blocks (four spaces or a
 * tab after a blank line), code spans of any backtick run (across lines too) and `<code>`/`<pre>` elements. Markers and
 * leads there don't count.
 */
export function outsideCode(text: string): string {
	const blank = (s: string) => s.replace(/[^\n]/g, " ");
	const lines = text.split("\n");
	const original = [...lines];
	let fence: { ch: string; n: number } | null = null;
	let indented = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const prevBlank = i === 0 || !original[i - 1]!.trim();
		if (fence) {
			const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
			if (close && close[1]![0] === fence.ch && close[1]!.length >= fence.n) fence = null;
			lines[i] = blank(line);
			continue;
		}
		const open = /^\s*(`{3,}|~{3,})/.exec(line);
		if (open) {
			fence = { ch: open[1]![0]!, n: open[1]!.length };
			lines[i] = blank(line);
			continue;
		}
		// An indented code block: four spaces or a tab, after a blank line (or on from one), and not a list item.
		const code = /^(?: {4,}|\t)/.test(line) && !/^\s*(?:[-*+]|\d+[.)])\s/.test(line);
		if (code && (prevBlank || indented)) {
			lines[i] = blank(line);
			indented = true;
		} else indented = indented && !line.trim() ? true : false;
	}
	let out = lines.join("\n");
	out = out.replace(/<(code|pre)\b[^>]*>[\s\S]*?(<\/\1\s*>|$)/gi, blank);
	out = out.replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, blank);
	return out;
}

/** A nested list item, at any depth. */
const NESTED_ITEM = /^\s+(?:[-*+]|\d+[.)])\s/;
/** A line with a lead of its own: a bold lead (colon in or out) or a short plain lead, after an optional list marker. */
const OWN_LEAD = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\*\*[^*\n]+?(?::\*\*|\*\*\s*:)|[^:.!?`*_~\[\]()<>\n]{1,48}:\s)/;

/** Real frontmatter only: a first `---` block of `key: value` lines. Else the `---` is a thematic break and the rules stay. */
function stripFrontmatter(markdown: string): string {
	const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
	if (!m) return markdown;
	const lines = m[1]!.split(/\r?\n/).filter((l) => l.trim());
	const yaml = lines.length > 0 && /^[A-Za-z0-9_-]+\s*:/.test(lines[0]!) && lines.every((l) => /^(\s+|- |[A-Za-z0-9_-]+\s*:)/.test(l));
	return yaml ? markdown.slice(m[0].length) : markdown;
}

/** The fence lines that open a fence closed later; an unclosed fence opener is text, so it can't swallow the rules after it. */
function fenceOpeners(lines: string[]): Set<number> {
	const opens = new Set<number>();
	for (let i = 0; i < lines.length; i++) {
		const open = /^\s*(`{3,}|~{3,})/.exec(lines[i]!);
		if (!open) continue;
		const ch = open[1]![0]!;
		const n = open[1]!.length;
		for (let j = i + 1; j < lines.length; j++) {
			const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[j]!);
			if (close && close[1]![0] === ch && close[1]!.length >= n) {
				opens.add(i);
				i = j;
				break;
			}
		}
	}
	return opens;
}

/**
 * The rules of one KATY.md: each list item or paragraph under its nearest heading. A nested item, or a continuation line
 * with a lead of its own, is a rule of its own (so nothing rides along with its parent's topic); fenced and indented code
 * stays with the rule it's in.
 */
export function parseRules(markdown: string, source: RuleSource): KatyRule[] {
	// The hero's frontmatter and comments are no rules. The pilot's are read as text, so nothing in their file hides from the fold.
	const body = source === "hero" ? stripFrontmatter(clean(markdown)).replace(/<!--[\s\S]*?-->/g, "") : clean(markdown).replace(/<!--|-->/g, " ");
	// Lone CRs are line ends too (CommonMark), so nothing hides on a line the fold reads as one.
	const lines = body.split(/\r\n|\r|\n/);
	const openers = fenceOpeners(lines);
	const rules: KatyRule[] = [];
	let section: string | null = null;
	let sectionTopic: string | null = null;
	let current: string[] = [];
	let fence: { ch: string; n: number } | null = null;
	const isItem = (line: string) => /^(?:[-*+]|\d+[.)])\s/.test(line);
	let split = false;
	let empty = false;
	/** A pilot heading with no rule under it is read as a rule itself, so nothing in their file goes unread. */
	const emptyHeading = () => {
		if (source === "pilot" && empty && section) {
			current = [section];
			flush();
		}
		empty = false;
	};
	const flush = () => {
		const text = current.join("\n").trim();
		current = [];
		const wasSplit = split;
		split = false;
		if (!text) return;
		empty = false;
		const lead = text.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
		const bare = lead.replace(SETTLE_MARKER, "");
		// A rule with no lead of its own takes its heading's topic (a ## heading or deeper: the # title names the file).
		const topic = topicOf(bare) ?? sectionTopic;
		const topics = [...new Set([...(topic ? [topic] : []), ...leadsIn(bare)])];
		// Guard words anywhere: the rule's text with its markers' labels, and its heading; a homoglyph word reads as one.
		const scanned = plain(`${section ?? ""}\n${lead}`);
		const guards = [...new Set([...scanned.matchAll(GUARDS)].map((m) => normalTopic(m[0])))].filter(Boolean);
		for (const stem of stemsIn(scanned)) if (!guards.some((g) => g.replace(/\s/g, "").includes(stem) || stem.includes(g.replace(/\s/g, "")))) guards.push(`${stem}*`);
		if (suspicious(clean(`${section ?? ""}\n${lead}`))) guards.push("lookalike letters");
		rules.push({ source, section, topic, topics, text: lead, guard: guards.length > 0, guards, ...(wasSplit ? { split: true } : {}) });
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
		const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
		const setext = /^ {0,3}(=+|-+)\s*$/.exec(line);
		if (heading) {
			flush();
			emptyHeading();
			empty = true;
			section = heading[2] || null;
			sectionTopic = section && heading[1]!.length > 1 ? readable(normalTopic(section)) : null;
		} else if (setext && current.length === 1 && !isItem(current[0]!) && !/^\s/.test(current[0]!)) {
			// A setext heading (a line, then === or ---) is a heading too, not a rule.
			const title = current[0]!.trim() || null;
			current = [];
			emptyHeading();
			empty = true;
			section = title;
			sectionTopic = section && setext[1]![0] === "-" ? readable(normalTopic(section)) : null;
		} else if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
			// A thematic break ends a rule and is none itself.
			flush();
		} else if (!line.trim()) {
			// A blank line ends a paragraph; a list item runs on until the next item, heading or unindented paragraph.
			if (current.length && !isItem(current[0]!)) flush();
			else if (current.length) current.push("");
		} else if (isItem(line)) {
			flush();
			current.push(line);
		} else if (current.length && (NESTED_ITEM.test(line) || OWN_LEAD.test(line))) {
			// A nested item, or a continuation line with a lead of its own, is a rule of its own: otherwise it would ride
			// along with its parent's topic and win when that one is settled.
			flush();
			split = true;
			current.push(line.trim());
		} else if (/^\s/.test(line) || (current.length && current.at(-1)!.trim())) {
			current.push(line);
		} else {
			flush();
			current.push(line);
		}
	}
	flush();
	emptyHeading();
	return rules;
}

const collapse = (text: string) => clean(text).replace(/\s+/g, " ").trim();

/** The short hash of a text, whitespace collapsed. */
export function ruleHash(text: string): string {
	return createHash("sha256").update(collapse(text)).digest("hex").slice(0, 8);
}

/** A settle marker in a rule's text, stripped before reading its topics and hashing it. */
const SETTLE_MARKER = /\s*\(settles hero: [^@()\n]*@[0-9a-f]{8,64}\)/g;

/** A pilot rule's text without its settle markers: what a marker pins of it. */
export function pilotCore(text: string): string {
	// Only markers outside code come off: one written inside code is the rule's text, and so pinned.
	const outside = outsideCode(text);
	let out = "";
	let at = 0;
	for (const m of outside.matchAll(SETTLE_MARKER)) {
		out += text.slice(at, m.index);
		at = m.index! + m[0].length;
	}
	return out + text.slice(at);
}

/**
 * What a conflict's marker pins on the hero side: the hero rule's text (and heading) for a shared topic; else the kind,
 * the topic and every hero rule, so a rule added to the hero since asks again.
 */
function heroSide(kind: ConflictKind, topic: string, hero: KatyRule | null, heroRules: KatyRule[]): string {
	const one = (rule: KatyRule) => `${collapse(rule.section ?? "")}\n${collapse(rule.text)}`;
	return kind === "shared" ? `hero:${one(hero!)}` : `${kind}:${topic}\n${heroRules.map(one).join("\n")}`;
}

/** The marker that settles a conflict: its topic, and a hash pinning both sides (the hero's, and the pilot rule's heading and text without its markers). */
export function settleMarker(kind: ConflictKind, topic: string, hero: KatyRule | null, pilot: KatyRule, heroRules: KatyRule[] = hero ? [hero] : []): string {
	const mine = `${collapse(pilot.section ?? "")}\n${collapse(pilotCore(pilot.text))}`;
	// 64 bits: a marker can't be reused on another text by finding a collision (32 bits fell to a birthday search in seconds).
	const hash = createHash("sha256").update(`${heroSide(kind, topic, hero, heroRules)}\n${mine}`).digest("hex").slice(0, 16);
	return `(settles hero: ${topic}@${hash})`;
}

/** The settle markers a pilot rule carries outside code, as written. */
function markersIn(text: string): string[] {
	return [...outsideCode(text).matchAll(/\(settles hero: [^@()\n]*@[0-9a-f]{8,64}\)/g)].map((m) => m[0]);
}

/** Hero rules a pilot topic pairs with: by a topic of theirs, or, for a hero rule katy can't read a topic from, by a word of its text. */
function pairsWith(heroRules: KatyRule[], topic: string): KatyRule[] {
	return heroRules.filter((rule) => {
		if (rule.topics.some((t) => topicsMatch(t, topic))) return true;
		if (rule.topics.length) return false;
		const text = words(normalTopic(rule.text));
		return [...words(topic)].some((w) => text.has(w));
	});
}

/**
 * Folds the hero's rules and the pilot's into one ordered set, failing closed. For each pilot rule, katy lists what the
 * pilot has to settle: every hero rule one of its topics pairs with (`shared`), its being unreadable when katy can read
 * no topic from it, any guard words in it no shared topic covers (`guard`), and any other topic in it that pairs with no
 * hero rule (`rider`). The rule is settled only when every one of those carries its marker, each pinning both rules'
 * texts; until then all of them are `unresolved`, the hero's rules stay in force and the pilot's rule isn't. Settled, the
 * pilot's rule holds for them, except that a hero safety guard stays in force.
 */
export function foldRules(hero: string | null, pilot: string | null, files: KatyRules["files"] = { hero: null, pilot: null }): KatyRules {
	const heroRules = hero ? parseRules(hero, "hero") : [];
	const pilotRules = pilot ? parseRules(pilot, "pilot") : [];
	const conflicts: RuleConflict[] = [];
	if (!heroRules.length) return { files, rules: [...heroRules, ...pilotRules], conflicts };
	// Text the pilot's file hides (tag characters, zero-width or bidi marks) is read by no fold but shown raw: nothing of
	// theirs is in force until it's gone. No marker settles this.
	if (pilot && HIDDEN.test(pilot.normalize("NFKC"))) {
		for (const mine of pilotRules) mine.overriddenBy = "hero";
		conflicts.push({ kind: "unreadable", topic: "hidden characters", hero: null, pilot, wins: "hero", unresolved: true, settle: "", why: "the pilot's KATY.md holds invisible characters (format, zero-width, bidi or tag characters), which can hide text: none of their rules is in force until they remove them; no marker settles this" });
		return { files, rules: [...heroRules, ...pilotRules], conflicts };
	}
	for (const mine of pilotRules) {
		const asks: { kind: ConflictKind; topic: string; hero: KatyRule | null }[] = [];
		const paired = new Set<KatyRule>();
		const sharedTopics: string[] = [];
		const pair = (topic: string, rule: KatyRule) => {
			if (paired.has(rule)) return;
			paired.add(rule);
			asks.push({ kind: "shared", topic, hero: rule });
			if (!sharedTopics.includes(topic)) sharedTopics.push(topic);
		};
		for (const topic of mine.topics) for (const rule of pairsWith(heroRules, topic)) pair(topic, rule);
		// A hero topic named anywhere in the pilot rule or its heading, not only in a lead, pairs too.
		const mineWords = words(normalTopic(`${mine.section ?? ""} ${pilotCore(mine.text)}`));
		for (const rule of heroRules) for (const t of rule.topics) if ([...words(t)].some((w) => mineWords.has(w))) pair(t, rule);
		if (!mine.topic) asks.push({ kind: "unreadable", topic: "unreadable", hero: null });
		// A rule split off the one before it may only make sense with it ("the trunk too"): asked whatever its topic.
		if (mine.split && mine.topic && !asks.length) asks.push({ kind: "rider", topic: mine.topic, hero: null });
		const unpairedTopics = mine.topics.filter((t) => !sharedTopics.includes(t));
		// A rule naming one topic of its own, which no hero rule shares, is the pilot's alone; any other topic beside one is a rider.
		if (mine.topics.length > 1 || asks.length) for (const t of unpairedTopics) asks.push({ kind: "rider", topic: t, hero: null });
		// A guard word is covered only by a shared hero rule that is itself a guard holding it; else it is asked on its own.
		const heroGuards = [...paired].filter((rule) => rule.guard).flatMap((rule) => rule.guards);
		const uncovered = mine.guards.filter((g) => !heroGuards.some((h) => topicsMatch(h.replace(/\*$/, ""), g.replace(/\*$/, ""))));
		if (uncovered.length) asks.push({ kind: "guard", topic: "guard", hero: null });
		if (!asks.length) continue;
		const carried = new Set(markersIn(mine.text));
		const marked = asks.map((a) => ({ ...a, settle: settleMarker(a.kind, a.topic, a.hero, mine, heroRules) }));
		// Settled only by exactly the markers this fold issues: a missing one, or any other (a forged label carrying text), isn't.
		const issued = new Set(marked.map((a) => a.settle));
		const settled = marked.every((a) => carried.has(a.settle)) && [...carried].every((m) => issued.has(m));
		const stale = !settled && carried.size > 0;
		if (!settled) mine.overriddenBy = "hero";
		for (const a of marked) {
			const wins: RuleSource = settled && !(a.hero?.guard ?? false) ? "pilot" : "hero";
			if (settled && a.hero && wins === "pilot") a.hero.overriddenBy = "pilot";
			conflicts.push({
				kind: a.kind,
				topic: a.topic,
				hero: a.hero?.text ?? null,
				pilot: mine.text,
				wins,
				unresolved: !settled,
				settle: a.settle,
				why: !settled
					? stale
						? "the pilot's rule carries settle markers, but not every one this fold asks for, as written: one of the two rules changed since, or something new in it is unsettled; the hero's rules stay in force and the pilot's isn't; ask the pilot again"
						: a.kind === "shared"
							? "a hero rule and the pilot's share a topic: the hero's stays in force until the pilot settles it; ask them and record each of the rule's `settle` markers"
							: a.kind === "unreadable"
								? "katy can't read a topic from the pilot's rule: it isn't in force until the pilot settles it; ask them what it covers, and record the answer"
								: a.kind === "guard"
									? `the pilot's rule holds guard words (${uncovered.join(", ")}) none of its shared topics covers: it isn't in force until the pilot settles it`
									: "the pilot's rule names a second topic no hero rule shares: it isn't in force until the pilot settles every topic in it"
					: a.hero?.guard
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
