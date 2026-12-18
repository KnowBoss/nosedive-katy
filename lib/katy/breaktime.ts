import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PRESENCE_LABELS, presenceOf, type KatyChannel, type KatyEvent } from "./channel.ts";
import { isPilotAction, parseDuration, setting } from "./takeover.ts";
import { parseTimeZone, pilotTimeZone, wallClock } from "./timezone.ts";

/**
 * Katy's end-of-day reminder (goal katy-break-reminder): when any pilot has been active for more than 8 hours, remind
 * them once every half hour in an end of day thread, and help them wrap up. It runs on the presence clock beside the
 * idle takeover (lib/katy/rpc.ts, in an app's named rpc), from katy's own log, under its lock.
 *
 * - **The working day** starts at the pilot's first action after a gap of at least 4 h with none (`DAY_GAP_MS`), and spans
 *   to their latest one; time while away or stopped doesn't count. Actions are takeover's: messages, answers, thread
 *   actions but seen, requests, typing pings.
 * - **Past Break after** (default 8 h) of that span, while here and active (an action within the last Remind every), katy
 *   opens one thread per working day, "End of day", an FYI: how long, what's in flight, and a question with Wrap up for
 *   me, Snooze 1 h, Not today and I'm done, each with a hint saying what it does. Its times ("since 09:28") are on the
 *   pilot's clock, in their timezone (lib/katy/timezone.ts).
 * - **Every Remind every** (default 30 min) after the last reminder, if the pilot acted since and hasn't said done (Not
 *   today, I'm done, Wrap up) or snoozed past it, one more reminder in the same thread, never a new one.
 * - **Wrap up for me**: katy's clock says so, marks the pilot away with `by: wrap-up` (katy's cue to wind down and
 *   start nothing new: the playbook), and katy's session, which gets the answer on its next wait, packs dives, pushes, saves state,
 *   writes closing turns, then says what's left. It never stops work on its own.
 *
 * Settings, in the pilot's `.nosedive/local/KATY.md`, beside the idle timer (both optional, these defaults for any pilot):
 *
 *     - **Break after**: 8h
 *     - **Remind every**: 30m
 *     - **Timezone**: America/Toronto
 *
 * Timezone (optional, any IANA zone) overrides the one an app sends; with neither, the machine's. `off` (or never, none, 0) on Break after turns it off.
 */
export type BreakConfig = { afterMs: number; everyMs: number; timeZone?: string };

export const DEFAULT_BREAK_MS = 8 * 3_600_000;
export const DEFAULT_REMIND_MS = 30 * 60_000;
export const DAY_GAP_MS = 4 * 3_600_000;
export const SNOOZE_MS = 60 * 60_000;
export const BREAK_OPTIONS = ["Wrap up for me", "Snooze 1 h", "Not today", "I'm done"] as const;
/** What each End of day button does, the option's hint an app shows with it ("Not today" and "I'm done" read alike). */
export const BREAK_HINTS: Record<(typeof BREAK_OPTIONS)[number], string> = {
	"Wrap up for me": "I pack dives, push, save state and write closing turns; no carrying on while you're idle until your next day starts.",
	"Snooze 1 h": "Remind me again in an hour.",
	"Not today": "No more reminders today; with your idle timer on, I still carry on with the work when you step away.",
	"I'm done": "No more reminders, and no carrying on while you're idle until your next day starts; running work isn't stopped.",
};
export { BY_WRAP_UP } from "./takeover.ts";
import { BY_WRAP_UP } from "./takeover.ts";
export const BREAK_TITLE = "End of day";

/** The reminder the pilot's KATY.md sets: defaults with no line; null when Break after is off. */
export function parseBreak(text: string): BreakConfig | null {
	const after = setting(text, /break after/);
	const afterMs = after === undefined ? DEFAULT_BREAK_MS : parseDuration(after);
	if (afterMs === null) return null;
	const every = setting(text, /remind every/);
	const everyMs = every === undefined ? DEFAULT_REMIND_MS : parseDuration(every);
	const timeZone = parseTimeZone(text);
	return { afterMs: afterMs ?? DEFAULT_BREAK_MS, everyMs: everyMs || DEFAULT_REMIND_MS, ...(timeZone ? { timeZone } : {}) };
}

/** The reminder in the pilot's own `.nosedive/local/KATY.md` (no file: the defaults), or null when off. */
export function breakConfig(local: string): BreakConfig | null {
	const file = join(local, "KATY.md");
	try {
		return parseBreak(existsSync(file) ? readFileSync(file, "utf8") : "");
	} catch {
		return parseBreak("");
	}
}

/** `archive` (katy-rpc 1.26.75), on a `wrap-up`: where Wrap up for me archived the brain to compact it, relative to the hero. */
export type BreakMark = { day: string; step: "open" | "remind" | "snoozed" | "done" | "wrap-up" | "stale"; question?: string; until?: string; pick?: string; archive?: string };
/**
 * Wrap up for me compacts the brain (lib/katy/winddown.ts, `compactBrain`): the archive it made, relative to the hero,
 * and what katy's session does with it (with no `archive`, why the brain wasn't archived); null when the brain is short.
 */
export type BreakCompact = () => { archive?: string; text: string } | null;
type Mark = BreakMark;
type Question = Extract<KatyEvent, { kind: "question" }>;

/** The pilot's working day from the log at `now`: its start, latest action, active span (away and stop left out). */
export function workingDay(events: readonly KatyEvent[], now: number) {
	const actions = events.filter(isPilotAction).map((event) => Date.parse(event.at)).filter((at) => Number.isFinite(at) && at <= now).sort((a, b) => a - b);
	if (!actions.length) return null;
	let start = actions[0]!;
	for (let i = 1; i < actions.length; i++) if (actions[i]! - actions[i - 1]! >= DAY_GAP_MS) start = actions[i]!;
	const latest = actions[actions.length - 1]!;
	// Away or stopped: from each switch to it until the next switch back to here.
	let away = 0;
	let since: number | null = null;
	for (const event of events) {
		if (event.kind !== "signal" || event.type !== "presence") continue;
		const at = Date.parse(event.at);
		const p = event.data.presence;
		if ((p === "away" || p === "stop") && since === null) since = at;
		else if (p === "here" && since !== null) {
			away += Math.max(0, Math.min(at, latest) - Math.max(since, start));
			since = null;
		}
	}
	if (since !== null) away += Math.max(0, latest - Math.max(since, start));
	return { start, latest, active: Math.max(0, latest - start - away), day: new Date(start).toISOString() };
}

/** An answer on an End of day question of a day other than `today`, not answered in its thread yet. */
function staleBreakPick(events: readonly KatyEvent[], today: string | null): { day: string; question: string; thread: string } | null {
	const handled = new Set(events.flatMap((e) => (e.kind === "message" && e.from === "katy" && e.breaktime?.question ? [e.breaktime.question] : [])));
	for (const e of events) {
		if (e.kind !== "answer" || handled.has(e.question)) continue;
		const q = events.find((x): x is Question => x.kind === "question" && x.id === e.question);
		if (q?.breaktime && q.breaktime.day !== today) return { day: q.breaktime.day, question: q.id, thread: q.thread ?? q.id };
	}
	return null;
}

/**
 * The pilot wrapped up today (Wrap up for me, or I'm done) and hasn't started a new working day (their next action after a
 * 4 h gap): the idle takeover stays quiet, however long they're gone, and an app's automatic return doesn't undo a
 * wrap-up's away, so katy never carries on with the work overnight.
 */
export function wrappedUp(events: readonly KatyEvent[], now: number): boolean {
	const s = breakState(events, now);
	// No cut-off by time: the day stays wrapped up until the pilot's next action after a 4 h gap starts a new one.
	if (!s.day) return false;
	return s.marks.some((m) => m.step === "wrap-up" || (m.step === "done" && m.pick === "I'm done"));
}

/** What the reminder sees for the current working day: its thread, latest question and answer, and whether it's done. */
export function breakState(events: readonly KatyEvent[], now: number) {
	const day = workingDay(events, now);
	const presence = presenceOf(events);
	if (!day) return { day: null, presence, thread: null, question: undefined, answer: undefined, label: undefined, marks: [] as (Mark & { at: number })[], done: false, pending: undefined };
	const marked = (event: KatyEvent): Mark | undefined => ((event.kind === "message" && event.from === "katy") || event.kind === "question" ? event.breaktime : undefined);
	const mine = events.filter((event) => marked(event)?.day === day.day);
	const marks = mine.flatMap((event) => (event.kind === "message" ? [{ ...marked(event)!, at: Date.parse(event.at) }] : []));
	const questions = mine.filter((event): event is Question => event.kind === "question");
	const question = questions[questions.length - 1];
	// The pilot's pick on any of the day's questions not handled yet (an older one may be answered after a reminder).
	const handled = new Set(marks.flatMap((m) => (m.question ? [m.question] : [])));
	const picks = events.flatMap((event) => {
		if (event.kind !== "answer") return [];
		const q = questions.find((x) => x.id === event.question);
		return q && !handled.has(q.id) ? [{ question: q, answer: event, label: q.options.find((o) => o.id === event.option)?.label }] : [];
	});
	const pending = picks[0];
	const head = mine[0];
	const thread = head ? (head.kind === "message" || head.kind === "question" ? head.thread ?? head.id : null) : null;
	const answer = question ? events.find((event): event is Extract<KatyEvent, { kind: "answer" }> => event.kind === "answer" && event.question === question.id) : undefined;
	const label = answer && question ? question.options.find((option) => option.id === answer.option)?.label : undefined;
	const done = marks.some((m) => m.step === "done" || m.step === "wrap-up");
	return { day, presence, thread, question, answer, label, marks, done, pending };
}

const hm = (ms: number) => {
	const minutes = Math.round(ms / 60_000);
	const h = Math.floor(minutes / 60);
	const m = minutes % 60;
	return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
};

/** Open Decides in the log: katy's questions of kind decide (or none) not answered, expired or settled. */
function openDecides(events: readonly KatyEvent[]): number {
	const answered = new Set(events.flatMap((event) => (event.kind === "answer" ? [event.question] : [])));
	return events.filter((event) => event.kind === "question" && (event.attention ?? "decide") === "decide" && !event.takeover && !event.breaktime && !answered.has(event.id)).length;
}

export type BreakStep = { step: "off" | "idle" | "opened" | "reminded" | "snoozed" | "done" | "wrap-up"; thread?: string; active?: string };

/**
 * One tick of the reminder at `now`. `inFlight` names what's in flight beyond the log (busy agents and their feats, Ready
 * dives, unpushed or unpacked work), one line each, for the thread's first message.
 */
export async function breakTick(channel: KatyChannel, config: BreakConfig | null, session: string, inFlight: () => string[] = () => [], compact: BreakCompact = () => null): Promise<BreakStep> {
	if (!config) return { step: "off" };
	// What's in flight is read only when the thread opens (it runs git in each worktree), once a day.
	const lines = () => {
		try {
			return inFlight();
		} catch {
			return [];
		}
	};
	return channel.transact<BreakStep>(async (events, { mint, iso, now }) => {
		const at = now();
		const s = breakState(events, at);
		// Wall-clock times on the pilot's clock (lib/katy/timezone.ts), not the machine's.
		const zone = pilotTimeZone(events, config.timeZone);
		const clock = (ms: number) => wallClock(ms, zone);
		// A pick on an earlier day's End of day question: it was that day's; say so once, change nothing.
		const old = staleBreakPick(events, s.day?.day ?? null);
		if (old) {
			const message: KatyEvent = { kind: "message", id: mint(), at: iso(), from: "katy", text: "That was an earlier day's End of day: nothing changes now. Today's comes in its own thread, if it's late.", thread: old.thread, session, attention: "fyi", breaktime: { day: old.day, step: "stale", question: old.question } };
			return { append: [message], result: { step: "idle" } };
		}
		if (!s.day) return { append: [], result: { step: "idle" } };
		const mark = (m: Omit<Mark, "day">) => ({ ...m, day: s.day!.day });
		const say = (text: string, thread: string, m: Omit<Mark, "day">): KatyEvent => ({ kind: "message", id: mint(), at: iso(), from: "katy", text, thread, session, attention: "fyi", breaktime: mark(m) });
		const ask = (text: string, thread: string, step: "open" | "remind"): KatyEvent =>
			({ kind: "question", id: mint(), at: iso(), session, thread, attention: "fyi", text, options: BREAK_OPTIONS.map((label) => ({ id: mint(), label, hint: BREAK_HINTS[label] })), breaktime: mark({ step }) });
		const active = hm(s.day.active);
		// The pilot's pick on the latest question, once.
		if (s.pending?.label && s.thread) {
			const q = s.pending.question.id;
			const label = s.pending.label;
			if (label === "Snooze 1 h") {
				const until = Date.parse(s.pending.answer.at) + SNOOZE_MS;
				return { append: [say(`Snoozed: I'll remind you again after ${clock(until)} if you're still at it.`, s.thread, { step: "snoozed", question: q, until: new Date(until).toISOString() })], result: { step: "snoozed", thread: s.thread } };
			}
			if (label === "Wrap up for me") {
				// Compact the brain: archived unchanged first, so the rewrite the message asks of katy's session loses nothing.
				const archived = (() => {
					try {
						return compact();
					} catch {
						return null;
					}
				})();
				const append: KatyEvent[] = [say(`Wrapping up for you: Katy packs the dives in flight, pushes your branch, saves state and writes the closing turns as soon as katy's session picks this up, then says here what's left. You're in ${PRESENCE_LABELS.away.name} from now, to wrap up and start nothing new; it stays ${PRESENCE_LABELS.away.name} for the rest of your working day.${archived ? `\n\n${archived.text}` : ""}`, s.thread, { step: "wrap-up", question: q, ...(archived?.archive ? { archive: archived.archive } : {}) })];
				// Here, or away by the idle timer (or the pilot): away by wrap-up, whose rules say wind down and start nothing new. Never out of stop.
				if (s.presence.presence !== "stop" && !(s.presence.presence === "away" && s.presence.by === BY_WRAP_UP)) append.unshift({ kind: "signal", id: mint(), at: iso(), type: "presence", data: { presence: "away", from: s.presence.presence, by: BY_WRAP_UP }, user: BY_WRAP_UP });
				return { append, result: { step: "wrap-up", thread: s.thread } };
			}
			const text = label === "I'm done" ? `Good work today (${active}). No more reminders today.` : "Not today, then: no more reminders today.";
			return { append: [say(text, s.thread, { step: "done", question: q, pick: label })], result: { step: "done", thread: s.thread } };
		}
		if (s.done || s.presence.presence !== "here") return { append: [], result: { step: "idle", active } };
		// Active: an action within the last Remind every (a pilot who walked away without a word isn't nagged).
		if (at - s.day.latest > config.everyMs) return { append: [], result: { step: "idle", active } };
		if (!s.thread) {
			if (s.day.active < config.afterMs) return { append: [], result: { step: "idle", active } };
			const decides = openDecides(events);
			const flight = [...lines(), ...(decides ? [`${decides} open Decide${decides === 1 ? "" : "s"}`] : [])];
			const head: Extract<KatyEvent, { kind: "message" }> = {
				kind: "message", id: mint(), at: iso(), from: "katy", session, attention: "fyi", title: BREAK_TITLE, breaktime: mark({ step: "open" }),
				text: `You've been at it ${active} today, since ${clock(s.day.start)}.${flight.length ? `\n\nIn flight:\n${flight.map((l) => `- ${l}`).join("\n")}` : "\n\nNothing is in flight."}`,
			};
			const question = ask("Time to call it a day? I can wrap up for you: pack dives, push your branch, save state and write the closing turns.", head.id, "open");
			return { append: [head, question], result: { step: "opened", thread: head.id, active } };
		}
		const lastAt = Math.max(...s.marks.map((m) => m.at), s.question ? Date.parse(s.question.at) : 0);
		const snoozed = [...s.marks].reverse().find((m) => m.step === "snoozed");
		const next = Math.max(lastAt + config.everyMs, snoozed?.until ? Date.parse(snoozed.until) : 0);
		if (at < next || s.day.latest <= lastAt) return { append: [], result: { step: "idle", active, thread: s.thread } };
		const question = ask(`Still at it: ${active} today, since ${clock(s.day.start)}. Wrap up, or snooze?`, s.thread, "remind");
		return { append: [question], result: { step: "reminded", thread: s.thread, active } };
	});
}

/** What status shows: the setting, today's active time and the End of day thread. */
export function breakView(events: readonly KatyEvent[], config: BreakConfig | null, now = Date.now()) {
	if (!config) return { on: false as const };
	const s = breakState(events, now);
	return { on: true as const, afterMs: config.afterMs, everyMs: config.everyMs, dayStart: s.day ? new Date(s.day.start).toISOString() : null, activeMs: s.day?.active ?? 0, thread: s.thread, done: s.done };
}
