// The hold window of the pilot's ✓ (goal brij-thread-ack; Dan Stace, 2026-12-10: "so maybe it's [checkmark] then you
// post what you'll do next and close it on the timer, and i see an icon that's like no-entry or something to hold it"):
// how long katy's posted plan waits for the pilot's hold before katy closes the thread and follows it. The defaults
// below are the goal's recommended ones, pending Dan's feel test: change them here.

import { readFile } from "node:fs/promises";

/** The window when the pilot's KATY.md doesn't set one. */
export const HOLD_WINDOW_DEFAULT_MS = 2 * 60_000;
/** The shortest window a KATY.md may set: shorter is raised to it. */
export const HOLD_WINDOW_MIN_MS = 30_000;
/** The longest: longer is cut to it. */
export const HOLD_WINDOW_MAX_MS = 30 * 60_000;

/** The pilot's KATY.md line that sets it: a list item or a line `Hold window: <duration>` (bold or not), e.g. `- **Hold window**: 90s`. */
const LINE = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?hold window(?:\*\*|__)?\s*:\s*(?:\*\*|__)?\s*(.+?)\s*$/im;
/** One part of a duration: an amount and its unit (seconds or minutes); `1m30s` is two. */
const PART = /(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m)(?![a-z])\s*/giy;

export type HoldWindow = { ms: number; source: "default" | "katy.md"; warning?: string };

/** A duration such as `90s`, `2m`, `1m30s`, `1m 30s`, `1.5 minutes`, or null. */
export function parseHoldDuration(value: string): number | null {
	const text = value.replace(/[*_`]/g, "").trim();
	let ms = 0;
	let at = 0;
	PART.lastIndex = 0;
	for (let match = PART.exec(text); match; match = PART.exec(text)) {
		ms += Number(match[1]) * (/^s/i.test(match[2]!) ? 1_000 : 60_000);
		at = PART.lastIndex;
	}
	if (!text || at !== text.length) return null;
	return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : null;
}

/** The window a KATY.md's text sets, kept between 30 s and 30 min; the default when it sets none or one it can't read. */
export function holdWindowFrom(text: string | null | undefined): HoldWindow {
	const match = text ? LINE.exec(text) : null;
	if (!match) return { ms: HOLD_WINDOW_DEFAULT_MS, source: "default" };
	const ms = parseHoldDuration(match[1]!);
	if (ms === null) return { ms: HOLD_WINDOW_DEFAULT_MS, source: "default", warning: `KATY.md's "Hold window: ${match[1]}" isn't a duration like 90s or 2m: the default, 2m, holds.` };
	const kept = Math.min(HOLD_WINDOW_MAX_MS, Math.max(HOLD_WINDOW_MIN_MS, ms));
	return { ms: kept, source: "katy.md", ...(kept !== ms ? { warning: `KATY.md's hold window ${match[1]} is kept between 30s and 30m: ${kept / 1_000}s.` } : {}) };
}

/** The window the pilot's own KATY.md (`.nosedive/local/KATY.md`) sets, read when katy posts its plan. */
export async function readHoldWindow(path: string): Promise<HoldWindow> {
	return holdWindowFrom(await readFile(path, "utf8").catch(() => null));
}
