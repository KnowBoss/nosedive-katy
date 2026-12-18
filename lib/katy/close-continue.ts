import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { KatyChannel, KatyEvent, KatyInbound } from "./channel.ts";
import type { Runner } from "./pr.ts";
import { addWatch, readWatches, WATCH_MAX_DAYS } from "./pr-watch.ts";
import { type CloseWatch, type Pending, readPending, writePending } from "./push.ts";

/**
 * An iteration's close carries itself on (katy-rpc 1.28.15). Once `katy:push --close-iteration` has described the effort
 * PR and waits for it to merge, it sets a PR watch on that PR (`armCloseWatch`), recorded in push.json as `watch`, so a
 * re-run never sets another. When the watch ends (the poller saw the PR merge, or close unmerged, or it ended some other
 * way), katy's wait hands back a `close-continue` item marked `act: true` with the exact command that carries the close
 * on (bound to the watch: `CONTINUES_ENV`), or, closed unmerged, the question for the pilot; it rides along on later
 * waits until push.json shows the close moved past waiting, so a compaction or a lost answer can't drop it. A wait with
 * nothing else due returns it at once, but at most once every `CONTINUE_AGAIN_MS` (a closed one only the first time),
 * so one katy leaves never turns the wait into a busy loop. The compaction reminder lists it too. Pure code: no model
 * reads or writes anything here.
 */

/** The command that carries a waiting close on, run from the iteration's checkout. */
export const CLOSE_COMMAND = "nosedive katy:push --close-iteration";

/**
 * The env var that binds a run of the close to the watch its item named: the close refuses (`stale`) unless push.json
 * still holds that close, waiting on that watch, so an item acted on late never starts closing the next iteration.
 */
export const CONTINUES_ENV = "KATY_CLOSE_CONTINUES";

/** The exact command a close-continue item hands over: the close, bound to its watch. */
export const closeCommand = (watch: string) => `${CONTINUES_ENV}=${watch} ${CLOSE_COMMAND}`;

/** How long after a wait handed the item over before a wait with nothing else due returns it again. */
export const CONTINUE_AGAIN_MS = 60_000;

export type CloseContinue = Extract<KatyInbound, { kind: "close-continue" }>;

type Signal = Extract<KatyEvent, { kind: "signal" }>;
/** The log's signals, newest first. */
const signalsOf = async (channel: KatyChannel) => [...await channel.events()].reverse().filter((e): e is Signal => e.kind === "signal");

/**
 * Sets the PR watch a close waiting for its PR to merge needs, once: none when push.json's `watch` is still among the
 * watches (`existing`). Its home is the thread the pilot asked for the close in (its newest live `close-iteration`
 * request for the effort), else a new `Close iteration <n>` thread; a note there says the PR is watched. Best effort: a
 * failure answers `error` and the close goes on as before (a later run tries again).
 */
export async function armCloseWatch(channel: KatyChannel, main: string, pending: Pending, o: { url: string | null | undefined; run?: Runner; env?: NodeJS.ProcessEnv; now?: () => number }): Promise<{ watch: CloseWatch; existing: boolean } | { error: string }> {
	if (!pending.iteration) return { error: "no iteration in push.json" };
	if (!o.url) return { error: "the PR has no URL to watch" };
	try {
		const had = pending.watch;
		if (had && had.pr === o.url && readWatches(channel.dir).some((w) => w.id === had.id)) return { watch: had, existing: true };
		const seams = { ...(o.run ? { run: o.run } : {}), ...(o.env ? { env: o.env } : {}), ...(o.now ? { now: o.now } : {}) };
		const live = new Map((await channel.threads()).filter((t) => t.state !== "deleted").map((t) => [t.id, t]));
		// A request names its effort, else its thread's tag does: never another effort's close thread.
		const asked = (await signalsOf(channel)).find((e) => e.type === "request" && e.data.action === "close-iteration" && !!e.thread && live.has(e.thread) && (e.data.effort ?? live.get(e.thread)?.effort) === pending.effort);
		let thread = asked?.thread ?? null;
		const made = await addWatch(channel, { url: o.url, ...(thread ? { katyThread: thread } : {}), days: WATCH_MAX_DAYS, ...seams });
		const id = made.watch.id;
		const note = { watch: id, pr: made.watch.pr, commentThread: "", event: "watching", effort: pending.effort, iteration: String(pending.iteration.n) };
		if (thread) await channel.prWatchNote(thread, note);
		else {
			thread = (await channel.prWatchNote({ title: `Close iteration ${pending.iteration.n}` }, note)).thread!;
			await addWatch(channel, { url: o.url, katyThread: thread, days: WATCH_MAX_DAYS, ...seams });
		}
		const watch: CloseWatch = { id, pr: made.watch.pr, thread, at: new Date(o.now?.() ?? Date.now()).toISOString() };
		// Recorded only on the close it was set for, still waiting: a close another run ended or replaced meanwhile is never
		// written back.
		const now = readPending(main);
		if (!now || now.phase !== "merge" || now.tip !== pending.tip || now.iteration?.n !== pending.iteration.n) return { error: "the close moved on while its watch was set: nothing recorded" };
		writePending(main, { ...now, watch });
		return { watch, existing: false };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

/**
 * The close waiting in push.json whose PR watch has ended, as katy's wait hands it back: `state` merged (run `command`),
 * closed (unmerged: ask the pilot; nothing to run), or unknown (the watch ended another way, such as expired or dropped:
 * run `command`, which checks the PR itself, cuts once it merged, else waits and watches it again). Null while the close
 * isn't waiting on a watch, or its watch is still on.
 */
export async function closeContinue(main: string, channel: KatyChannel): Promise<CloseContinue | null> {
	const p = readPending(main);
	const watch = p?.watch;
	if (!p || p.phase !== "merge" || !p.iteration || !watch) return null;
	try {
		if (readWatches(channel.dir).some((w) => w.id === watch.id)) return null;
	} catch {
		// A store katy can't read says nothing about the watch: no item on a guess.
		return null;
	}
	const ended = (await signalsOf(channel)).find((e) => e.type === "pr-watch" && e.data.watch === watch.id && e.data.event === "ended");
	const reason = ended?.data.reason;
	const state = reason === "merged" || reason === "closed" ? reason : "unknown";
	const what = `${p.effort}'s close of iteration ${p.iteration.n} (${p.iteration.branch})`;
	const command = closeCommand(watch.id);
	const note = state === "closed"
		? `The PR for ${what} was closed unmerged. Don't carry the close on: ask the pilot once, in this thread (katy:ask), what to do, and do only what they pick: reopen it (then run ${command} from ${p.iteration.branch}: it waits and watches it again), or drop the close (run ${command} once: it ends the close, answering closed, and this item stops), or start it over (drop it, then run ${CLOSE_COMMAND} again). It rides along on your waits, but never wakes one again, until push.json moves on.`
		: `${state === "merged" ? `The PR for ${what} merged` : `The PR watch for ${what} ended (${reason ?? "dropped"}) before a merge was seen`}: run ${command} now, from ${p.iteration.branch}, as a plain foreground command, and do what it says${state === "merged" ? "" : " (it checks the PR itself)"}. This comes back on your waits until the close moves past waiting.`;
	return {
		kind: "close-continue", id: ended?.id ?? watch.id, at: ended?.at ?? watch.at, thread: watch.thread, effort: p.effort, iteration: p.iteration.n, branch: p.iteration.branch,
		pr: watch.pr, state, act: true, command: state === "closed" ? null : command, note,
	};
}

/** When katy's waits last handed each close's item over (`close-continue.json` in katy's dir, watch id to time). */
const handedFile = (katyDir: string) => join(katyDir, "close-continue.json");

function readHanded(katyDir: string): Record<string, string> {
	try {
		const value = JSON.parse(readFileSync(handedFile(katyDir), "utf8")) as unknown;
		return value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter(([, at]) => typeof at === "string")) as Record<string, string> : {};
	} catch {
		return {};
	}
}

/**
 * How long until a wait with nothing else due should end and hand the item over: at once (0) for one no wait handed
 * over yet; for one merged or unknown (a command to run), `CONTINUE_AGAIN_MS` after the last hand-over. Infinity with no
 * item, or a closed one already handed over: it waits on the pilot, so it never wakes a wait again, and only rides along.
 */
export async function closeDueIn(main: string, channel: KatyChannel, now = Date.now()): Promise<number> {
	const item = await closeContinue(main, channel).catch(() => null);
	if (!item) return Infinity;
	const at = Date.parse(readHanded(channel.dir)[item.id] ?? "");
	if (Number.isNaN(at)) return 0;
	return item.state === "closed" ? Infinity : Math.max(0, at + CONTINUE_AGAIN_MS - now);
}

/**
 * What a wait answers with: `inbound` and, after it, the close's item when there is one and the wait brought something
 * else or `due` (closeDueIn is 0 once the wait ended) says so: an empty wait that wasn't due stays empty, so an idle
 * `katy:inbox` keeps waiting. `record` notes it handed over (a `--no-ack` look leaves it be). Never fails the wait: an
 * error reading the close adds nothing.
 */
export async function withClose(main: string, channel: KatyChannel, inbound: KatyInbound[], o: { now?: number; record?: boolean; due?: boolean } = {}): Promise<{ inbound: KatyInbound[]; close: CloseContinue | null }> {
	if (!inbound.length && !o.due) return { inbound, close: null };
	const found = await closeContinue(main, channel).catch(() => null);
	if (!found) return { inbound, close: null };
	// Handed over before: `redelivered`, as an approval card katy hasn't reviewed comes back (katy-rpc 1.28.12).
	const item: CloseContinue = readHanded(channel.dir)[found.id] ? { ...found, redelivered: true } : found;
	if (o.record) {
		try {
			mkdirSync(channel.dir, { recursive: true });
			const tmp = `${handedFile(channel.dir)}.${process.pid}.tmp`;
			writeFileSync(tmp, `${JSON.stringify({ [item.id]: new Date(o.now ?? Date.now()).toISOString() })}\n`, { mode: 0o600 });
			renameSync(tmp, handedFile(channel.dir));
		} catch { /* the next wait returns it again sooner: never worse */ }
	}
	return { inbound: [...inbound, item], close: item };
}

/** The hint's first words when a wait hands the close back. */
export const closeHint = (item: CloseContinue | null) => (!item ? "" : item.state === "closed" ? "First the close-continue item: its PR closed unmerged, so ask the pilot what to do, in its thread. " : `First the close-continue item: run ${item.command} now. `);

/** What the compaction reminder says of a close to carry on: nothing with none. */
export function closeReminder(item: CloseContinue | null): string[] {
	if (!item) return [];
	return [item.state === "closed" ? "A close-continue item is pending (its PR closed unmerged; ask the pilot once, if you haven't):" : "A close-continue item is pending (katy:wait hands it back until it's handled):", `- ${item.note}`];
}
