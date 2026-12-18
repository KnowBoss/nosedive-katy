import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PRESENCE_LABELS, presenceOf, type KatyChannel, type KatyEvent } from "./channel.ts";
import { wrappedUp } from "./breaktime.ts";
import { midnightAfter, pilotTimeZone, wallClock } from "./timezone.ts";

/**
 * Katy's idle takeover: each pilot can set a timer in their KATY.md for how long katy waits before taking over; katy
 * starts a new thread shortly before taking over, and the pilot can defer it for chunks of time. The pilot's own
 * `.nosedive/local/KATY.md` turns it on with one list item, and may set the warning's lead:
 *
 *     - **Take over after**: 30m
 *     - **Warn before**: 5m
 *
 * A duration is one or more `<number><unit>` (s, m, h, d, in short or long form: `90s`, `1h 30m`, `45 min`, `2 hours`); a
 * bare number is minutes; `off`, `never`, `none` or `0` turns it off. Bold, a colon and case are optional. No line: off.
 * The warning's lead defaults to 5 minutes; a lead as long as the timer or longer warns at half the timer.
 *
 * While the pilot is here, katy's clock (lib/katy/rpc.ts runs it in an app's katy:rpc) takes the pilot's last action (a
 * message, chat-mode turns included, an answer, a thread action but seen, any request or switch they made) and:
 * - at the deadline minus the lead, opens one thread "You look away: in <n> min I'll carry on with the work" with a
 *   Decide: +15 min, +1 h, Not today;
 * - a pick defers the deadline by that chunk (Not today: to the pilot's next midnight, in their timezone, see
 *   lib/katy/timezone.ts); any other action cancels it; each button carries a hint saying what it does;
 * - at the deadline, with neither, marks the pilot away from the keyboard (`by: timeout`) and says so in that thread:
 *   "You're in Tidy; I'm carrying on with the work". Tidy is the pilot's, never katy's: it is katy's cue to find work and
 *   line up draft PRs for the pilot to approve on their return. Nothing reaches production while the pilot is away,
 *   so the wording never says shipping (after a moot, the pilot chose "carry on").
 * Away or stop: no clock. Every step is an event in katy's log, under its lock, so two clocks never act twice.
 */
/** `timeZone`: the pilot doc's `meta.timezone`, set by the caller (lib/katy/timezone.ts); never read from KATY.md. */
export type TakeoverConfig = { afterMs: number; warnMs: number; timeZone?: string };

export const DEFER_OPTIONS = ["+15 min", "+1 h", "Not today"] as const;
/** What each of the warning's buttons does, the option's hint an app shows with it. */
export const DEFER_HINTS: Record<(typeof DEFER_OPTIONS)[number], string> = {
	"+15 min": "Give it 15 minutes from now before I carry on with the work.",
	"+1 h": "Give it an hour from now before I carry on with the work.",
	"Not today": "I won't carry on with the work before your midnight; once you act again, the usual idle timer starts over.",
};
const DEFER_MS: Record<string, number> = { "+15 min": 15 * 60_000, "+1 h": 60 * 60_000 };
export const DEFAULT_WARN_MS = 5 * 60_000;
/** Who an automatic presence switch names: the clock's takeover, or the pilot's action in an app while away. */
export const BY_TIMEOUT = "timeout";
export const BY_AUTO = "auto";
/** Who the End of day's Wrap up for me names (lib/katy/breaktime.ts re-exports it). */
export const BY_WRAP_UP = "wrap-up";

const UNITS: Record<string, number> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/** A duration in ms, null for off, undefined when it can't be read. */
export function parseDuration(text: string): number | null | undefined {
	const value = text.replace(/[*_`]/g, "").trim().toLowerCase();
	if (/^(off|never|none|no|0)\b/.test(value)) return null;
	if (/^\d+(\.\d+)?$/.test(value)) return Math.round(Number(value) * UNITS.m!);
	let total = 0;
	let found = false;
	const pattern = /(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/g;
	for (const match of value.matchAll(pattern)) {
		found = true;
		total += Number(match[1]) * UNITS[match[2]![0]!]!;
	}
	if (!found) return undefined;
	return total > 0 ? Math.round(total) : null;
}

/** The setting a KATY.md line names (`- **Take over after**: 30m`), or undefined. */
export function setting(text: string, name: RegExp): string | undefined {
	for (const line of text.split(/\r?\n/)) {
		const match = /^\s*(?:[-*+]\s+)?(.*)$/.exec(line)!;
		const body = match[1]!.replace(/[*_`]/g, "").trim();
		const named = new RegExp(`^${name.source}\\s*[:=-]?\\s*(.+)$`, "i").exec(body);
		if (named) return named[1]!.trim();
	}
	return undefined;
}

/** The takeover the pilot's KATY.md sets, or null when it is off (no line, `off`, or a value katy can't read). */
export function parseTakeover(text: string): TakeoverConfig | null {
	const after = setting(text, /take[\s-]?over after/);
	if (after === undefined) return null;
	const afterMs = parseDuration(after);
	if (!afterMs) return null;
	const warn = setting(text, /warn before/);
	const parsed = warn === undefined ? DEFAULT_WARN_MS : parseDuration(warn);
	// A lead as long as the timer or longer would warn at once: warn at half the timer instead.
	const lead = parsed ?? 0;
	const warnMs = lead >= afterMs ? Math.round(afterMs / 2) : lead;
	return { afterMs, warnMs };
}

/** The takeover in the pilot's own `.nosedive/local/KATY.md`, or null. */
export function takeoverConfig(local: string): TakeoverConfig | null {
	const file = join(local, "KATY.md");
	if (!existsSync(file)) return null;
	try {
		return parseTakeover(readFileSync(file, "utf8"));
	} catch {
		return null;
	}
}

/** Whether an event is the pilot acting (not reading, not katy, not an automatic switch). */
export function isPilotAction(event: KatyEvent): boolean {
	if (event.kind === "message") return event.from === "pilot";
	if (event.kind === "answer") return true;
	if (event.kind === "thread") return event.by === "pilot" && event.action !== "seen";
	// Another session's handoff is never the pilot's, whatever it carries.
	if (event.kind === "signal" && event.type === "handoff") return false;
	if (event.kind === "signal") return Boolean(event.user) && event.user !== BY_AUTO && event.user !== BY_TIMEOUT && event.user !== BY_WRAP_UP;
	return false;
}

type Question = Extract<KatyEvent, { kind: "question" }>;

/** What the clock sees: the last action, the deadline, and the latest warning and where it stands. */
export function takeoverState(events: readonly KatyEvent[], config: TakeoverConfig) {
	const zone = pilotTimeZone(events, config.timeZone);
	const presence = presenceOf(events);
	let last = 0;
	for (const event of events) if (isPilotAction(event)) last = Math.max(last, Date.parse(event.at));
	// Back to here (the pilot, or their action while away) starts the clock again.
	if (presence.presence === "here" && presence.since) last = Math.max(last, Date.parse(presence.since));
	const warnings = events.filter((event): event is Question => event.kind === "question" && Boolean(event.takeover));
	const warning = warnings[warnings.length - 1];
	let outcome: "cancelled" | "deferred" | "taken" | undefined;
	let answer: Extract<KatyEvent, { kind: "answer" }> | undefined;
	if (warning) {
		for (const event of events) {
			if (event.kind === "message" && event.from === "katy" && event.takeover?.question === warning.id) outcome = event.takeover.outcome;
			if (event.kind === "answer" && event.question === warning.id && !answer) answer = event;
		}
	}
	let deadline = last ? last + config.afterMs : null;
	let label: string | undefined;
	if (answer && warning) {
		label = warning.options.find((option) => option.id === answer!.option)?.label;
		const at = Date.parse(answer.at);
		// The pick is the latest action: the deferral sets the deadline, unless the pilot acted again since.
		if (label && at >= last) deadline = label === "Not today" ? midnightAfter(at, zone) : at + (DEFER_MS[label] ?? config.afterMs);
	}
	// Acted since the warning: any pilot action logged after it but the pick that answers it.
	const after = warning ? events.slice(events.indexOf(warning) + 1) : [];
	const actedSince = after.some((event) => isPilotAction(event) && !(event.kind === "answer" && event.question === warning!.id));
	return { presence, last: last || null, deadline, warning, outcome, answer, label, actedSince, zone };
}

/**
 * One tick of katy's idle clock, at `now`: opens the warning, defers, cancels or takes over, writing what it did to the
 * log under its lock. `session` is who katy's events name (the claim's, else `katy-clock`). Answers what it did.
 */
export type TakeoverStep = { step: "off" | "idle" | "warned" | "deferred" | "cancelled" | "taken"; deadline?: string; thread?: string };
export async function takeoverTick(channel: KatyChannel, config: TakeoverConfig | null, session: string): Promise<TakeoverStep> {
	if (!config) return { step: "off" };
	return channel.transact<TakeoverStep>(async (events, { mint, iso, now }) => {
		const state = takeoverState(events, config);
		const at = now();
		const clock = (ms: number) => wallClock(ms, state.zone);
		const say = (text: string, thread: string, takeover: { question: string; outcome: "cancelled" | "deferred" | "taken"; until?: string }): KatyEvent =>
			({ kind: "message", id: mint(), at: iso(), from: "katy", text, thread, session, attention: "fyi", takeover });
		const open = state.warning && !state.outcome ? state.warning : undefined;
		// The pilot wrapped up for the day (End of day): no takeover until their next working day, and an open warning ends.
		if (wrappedUp(events, at)) {
			if (open) return { append: [say("You've wrapped up for the day: no takeover until tomorrow.", open.thread ?? open.id, { question: open.id, outcome: "cancelled" })], result: { step: "cancelled", thread: open.thread ?? open.id } };
			return { append: [], result: { step: "idle" } };
		}
		if (open) {
			const thread = open.thread ?? open.id;
			if (state.answer && state.label) {
				const until = state.deadline ?? at;
				const text = state.label === "Not today" ? "Not today, then: I won't take over before midnight." : `Deferred: I'll check again before ${clock(until)}.`;
				return { append: [say(text, thread, { question: open.id, outcome: "deferred", until: new Date(until).toISOString() })], result: { step: "deferred", deadline: new Date(until).toISOString(), thread } };
			}
			if (state.actedSince || state.presence.presence !== "here") {
				// The pilot chose a presence themselves (Tidy or Rest) during the warning: say so by its name, not "You're back".
				const chose = state.presence.presence !== "here" && state.presence.by !== BY_TIMEOUT ? state.presence.presence : null;
				const text = chose ? `You chose ${PRESENCE_LABELS[chose].name}: no warning needed.` : `You're back (${clock(state.last ?? at)}): you stay in ${PRESENCE_LABELS.here.name}.`;
				return { append: [say(text, thread, { question: open.id, outcome: "cancelled" })], result: { step: "cancelled", thread } };
			}
			const deadline = Date.parse(open.takeover!.deadline);
			if (at < deadline) return { append: [], result: { step: "warned", deadline: open.takeover!.deadline, thread } };
			const away: KatyEvent = { kind: "signal", id: mint(), at: iso(), type: "presence", data: { presence: "away", from: state.presence.presence }, user: BY_TIMEOUT };
			return {
				append: [away, say(`You're in ${PRESENCE_LABELS.away.name}; I'm carrying on with the work, low-risk only: reviews and checks, rebases, tests, docs and cleanup, nothing that needs your word, queuing anything only you can settle. Any action in brij brings you back to ${PRESENCE_LABELS.here.name}, and the digest leads with the PRs awaiting you.`, thread, { question: open.id, outcome: "taken" })],
				result: { step: "taken", thread },
			};
		}
		if (state.presence.presence !== "here" || state.deadline === null) return { append: [], result: { step: "idle" } };
		if (at < state.deadline - config.warnMs) return { append: [], result: { step: "idle", deadline: new Date(state.deadline).toISOString() } };
		// Fair warning: never less than the lead, even when the clock comes late (brij was down).
		const deadline = Math.max(state.deadline, at + config.warnMs);
		const minutes = Math.max(1, Math.round((deadline - at) / 60_000));
		const title = `You look away: in ${minutes} min I'll carry on with the work`;
		const head: KatyEvent = { kind: "message", id: mint(), at: iso(), from: "katy", text: `Nothing from you since ${clock(state.last ?? at)}.`, title, session, attention: "fyi" };
		const question: KatyEvent = {
			kind: "question", id: mint(), at: iso(), session, thread: head.id, attention: "decide", takeover: { deadline: new Date(deadline).toISOString() },
			text: `At ${clock(deadline)} I'll switch to **${PRESENCE_LABELS.away.name}** (you look away) and carry on with low-risk work only: reviews and checks, rebases, tests, docs and cleanup, nothing that needs your word. Defer it, or stay in ${PRESENCE_LABELS.here.name} with any of these in brij: send a message, answer a question, click any button, or type.`,
			options: DEFER_OPTIONS.map((label) => ({ id: mint(), label, hint: DEFER_HINTS[label] })),
		};
		return { append: [head, question], result: { step: "warned", deadline: new Date(deadline).toISOString(), thread: head.id } };
	});
}

/** What status shows of the clock: its setting, the deadline and any open warning. */
export function takeoverView(events: readonly KatyEvent[], config: TakeoverConfig | null) {
	if (!config) return { on: false as const };
	const state = takeoverState(events, config);
	const open = state.warning && !state.outcome ? state.warning : undefined;
	return {
		on: true as const,
		afterMs: config.afterMs,
		warnMs: config.warnMs,
		lastAction: state.last ? new Date(state.last).toISOString() : null,
		deadline: state.presence.presence === "here" ? (open?.takeover?.deadline ?? (state.deadline ? new Date(state.deadline).toISOString() : null)) : null,
		warning: open ? { question: open.id, thread: open.thread ?? open.id } : null,
	};
}
