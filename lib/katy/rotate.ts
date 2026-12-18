import { readFile, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { pendingRetries } from "./approval-retry.ts";
import { fold, itemThread, KatyError, presenceOf, readOf, threadOwners, UNSORTED_THREAD, type KatyChannel, type KatyEvent, type KatyItem, type KatyThread } from "./channel.ts";
import { archiveDirOf, archivedThread, listSegments, readLogIndex, readSegment, writeLogIndex, writeSegment } from "./log-archive.ts";
import { BY_WRAP_UP } from "./takeover.ts";

/**
 * Katy's log rotates (katy-rpc 1.26.79): whole closed threads with no event for more than ROTATE_DAYS move out of the
 * live log (`log.jsonl`) into a dated archive segment beside it (lib/katy/log-archive.ts), so the live log stays the size
 * of the last few days' work and every read and fold stays fast. Nothing is dropped.
 *
 * - **What moves:** a thread that is closed and quiet: not open (a parked thread is open), not deleted (its tombstone
 *   stays), not Chat (unsorted), with no unanswered question (a Decide), no item katy hasn't heard or handled, and no
 *   pending request, close check, snooze or ✓. Its events move, and each `read` or `ack` all of whose items moved with
 *   them. Events in no thread (connects, presence, approval cards and outcomes, handoffs, sign-offs, imports) stay.
 * - **The rewrite:** planned outside the lock on a snapshot of the log; the archive is written and read back, and the live
 *   log rewritten, under the log's lock (`channel.rewrite`). When the log changed after the snapshot, the plan is made
 *   again under the lock from the log as it stands, so an append made meanwhile is never lost and a thread it touches
 *   never moves. The kept lines are written back as they were.
 * - **When:** at Rest and at Wrap up for me (`rotateAtRest`, from the wind-down step that runs at those moments), at most
 *   once every ROTATE_EVERY_MS; and on demand, `katy:log --rotate` (a guarded write: katy's session or a running app).
 *   Rest's Safe to switch, or Wrap up for me's End of day thread, says how many threads moved and how to find one
 *   (lib/katy/winddown.ts, `rotatedText`).
 * - **History:** lists read the live log, so an archived thread drops off them as a deleted one does; `katy:log --thread`
 *   reads one by id from the archive (`threadHistory`), and any write that names one brings it back live first
 *   (channel.ts, `revive`). A state save puts the archive on the ref with the live log (`archivedLog`, read with the
 *   live log under its lock, so a revive between the two reads can't drop a thread from it), so a thread
 *   rotated before its first save still restores on a fresh machine; a restore here leaves archived threads out of the
 *   live log (`unarchived`).
 */
export const ROTATE_DAYS = 3;
export const ROTATE_EVERY_MS = 12 * 3_600_000;
const DAY_MS = 24 * 3_600_000;

/** What a rotation moves: each thread with its last event's time, the moved lines and the kept ones, and their counts. */
export type RotationPlan = { threads: Map<string, string>; moved: string; kept: string; events: { moved: number; kept: number } };

/**
 * Which threads `text` (the live log) would move at `now`, and the log split into moved and kept lines, each line as it
 * was. A last line cut short (a crash mid-append) is kept as it is, last; any other line that isn't JSON refuses the
 * rotation (`broken`): `katy:state restore` keeps such a log aside.
 */
export function planRotation(text: string, o: { now: number; days?: number }): RotationPlan {
	const lines = text.split("\n");
	const tail = lines.pop() ?? "";
	const entries = lines.flatMap((raw) => {
		if (!raw.trim()) return [];
		try {
			const event = JSON.parse(raw) as KatyEvent;
			if (!event || typeof event !== "object" || typeof event.kind !== "string") throw new Error("not an event");
			return [{ raw, event }];
		} catch {
			throw new KatyError("Katy's log has a line that isn't JSON, so it isn't rotated: run katy:state restore, which keeps it aside.", 409, "broken");
		}
	});
	const events = entries.map(({ event }) => event);
	const folded = fold(events);
	const { owner, byId } = threadOwners(events);
	const last = new Map<string, string>();
	for (const event of events) {
		const thread = owner(event);
		const at = (event as { at?: unknown }).at;
		if (thread && typeof at === "string" && at > (last.get(thread) ?? "")) last.set(thread, at);
	}
	// What still waits on someone: an unanswered Decide, an item katy hasn't heard, one a wait handed over that katy hasn't handled.
	const held = new Set<string>();
	const threadOfItem = (item: KatyItem) => ("id" in item ? byId.get(item.id) : undefined) ?? itemThread(item);
	for (const item of folded.items) {
		if (item.kind === "question" && !item.answer && !item.expired) held.add(threadOfItem(item) ?? "");
		const delivery = "id" in item ? folded.delivery.get(item.id) : undefined;
		if (delivery && delivery.status !== "heard") held.add(threadOfItem(item) ?? "");
	}
	for (const { thread } of folded.waited.values()) held.add(thread);
	// The pilot's pick on an approval that ran out of time (lib/katy/approval-retry.ts), until katy replies to it.
	for (const { thread } of pendingRetries(events, "")) held.add(thread);
	const cutoff = o.now - (o.days ?? ROTATE_DAYS) * DAY_MS;
	const threads = new Map<string, string>();
	for (const thread of folded.threads.values()) {
		if (!quiet(thread) || held.has(thread.id)) continue;
		const at = last.get(thread.id);
		if (!at || !(Date.parse(at) <= cutoff)) continue;
		threads.set(thread.id, at);
	}
	let moved = "";
	let kept = "";
	let count = 0;
	for (const { raw, event } of entries) {
		const thread = owner(event);
		if ((thread !== undefined && threads.has(thread)) || readOf(event, byId, threads)) {
			moved += `${raw}\n`;
			count++;
		} else kept += `${raw}\n`;
	}
	return { threads, moved, kept: kept + tail, events: { moved: count, kept: entries.length - count } };
}

/** Closed, and nothing about the thread itself waits: no close check, request, ✓ or snooze. */
function quiet(thread: KatyThread): boolean {
	return thread.state === "resolved" && thread.id !== UNSORTED_THREAD && !thread.checking && !thread.asked && !thread.carried && !thread.snoozed;
}

export type RotateResult = {
	/** The threads moved, and their events. */
	threads: number;
	events: number;
	/** The segment written, relative to katy's folder's parent (`katy/archive/log-<day>.jsonl`); null when nothing moved. */
	archive: string | null;
	/** The live log's size before and after, in bytes and events. */
	before: { bytes: number; events: number };
	after: { bytes: number; events: number };
	days: number;
};

const day = (now: number) => new Date(now).toISOString().slice(0, 10);
const eventCount = (text: string) => text.split("\n").filter((line) => line.trim()).length;

/**
 * Rotates katy's live log at `now` (the channel's clock by default): see the top of this file. Writes nothing when no
 * thread is due. Records the time it ran in the archive's index either way, for `rotateAtRest`.
 */
export async function rotateLog(channel: KatyChannel, o: { now?: number; days?: number } = {}): Promise<RotateResult> {
	const now = o.now ?? channel.clock();
	const days = o.days ?? ROTATE_DAYS;
	if (!(Number.isFinite(days) && days >= 0)) throw new KatyError(`--days is a number of days, 0 or more, not ${JSON.stringify(o.days)}.`, 400, "invalid");
	const file = join(channel.dir, "log.jsonl");
	const snapshot = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
		if (error?.code === "ENOENT") return "";
		throw error;
	});
	const first = planRotation(snapshot, { now, days });
	const size = (text: string) => ({ bytes: Buffer.byteLength(text, "utf8"), events: eventCount(text) });
	let result: RotateResult = { threads: 0, events: 0, archive: null, before: size(snapshot), after: size(snapshot), days };
	// Under the lock always, the index's one writer with `revive`; the same text back writes no log.
	await channel.rewrite((was) => {
		// Changed since the snapshot (an append, a rewrite): planned again, under the lock, from the log as it stands.
		const plan = was === snapshot ? first : planRotation(was, { now, days });
		const index = readLogIndex(channel.dir);
		index.rotatedAt = new Date(now).toISOString();
		// How many threads this rotation moved, for the wind-down's Safe to switch (lib/katy/winddown.ts).
		index.rotated = plan.threads.size;
		result = { threads: 0, events: 0, archive: null, before: size(was), after: size(was), days };
		if (!plan.threads.size) {
			writeLogIndex(channel.dir, index);
			return { text: was, aside: false, before: 0, after: 0 };
		}
		// The archive first, fsynced and read back; then the index, fsynced; the live log last, by rewrite's rename.
		const segment = writeSegment(channel.dir, plan.moved, day(now));
		for (const [thread, last] of plan.threads) index.threads[thread] = { segment, last };
		writeLogIndex(channel.dir, index);
		result = { threads: plan.threads.size, events: plan.events.moved, archive: archivePath(channel, segment), before: size(was), after: size(plan.kept), days };
		return { text: plan.kept, aside: false, before: 0, after: 0 };
	});
	return result;
}

/** A segment's path as katy names it, relative to the hero (`.nosedive/local/katy/archive/<segment>`), as the brain's archives are. */
const archivePath = (channel: KatyChannel, segment: string) => relative(join(channel.dir, "..", "..", ".."), join(archiveDirOf(channel.dir), segment)).replace(/\\/g, "/");

/**
 * The wind-down's rotation (lib/katy/winddown.ts, `windDownStep`): at Rest (presence stop) or at Wrap up for me (Tidy set
 * by the End of day), when the log hasn't rotated in the last ROTATE_EVERY_MS. `events`: the live log, read already.
 * Null when it isn't time.
 */
export async function rotateAtRest(channel: KatyChannel, events: readonly KatyEvent[], now = channel.clock()): Promise<RotateResult | null> {
	const presence = presenceOf(events);
	if (presence.presence !== "stop" && !(presence.presence === "away" && presence.by === BY_WRAP_UP)) return null;
	const at = readLogIndex(channel.dir).rotatedAt;
	if (at && now - Date.parse(at) < ROTATE_EVERY_MS) return null;
	return rotateLog(channel, { now });
}

/** A thread's events in an archive segment, and the reads and acks that name its items. */
function archivedEvents(channel: KatyChannel, thread: string): { events: KatyEvent[]; segment: string } | null {
	const entry = archivedThread(channel.dir, thread);
	if (!entry) return null;
	const all = readSegment(channel.dir, entry.segment);
	const { owner, byId } = threadOwners(all);
	const only = new Set([thread]);
	const events = all.filter((event) => owner(event) === thread || readOf(event, byId, only, false));
	return events.length ? { events, segment: entry.segment } : null;
}

/**
 * One thread's history by id (`katy:log --thread`): from the live log, or else from the archive (`archived`, the
 * segment), read only: it brings nothing back. `missing` when it is in neither.
 */
export async function threadHistory(channel: KatyChannel, thread: string): Promise<{ thread: KatyThread; items: KatyItem[]; archived: string | null }> {
	const live = await channel.events();
	const { owner } = threadOwners(live);
	let source: readonly KatyEvent[] = live;
	let archived: string | null = null;
	if (!live.some((event) => owner(event) === thread)) {
		const found = archivedEvents(channel, thread);
		if (!found) throw new KatyError("There is no such thread, live or archived.", 404, "missing");
		source = found.events;
		archived = archivePath(channel, found.segment);
	}
	const folded = fold(source);
	const found = folded.threads.get(thread);
	if (!found) throw new KatyError("There is no such thread, live or archived.", 404, "missing");
	return { thread: found, items: folded.items.filter((item) => itemThread(item) === thread), archived };
}

/** The live log's size and the archive's segments (`katy:log`). */
export async function logStats(channel: KatyChannel) {
	const file = join(channel.dir, "log.jsonl");
	const bytes = await stat(file).then((s) => s.size, () => 0);
	const events = (await channel.events()).length;
	const index = readLogIndex(channel.dir);
	const segments = listSegments(channel.dir).map(({ segment, bytes }) => ({ archive: archivePath(channel, segment), bytes }));
	return { log: { bytes, events }, archive: { segments, threads: Object.keys(index.threads).length, rotatedAt: index.rotatedAt ?? null } };
}

/**
 * The state ref's events without the threads archived here (lib/katy/state.ts, `restoreState`): a restore doesn't bring
 * them back into the live log. A thread with an event on the ref newer than the archive's last one was taken up again
 * elsewhere: it is kept, whole, and comes back live. A read or ack all of whose items are left out is left out too.
 */
export function unarchived(katyDir: string, events: readonly KatyEvent[]): KatyEvent[] {
	const { threads } = readLogIndex(katyDir);
	if (!Object.keys(threads).length) return [...events];
	const { owner, byId } = threadOwners(events);
	const newer = new Set<string>();
	for (const event of events) {
		const thread = owner(event);
		const at = (event as { at?: unknown }).at;
		if (thread && Object.hasOwn(threads, thread) && typeof at === "string" && at > threads[thread]!.last) newer.add(thread);
	}
	const away = { has: (thread: string) => Object.hasOwn(threads, thread) && !newer.has(thread) };
	return events.filter((event) => {
		const thread = owner(event);
		if (thread !== undefined && away.has(thread)) return false;
		return !readOf(event, byId, away);
	});
}
