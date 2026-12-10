import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { presenceOf, type KatyChannel, type KatyEvent } from "./channel.ts";

/**
 * Katy's idle takeover (Dan Stace, 2026-12-10: "each pilot can set a timer in the katy.md for how long you should wait
 * before taking over. and you start a new thread when you are soon to take over, and they can defer it for chunks of
 * time"). The pilot's own `.nosedive/local/KATY.md` turns it on with one list item, and may set the warning's lead:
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
 * - at the deadline minus the lead, opens one thread "You look away: in <n> min I'll start shipping" with a Decide:
 *   +15 min, +1 h, Not today;
 * - a pick defers the deadline by that chunk (Not today: to the next local midnight); any other action cancels it;
 * - at the deadline, with neither, marks the pilot away from the keyboard (`by: timeout`) and says so in that thread:
 *   "You're away; I'm shipping". Away is the pilot's, never katy's: it is katy's cue to find work and ship PRs for the
 *   pilot to approve on their return (Dan Stace, 2026-12-10).
 * Away or stop: no clock. Every step is an event in katy's log, under its lock, so two clocks never act twice.
 */
export type TakeoverConfig = { afterMs: number; warnMs: number };

export const DEFER_OPTIONS = ["+15 min", "+1 h", "Not today"] as const;
const DEFER_MS: Record<string, number> = { "+15 min": 15 * 60_000, "+1 h": 60 * 60_000 };
export const DEFAULT_WARN_MS = 5 * 60_000;
/** Who an automatic presence switch names: the clock's takeover, or the pilot's action in an app while away. */
export const BY_TIMEOUT = "timeout";
/** Who stops the pilot's timed away at its end (lib/katy/away.ts). */
export const BY_AWAY_ENDED = "away-ended";
export const BY_AUTO = "auto";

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
function setting(text: string, name: RegExp): string | undefined {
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

/**
 * How long a timed away lasts and its wind-down lead (Dan Stace, 2026-12-10: "i think the pilot should pick an amount of
 * time they are away for and you run for that long, then stop -- making sure everything is packed safely"), from the
 * pilot's KATY.md: `- **Away for**: 2h` (the idle timeout's away; open-ended when absent or off) and
 * `- **Wind down before**: 15m` (the default).
 */
export type AwayConfig = { awayForMs: number | null; windDownMs: number };
export const DEFAULT_WIND_DOWN_MS = 15 * 60_000;
export function parseAway(text: string): AwayConfig {
	const forText = setting(text, /away for/);
	const awayForMs = forText === undefined ? null : parseDuration(forText) ?? null;
	const wind = setting(text, /wind[\s-]?down before/);
	const windDownMs = wind === undefined ? DEFAULT_WIND_DOWN_MS : parseDuration(wind) ?? 0;
	return { awayForMs, windDownMs };
}

export function awayConfig(local: string): AwayConfig {
	const file = join(local, "KATY.md");
	try {
		return existsSync(file) ? parseAway(readFileSync(file, "utf8")) : { awayForMs: null, windDownMs: DEFAULT_WIND_DOWN_MS };
	} catch {
		return { awayForMs: null, windDownMs: DEFAULT_WIND_DOWN_MS };
	}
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
	if (event.kind === "signal") return Boolean(event.user) && event.user !== BY_AUTO && event.user !== BY_TIMEOUT && event.user !== BY_AWAY_ENDED;
	return false;
}

type Question = Extract<KatyEvent, { kind: "question" }>;

/** The next local midnight after `at`. */
function midnightAfter(at: number): number {
	const date = new Date(at);
	date.setHours(24, 0, 0, 0);
	return date.getTime();
}

function clock(at: number): string {
	const date = new Date(at);
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** What the clock sees: the last action, the deadline, and the latest warning and where it stands. */
export function takeoverState(events: readonly KatyEvent[], config: TakeoverConfig) {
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
		if (label && at >= last) deadline = label === "Not today" ? midnightAfter(at) : at + (DEFER_MS[label] ?? config.afterMs);
	}
	// Acted since the warning: any pilot action logged after it but the pick that answers it.
	const after = warning ? events.slice(events.indexOf(warning) + 1) : [];
	const actedSince = after.some((event) => isPilotAction(event) && !(event.kind === "answer" && event.question === warning!.id));
	return { presence, last: last || null, deadline, warning, outcome, answer, label, actedSince };
}

/**
 * One tick of katy's idle clock, at `now`: opens the warning, defers, cancels or takes over, writing what it did to the
 * log under its lock. `session` is who katy's events name (the claim's, else `katy-clock`). Answers what it did.
 */
export type TakeoverStep = { step: "off" | "idle" | "warned" | "deferred" | "cancelled" | "taken"; deadline?: string; thread?: string };
export async function takeoverTick(channel: KatyChannel, config: TakeoverConfig | null, session: string, awayForMs: number | null = null): Promise<TakeoverStep> {
	if (!config) return { step: "off" };
	return channel.transact<TakeoverStep>(async (events, { mint, iso, now }) => {
		const state = takeoverState(events, config);
		const at = now();
		const say = (text: string, thread: string, takeover: { question: string; outcome: "cancelled" | "deferred" | "taken"; until?: string }): KatyEvent =>
			({ kind: "message", id: mint(), at: iso(), from: "katy", text, thread, session, attention: "fyi", takeover });
		const open = state.warning && !state.outcome ? state.warning : undefined;
		if (open) {
			const thread = open.thread ?? open.id;
			if (state.answer && state.label) {
				const until = state.deadline ?? at;
				const text = state.label === "Not today" ? "Not today, then: I won't take over before midnight." : `Deferred: I'll check again before ${clock(until)}.`;
				return { append: [say(text, thread, { question: open.id, outcome: "deferred", until: new Date(until).toISOString() })], result: { step: "deferred", deadline: new Date(until).toISOString(), thread } };
			}
			if (state.actedSince || state.presence.presence !== "here") {
				// The pilot chose a presence themselves (away or stop) during the warning: say so, not "You're back".
				const chose = state.presence.presence !== "here" && state.presence.by !== BY_TIMEOUT ? state.presence.presence : null;
				const text = chose ? `You chose ${chose}: no warning needed.` : `You're back (${clock(state.last ?? at)}): you stay here.`;
				return { append: [say(text, thread, { question: open.id, outcome: "cancelled" })], result: { step: "cancelled", thread } };
			}
			const deadline = Date.parse(open.takeover!.deadline);
			if (at < deadline) return { append: [], result: { step: "warned", deadline: open.takeover!.deadline, thread } };
			// The pilot's default chunk (`- **Away for**:`) times it; open-ended without one.
			const until = awayForMs ? new Date(at + awayForMs).toISOString() : undefined;
			const away: KatyEvent = { kind: "signal", id: mint(), at: iso(), type: "presence", data: { presence: "away", from: state.presence.presence, ...(until ? { until } : {}) }, user: BY_TIMEOUT };
			return {
				append: [away, say("You're away; I'm shipping. I'll find work your rules allow, build it, and line up draft PRs for you to approve, queuing anything only you can settle. Any action in brij brings you back, and the digest leads with the PRs awaiting you.", thread, { question: open.id, outcome: "taken" })],
				result: { step: "taken", thread },
			};
		}
		if (state.presence.presence !== "here" || state.deadline === null) return { append: [], result: { step: "idle" } };
		if (at < state.deadline - config.warnMs) return { append: [], result: { step: "idle", deadline: new Date(state.deadline).toISOString() } };
		// Fair warning: never less than the lead, even when the clock comes late (brij was down).
		const deadline = Math.max(state.deadline, at + config.warnMs);
		const minutes = Math.max(1, Math.round((deadline - at) / 60_000));
		const title = `You look away: in ${minutes} min I'll start shipping`;
		const head: KatyEvent = { kind: "message", id: mint(), at: iso(), from: "katy", text: `Nothing from you since ${clock(state.last ?? at)}.`, title, session, attention: "fyi" };
		const question: KatyEvent = {
			kind: "question", id: mint(), at: iso(), session, thread: head.id, attention: "decide", takeover: { deadline: new Date(deadline).toISOString() },
			text: `At ${clock(deadline)} I'll mark you **Away** (from the keyboard) and start shipping: find work your rules allow, build it with subagents, and line up draft PRs for you to approve. Defer it, or stay here with any of these in brij: send a message, answer a question, click any button, or type.`,
			options: DEFER_OPTIONS.map((label) => ({ id: mint(), label })),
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
