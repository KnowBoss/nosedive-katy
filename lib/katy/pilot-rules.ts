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
	/** A safety guard (never, ask first, only on, approval, force push, secrets, deleting): a pilot rule may tighten it, never loosen it. */
	guard: boolean;
	/** Set on the rule that lost a conflict: the source whose rule wins over it. */
	overriddenBy?: RuleSource;
};

/** A hero rule and a pilot rule on the same topic, and which one katy works by. */
export type RuleConflict = { topic: string; hero: string; pilot: string; wins: RuleSource; why: string };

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

const GUARD = /\b(never|ask (first|before)|always ask|must not|only (on|after|with|when|once)|approv\w*|force[- ]?push\w*|secrets?|credentials?|delet\w*)\b/i;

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
	let current: string[] = [];
	let fence = false;
	const flush = () => {
		const text = current.join("\n").trim();
		current = [];
		if (!text) return;
		const lead = text.replace(/^(?:[-*+]|\d+[.)])\s+/, "");
		rules.push({ source, section, topic: topicOf(lead), text: lead, guard: GUARD.test(lead) });
	};
	for (const line of body.split(/\r?\n/)) {
		if (/^\s*(```|~~~)/.test(line)) fence = !fence;
		if (fence || /^\s*(```|~~~)/.test(line)) {
			current.push(line);
			continue;
		}
		const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
		if (heading) {
			flush();
			section = heading[1] || null;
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
 * Folds the hero's rules and the pilot's into one ordered set. Where a pilot rule shares a topic with a hero rule, the
 * pilot's wins (their own permissions and preferences) unless the hero's is a safety guard, which it may not loosen.
 */
export function foldRules(hero: string | null, pilot: string | null, files: KatyRules["files"] = { hero: null, pilot: null }): KatyRules {
	const heroRules = hero ? parseRules(hero, "hero") : [];
	const pilotRules = pilot ? parseRules(pilot, "pilot") : [];
	const conflicts: RuleConflict[] = [];
	for (const mine of pilotRules) {
		if (!mine.topic) continue;
		for (const theirs of heroRules.filter((rule) => rule.topic === mine.topic)) {
			const wins: RuleSource = theirs.guard ? "hero" : "pilot";
			(wins === "hero" ? mine : theirs).overriddenBy = wins;
			conflicts.push({
				topic: mine.topic,
				hero: theirs.text,
				pilot: mine.text,
				wins,
				why: wins === "hero"
					? "the hero's rule is a safety guard: the pilot's own rule may tighten it, never loosen it; work by the hero's, and the pilot's only where it is stricter"
					: "the pilot's own rule wins on their own permissions and preferences",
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
