import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Hero } from "./hero.ts";
import { frontMatter, isPilotDoc, pilotForm, warnBarePilot } from "./pilot-kind.ts";
import { stateConfig } from "./state.ts";

/** What onboard says for a pilot whose doc gives no pronouns: katy never guesses them from a name. */
export const PRONOUNS_NOT_GIVEN = "not given, use they/them";

/** A pilot of the hero as onboard lists it: the doc's `name`, its `# title`, and the pronouns the doc gives. */
export type HeroPilot = { name: string; title: string | null; pronouns: string; given: boolean };

// A pronoun set written as a slash pair (or triple): she/her, he/him, they/them, she/they, xe/xem/xyr.
const SUBJECT = "she|he|they|xe|ze|zie|ey|fae|ae|it";
const OBJECT = "her|hers|him|his|them|their|theirs|xem|xyr|zir|hir|em|eir|faer|aer|its|she|he|they";
const SLASHED = new RegExp(`\\b(?:${SUBJECT})\\s*/\\s*(?:${OBJECT})(?:\\s*/\\s*[a-z]+)?\\b`, "i");
const MAX = 40;

const slashed = (text: string | undefined): string | null => {
	const hit = text ? SLASHED.exec(text)?.[0] : undefined;
	return hit ? hit.replace(/\s+/g, "").toLowerCase() : null;
};
/** A one-line value of at most 40 characters, its quotes dropped; else null. */
const plain = (text: string | undefined): string | null => {
	const value = text?.trim().replace(/^["']|["']$/g, "").trim();
	return value && value.length <= MAX && !/[\r\n]/.test(value) ? value : null;
};

/**
 * The pronouns a pilot doc gives, or null when it gives none: `meta.pronouns`, else a `Pronouns: …` line in its body,
 * else a slash pair (she/her, they/them) in its gist, else one in its body. Never read from the pilot's name.
 */
export function pilotPronouns(text: string): string | null {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
	const head = match?.[1] ?? "";
	const body = match?.[2] ?? text;
	const meta = /^\s+pronouns:[ \t]*(.*)$/m.exec(head)?.[1];
	if (meta !== undefined) return slashed(meta) ?? plain(meta);
	const line = /^[\s>*_-]*pronouns\**:\**[ \t]*(.*)$/im.exec(body)?.[1];
	const said = slashed(line) ?? plain(line);
	if (said) return said;
	const gist = /^gist:[ \t]*(.*)$/m.exec(head)?.[1];
	return slashed(gist) ?? slashed(body);
}

/**
 * The hero's pilot doc named `name` (its path), or null when there is none: katy's pilot kind, or a hero's own
 * `kind: pilot`, warned of once (lib/katy/pilot-kind.ts).
 */
export function pilotDocFile(heroDir: string, name: string): string | null {
	let files: string[];
	try {
		files = readdirSync(join(heroDir, "kb")).filter((file) => file.endsWith(".md"));
	} catch {
		return null;
	}
	for (const file of files) {
		const path = join(heroDir, "kb", file);
		let head: string | null;
		try {
			head = frontMatter(readFileSync(path, "utf8"));
		} catch {
			continue;
		}
		if (isPilotDoc(head) && /^name:\s*["']?([^"'\s]+)/m.exec(head)?.[1] === name) {
			warnBarePilot(head, join("kb", file));
			return path;
		}
	}
	return null;
}

/**
 * The `meta.timezone` a pilot doc's text gives, as written (quotes dropped), or null when it gives none: the pilot's own
 * IANA zone (katy-rpc 1.28.13, lib/katy/timezone.ts). Whether it is valid is the caller's to check.
 */
export function pilotDocTimeZone(text: string): string | null {
	const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
	const value = /^\s+timezone:[ \t]*(.*)$/m.exec(head)?.[1];
	return value === undefined ? null : plain(value);
}

/**
 * The current pilot's doc: the pilot katy's state resolves (`stateConfig`: KATY_STATE_PILOT, the hero's `katy:
 * state-pilot`, else the `kind: pilot` doc whose `meta.git-email` is `git config user.email`), or null when none.
 */
export async function currentPilotDoc(hero: Hero, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
	const pilot = await stateConfig(hero, env).then((config) => config.pilot, () => null);
	return pilot ? pilotDocFile(hero.dir, pilot) : null;
}

/**
 * A clock's way to the pilot's doc: `find` runs again on every call while it found none (a doc made while katy runs
 * counts at once), and once `recheckMs` has passed since it last ran (another pilot's doc counts within it); a failed
 * `find` is none.
 */
export function pilotDocLookup(find: () => Promise<string | null>, now: () => number = Date.now, recheckMs = 60_000): () => Promise<string | null> {
	let found: string | null = null;
	let at = -Infinity;
	return async () => {
		if (found && now() - at < recheckMs) return found;
		at = now();
		found = await find().catch(() => null);
		return found;
	};
}

/** The pilot doc's `meta.timezone` from its file, or null when the file can't be read or gives none. */
export function readPilotDocTimeZone(file: string): string | null {
	try {
		return pilotDocTimeZone(readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

/** A pilot doc katy:doctor warns of: a hero's own bare `kind: pilot`, or one whose katy scope pins a stale schema. */
export type PilotDocIssue = { path: string; id: string | null; name: string | null; issue: "bare" | "stale"; pinned?: string };

/**
 * The hero's pilot docs katy warns of, each with its path from the hero and its id, for `katy:doctor`: a hero's own bare
 * `kind: pilot` (no canonical katy scope; deprecated), or a katy pilot whose scope pins a schema digest other than
 * katy's current one (stale).
 */
export function barePilotDocs(heroDir: string): PilotDocIssue[] {
	let files: string[];
	try {
		files = readdirSync(join(heroDir, "kb")).filter((file) => file.endsWith(".md")).sort();
	} catch {
		return [];
	}
	const issues: PilotDocIssue[] = [];
	for (const file of files) {
		let head: string | null;
		try {
			head = frontMatter(readFileSync(join(heroDir, "kb", file), "utf8"));
		} catch {
			continue;
		}
		const form = pilotForm(head);
		const doc = { path: join("kb", file), id: /^id:\s*["']?([^"'\s]+)/m.exec(head ?? "")?.[1] ?? null, name: /^name:\s*["']?([^"'\s]+)/m.exec(head ?? "")?.[1] ?? null };
		if (form.form === "bare") issues.push({ ...doc, issue: "bare" });
		else if (form.form === "canonical" && form.stale) issues.push({ ...doc, issue: "stale", pinned: form.stale });
	}
	return issues;
}

/**
 * Every pilot doc in the hero's `kb/` (katy's `pilot` kind; a hero's own bare `kind: pilot` too, warned of once), by
 * name, with the pronouns it gives (else {@link PRONOUNS_NOT_GIVEN}), so katy has each pilot's at hand before it refers
 * to one. A doc that can't be read, or has no name, is left out.
 */
export function heroPilots(heroDir: string): HeroPilot[] {
	let files: string[];
	try {
		files = readdirSync(join(heroDir, "kb")).filter((file) => file.endsWith(".md"));
	} catch {
		return [];
	}
	const pilots: HeroPilot[] = [];
	for (const file of files) {
		let text: string;
		try {
			text = readFileSync(join(heroDir, "kb", file), "utf8");
		} catch {
			continue;
		}
		const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
		if (!match || !isPilotDoc(match[1])) continue;
		const name = /^name:\s*["']?([^"'\s]+)/m.exec(match[1])?.[1];
		if (!name) continue;
		warnBarePilot(match[1]!, join("kb", file));
		const title = /^#\s+(.+?)\s*$/m.exec(match[2])?.[1] ?? null;
		const pronouns = pilotPronouns(text);
		pilots.push({ name, title, pronouns: pronouns ?? PRONOUNS_NOT_GIVEN, given: pronouns !== null });
	}
	return pilots.sort((a, b) => a.name.localeCompare(b.name));
}
