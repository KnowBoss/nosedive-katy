import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, relative } from "node:path";
import { SCRIPTED, openDecidesOf, PRESENCE_LABELS, presenceOf, stopSignalOf, windDownMarks, windDownOf, type KatyChannel, type KatyEvent, type PilotPresenceValue, type WindDown, type WindDownMark } from "./channel.ts";
import { TREE_BEGIN, TREE_END } from "./effort-tree.ts";
import { git, type Hero } from "./hero.ts";
import { isHeroMode } from "./hero-mode.ts";
import { brainFile, currentBrainEffort, HERO_BRAIN_KEY, missing } from "./live-state.ts";
import { assignments, started, type Assignment } from "./roster.ts";
import { readLogIndex } from "./log-archive.ts";
import { ROTATE_DAYS, rotateAtRest } from "./rotate.ts";
import { BY_WRAP_UP } from "./takeover.ts";

/**
 * Stop winds down (katy-rpc 1.26.37): Stop stays the kill switch (lib/katy/commands.ts, `publishes`), and katy also
 * tells the pilot when it is safe to leave, writes down what's in flight, and says how to carry on in a fresh chat.
 *
 * - **Stop** opens one "Winding down" thread (an FYI) that lists the subagents still running, and writes a braindump
 *   into the brain: a section of BRAIN.md between WIND_DOWN_START and WIND_DOWN_END (what's in flight, what waits on
 *   the pilot, each PR and dive with its state), which katy's session adds to from its chat.
 * - **Each subagent** that stops while it winds down (katy's SubagentStop hook) has its safe-point report, its last
 *   words, recorded in the thread.
 * - **Safe to switch** is posted once no subagent runs (none of katy's hooks holds a name), with how to start a new chat
 *   in the harness, or to compact this one when it is still recent. The braindump is refreshed then.
 * - **Leaving Stop** (Here or Away) closes the thread with a last word; katy resumes.
 *
 * Every step is idempotent and runs under the log's lock: from the presence command (Stop pressed, or left), from the
 * agent-stop hook, and on an app's rpc clock (a hold that expired, a hook that never came). All of it is in katy's log,
 * so it travels with the state ref, and `windDownOf` reads it back (`presence.windDown`).
 */

export const WIND_DOWN_TITLE = "Winding down";
/**
 * The presences by the names the pilot sees on an app's switch (Ship, Tidy, Rest: channel.ts, PRESENCE_LABELS): the
 * wind-down's words name a presence only through these, so renaming the switch's labels is one change there.
 */
export const PRESENCE_NAMES: Record<PilotPresenceValue, string> = { here: PRESENCE_LABELS.here.name, away: PRESENCE_LABELS.away.name, stop: PRESENCE_LABELS.stop.name };
const L = PRESENCE_NAMES;
export const WIND_DOWN_START = "<!-- katy:wind-down -->";
export const WIND_DOWN_END = "<!-- /katy:wind-down -->";
/** A chat connected within this long is still recent: compacting it is enough. */
export const RECENT_CHAT_MS = 2 * 3_600_000;
/** How much of a subagent's report the thread keeps. */
export const REPORT_CHARS = 1500;

/**
 * Compacting the brain at wind-down (Rest's Safe to switch, End of day's Wrap up for me): a live BRAIN.md past this many
 * lines of the session's own text (`compactableLines`) is archived unchanged as a backstop (`archiveBrain`), and katy's
 * session adds what only its chat knows, archives it again with `katy:brain --archive`, and rewrites it short at once
 * (`compactSteps`).
 */
export const BRAIN_COMPACT_LINES = 200;
/** The sections the short brain keeps, in order. */
export const COMPACT_SECTIONS = ["Setup", "Open PRs", "Waiting Decides", "Merged today", "Lessons"] as const;
/** How many same-day archives of one brain katy will number (-2, -3, …) before it gives up. */
const ARCHIVES_A_DAY = 1000;

/**
 * A brain archived unchanged: where (relative to the hero, as the thread names it), its file, how long it was (`lines`,
 * the whole file), and the machine that holds it (`host`): archives are never saved on the state ref.
 */
export type BrainArchive = { archive: string; file: string; lines: number; host: string };
/** A wind-down's compaction: the archive made, or why none could be (`error`: BRAIN.md is left as it is). */
export type Compaction = Pick<BrainArchive, "archive" | "lines" | "host"> | { error: string };

/** The lines in `text`, a last newline ending the last line rather than starting another. */
export const lineCount = (text: string) => (text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0);

/** Katy's tree block, from its begin marker's line to its end marker's. */
const TREE_BLOCK = /^<!-- katy:tree-begin\b[^\n]*-->[ \t]*\n[^]*?^<!-- katy:tree-end -->[ \t]*(?:\n|$)/gm;

/**
 * The lines of `text` the threshold counts: all but katy's tree block and katy's own braindump section, which katy
 * rewrites itself, so a brain compacted once doesn't count past the threshold again at the next Rest for them alone.
 */
export function compactableLines(text: string): number {
	let rest = text.replace(TREE_BLOCK, "");
	for (let at = sectionIn(rest); at; at = sectionIn(rest)) rest = `${rest.slice(0, at.start)}${rest.slice(at.end)}`;
	return lineCount(rest);
}

/** Where katy keeps brain archives: `<katyDir>/archive/`, beside (never in) the parked brains' `efforts/` folders. */
export const archiveDir = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "archive");

/** An archive's file name: the brain's key, the day, and from the second one that day on, a counter. */
export const archiveName = (key: string, day: string, n = 1) => `${key}-BRAIN-${day}${n > 1 ? `-${n}` : ""}.md`;

/** The live brain's key as a file name: the effort's (its id), else `hero`. */
function archiveKey(hero: Hero): string {
	const key = currentBrainEffort(hero);
	if (!key || isHeroMode(key)) return HERO_BRAIN_KEY;
	return key.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 120) || HERO_BRAIN_KEY;
}

/**
 * Archives the live BRAIN.md unchanged when its own text is past `threshold` lines (`compactableLines`; `force`, as
 * `katy:brain --archive` does, whatever its length): to `<katyDir>/archive/<key>-BRAIN-<day>.md`, `-2`, `-3` after it
 * when that day's is taken. It never overwrites (each name is created exclusively), and reads the archive back: it
 * returns only once the archive holds the brain byte for byte, and throws otherwise. It writes nothing to BRAIN.md: the
 * rewrite is katy's session's (`compactSteps`). Null when there is no brain, or it is short enough.
 */
export function archiveBrain(hero: Hero, o: { now?: number; threshold?: number; force?: boolean } = {}): BrainArchive | null {
	const file = brainFile(hero);
	let bytes: Buffer;
	try {
		bytes = readFileSync(file);
	} catch (error) {
		if (missing(error)) return null;
		throw error;
	}
	const text = bytes.toString("utf8");
	const lines = lineCount(text);
	if (!o.force && compactableLines(text) <= (o.threshold ?? BRAIN_COMPACT_LINES)) return null;
	const dir = archiveDir(hero);
	mkdirSync(dir, { recursive: true });
	const key = archiveKey(hero);
	const day = new Date(o.now ?? Date.now()).toISOString().slice(0, 10);
	for (let n = 1; n <= ARCHIVES_A_DAY; n++) {
		const path = join(dir, archiveName(key, day, n));
		try {
			writeFileSync(path, bytes, { flag: "wx" });
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === "EEXIST") continue;
			throw error;
		}
		if (!readFileSync(path).equals(bytes)) throw new Error(`the archive ${relative(hero.dir, path).replace(/\\/g, "/")} doesn't match BRAIN.md byte for byte`);
		return { archive: relative(hero.dir, path).replace(/\\/g, "/"), file: path, lines, host: hostname() };
	}
	throw new Error(`${ARCHIVES_A_DAY} archives of the brain today already`);
}

/**
 * What katy's session does with a wind-down's compaction (Safe to switch, the Wrapping up message). With an archive:
 * add what only its chat knows, archive the brain as it then stands (`katy:brain --archive`), and at once, adding nothing
 * in between, rewrite BRAIN.md short, katy's tree block untouched, with a line pointing to that archive and the machine
 * it is local to. The wind-down's own archive is the backstop. With an error: nothing archived, so nothing compacted.
 * The code archives; the session rewrites.
 */
export function compactSteps(c: Compaction, brain: string): string {
	if ("error" in c) return `Brain not archived: ${c.error}; not compacted. Leave ${brain} as it is.`;
	return [
		`Compact the brain: past ${BRAIN_COMPACT_LINES} lines of its own (${c.lines} in all), so katy archived it unchanged at ${c.archive}, a backstop, local to this machine (${c.host}): archives are never saved on the state ref.`,
		"Katy's session now, in this order:",
		`1. Adds to ${brain} what only its chat knows.`,
		"2. Runs katy:brain --archive, which archives the brain as it stands now and prints that archive's path.",
		`3. At once, adding nothing in between, rewrites ${brain} into a short current state with these sections: ${COMPACT_SECTIONS.join(", ")}. It keeps katy's tree block (from ${TREE_BEGIN} to ${TREE_END}) as it is, at the top, and adds a line pointing to the archive step 2 printed, "(local to ${c.host})".`,
	].join("\n");
}

/** Archives the brain for a wind-down: the archive, null when the brain is short, or why it failed (BRAIN.md is then left as it is). */
export function compactBrain(hero: Hero, now?: number): Compaction | null {
	try {
		const archive = archiveBrain(hero, { now });
		return archive ? { archive: archive.archive, lines: archive.lines, host: archive.host } : null;
	} catch (error) {
		const e = error as NodeJS.ErrnoException;
		return { error: oneLine(e?.code ? `${e.code}${e.syscall ? ` on ${e.syscall}` : ""}` : String(e?.message ?? error)) };
	}
}

/** End of day's Wrap up for me compacts the brain as Rest's Safe to switch does (lib/katy/breaktime.ts, `BreakCompact`). */
export const wrapUpCompact = (hero: Hero, now?: () => number) => (): { archive?: string; text: string } | null => {
	const c = compactBrain(hero, now?.());
	if (!c) return null;
	return { ...("error" in c ? {} : { archive: c.archive }), text: compactSteps(c, brainShown(hero)) };
};

/** A subagent katy's hooks hold a name for: its name and what it was asked to do. */
export type Running = { name: string; description: string };

/** Where the brain is, as the thread names it: relative to the hero, so no machine's path goes into the log. */
export const brainShown = (hero: Hero) => relative(hero.dir, brainFile(hero)).replace(/\\/g, "/");

/** The subagents running now: the names katy's hooks hold (a SubagentStop releases one). */
export function runningAgents(hero: Pick<Hero, "local">, now = Date.now()): Running[] {
	// An Agent call's description often leads with the name it was given ("ada-voss: build …"): the name is shown already.
	return started(hero, now).map((r) => ({ name: r.agent, description: withoutName(r.agent, r.description) }));
}

/** `description` without a leading "`name`:" (any case, spaces around the colon). */
export function withoutName(name: string, description: string): string {
	const text = (description ?? "").trim();
	if (text.slice(0, name.length).toLowerCase() !== name.toLowerCase()) return text;
	const rest = text.slice(name.length);
	const match = /^\s*:\s*/.exec(rest);
	return match ? rest.slice(match[0].length) : text;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
const ago = (ms: number) => {
	const minutes = Math.max(0, Math.round(ms / 60_000));
	return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
};

/** How to start a new chat in `harness` and bring katy back into `app`. */
export function newChatSteps(harness: string | null, app: string | null): string {
	const join = `then say "katy, join ${app ?? "brij"}" and accept the take-over`;
	if ((harness ?? "").toLowerCase().replace(/^claude$/, "claude-code") === "claude-code") {
		return `In VS Code, start a new conversation with the New chat (+) button in the Claude Code panel; in a terminal, type /exit, then run claude in the hero. ${join[0]!.toUpperCase()}${join.slice(1)}.`;
	}
	return `Start a new chat in ${harness ? harness : "your harness"}, in the hero; ${join}.`;
}

/**
 * The Safe to switch message: nothing runs, where the braindump is, and the recommendation: a new chat (the harness's
 * steps), or compacting this chat when it connected within RECENT_CHAT_MS.
 */
export function safeText(o: { harness: string | null; connectedAt: string | null; app: string | null; now: number; brain: string; archive?: Compaction | null; rotated?: number }): string {
	const age = o.connectedAt ? o.now - Date.parse(o.connectedAt) : NaN;
	const recent = Number.isFinite(age) && age >= 0 && age < RECENT_CHAT_MS;
	const compact = (o.harness ?? "").toLowerCase().startsWith("claude") ? "compact it (/compact)" : "compact it";
	const steps = newChatSteps(o.harness, o.app);
	// One notice of what this Rest tidied: the brain's archive (and how to compact it), and the log's rotation.
	const notices = [...(o.archive ? [compactSteps(o.archive, o.brain)] : []), ...(o.rotated ? [rotatedText(o.rotated)] : [])];
	const lines = [
		`Safe to switch: no subagent is running, and the braindump is in the brain (${o.brain}).`,
		"",
		...notices.flatMap((notice) => [notice, ""]),
		recent
			? `Recommended: this chat is still small and recent (katy connected ${ago(age)} ago), so ${compact} and carry on in it. Or start a new chat: ${steps}`
			: `Recommended: start a new chat. ${steps} Or, to keep this one, ${compact}.`,
		"",
		`Switching effort is safe now too, in ${L.stop}: pick one in the effort picker, or ask katy (katy:effort <name>). A switch pushes only your own state.`,
		"",
		`${L.stop} holds until you choose ${L.here} or ${L.away}, which resumes the work and closes this thread.`,
	];
	return lines.join("\n");
}

/**
 * What Safe to switch says when this Rest rotated katy's log (lib/katy/rotate.ts), and the End of day thread when Wrap up
 * for me did: how many threads moved, and how to find one.
 */
export function rotatedText(threads: number): string {
	const many = threads === 1 ? "1 closed thread" : `${threads} closed threads`;
	return `Katy's log rotated: ${many} quiet for over ${ROTATE_DAYS} days moved to the archive, so ${threads === 1 ? "it is" : "they are"} off the thread list. Read one by its id with katy:log --thread <id>; writing to it brings it back.`;
}

/** How many threads the log's rotation moved since `since` (this Rest's stop), from the archive's index; 0 for none. */
function rotatedSince(channel: KatyChannel, since: string): number {
	const index = readLogIndex(channel.dir);
	return index.rotatedAt && index.rotatedAt >= since ? index.rotated ?? 0 : 0;
}

/**
 * Wrap up for me's rotation told: when the log rotated while the pilot is away by wrap-up, the same notice Rest's Safe to
 * switch gives (`rotatedText`), in the End of day thread its Wrapping up message is in. Rest's is told in Safe to switch.
 * Answers the notice's id, or undefined when it isn't Wrap up's.
 */
async function wrapUpRotated(channel: KatyChannel, log: readonly KatyEvent[], threads: number): Promise<string | undefined> {
	const presence = presenceOf(log);
	if (presence.presence !== "away" || presence.by !== BY_WRAP_UP) return undefined;
	const wrapping = log.findLast((event) => event.kind === "message" && event.from === "katy" && event.breaktime?.step === "wrap-up");
	if (!wrapping || wrapping.kind !== "message") return undefined;
	const thread = wrapping.thread ?? wrapping.id;
	return channel.transact(async (_events, { mint, iso }) => {
		const notice: KatyEvent = { kind: "message", id: mint(), at: iso(), from: "katy", text: rotatedText(threads), thread, session: SCRIPTED, attention: "fyi" };
		return { append: [notice], result: notice.id };
	});
}


/** A worktree's state as the braindump shows it: gone, clean or with uncommitted changes, and its head. */
function worktreeState(path: string): string {
	if (!existsSync(path)) return "its worktree is gone";
	const dirty = git(path, "status", "--porcelain").out.length > 0;
	const head = git(path, "rev-parse", "--short", "HEAD").out || null;
	return `${dirty ? "uncommitted changes" : "clean"}${head ? ` at ${head}` : ""}`;
}

/** What the braindump reads from git: each agent's worktree (`assignments`), and the state of each one it lists. */
export type Placements = { work: Assignment[]; states: Map<string, string> };

/**
 * The braindump's git reads (git worktree list, config, status, rev-parse: no timeout), gathered before the log's lock
 * is taken: a lock held past its staleness (channel.ts, LOCK_STALE) is broken by the next writer.
 */
export function placements(hero: Hero): Placements {
	const work = assignments(hero);
	const states = new Map<string, string>();
	for (const w of work) if ((w.pr || w.dive || w.branch) && !states.has(w.path)) states.set(w.path, worktreeState(w.path));
	return { work, states };
}

/**
 * The braindump katy writes at Stop (and refreshes at Safe to switch): what's in flight (the running subagents, each
 * agent's worktree), what waits on the pilot (open Decides), and each PR and dive with its state, as markdown. It reads
 * git only for `placed` when not given: under the log's lock, give it `placements` gathered before.
 */
export function braindump(hero: Hero, events: readonly KatyEvent[], o: { running: Running[]; stopAt: string; safe: boolean; now: number; placed?: Placements }): string {
	const { work, states } = o.placed ?? placements(hero);
	const state = (path: string) => states.get(path) ?? worktreeState(path);
	const out = [
		WIND_DOWN_START,
		`## ${WIND_DOWN_TITLE} (${L.stop} at ${o.stopAt})`,
		"",
		`Katy wrote this when the pilot pressed ${L.stop}${o.safe ? `, and refreshed it when it was safe to switch (${new Date(o.now).toISOString()})` : ""}. Katy's session adds below it what only its chat knows. Should the brain hold more than one such section, trust the one with the newest ${L.stop} time.`,
		"",
		"### In flight",
		"",
	];
	const flight = [
		...o.running.map((r) => `- ${r.name}: running${r.description ? ` (${oneLine(r.description)})` : ""}, told to stop at a safe point and report`),
		...work.filter((w) => w.agent && !o.running.some((r) => r.name === w.agent)).map((w) => `- ${w.agent}: placed in ${w.path}${w.branch ? ` on ${w.branch}` : ""}, no subagent running`),
	];
	out.push(...(flight.length ? flight : ["- Nothing: no subagent runs and no agent holds a worktree."]), "", "### Waiting on the pilot", "");
	const decides = openDecidesOf(events);
	out.push(...(decides.length ? decides.map((d) => `- Decide: ${clip(oneLine(d.text), 200)} (thread ${d.thread})`) : ["- No open Decide."]), "", "### PRs and dives", "");
	const prs = work.filter((w) => w.pr).map((w) => `- PR ${w.pr}: ${w.agent ?? "no agent"}${w.branch ? `, branch ${w.branch}` : ""}, ${state(w.path)}; check it with katy:pr --ready-check ${w.pr}`);
	const dives = work.filter((w) => w.dive).map((w) => `- Dive ${w.dive}: ${w.agent ?? "no agent"} in ${w.path}${w.branch ? ` on ${w.branch}` : ""}, ${state(w.path)}`);
	const branches = work.filter((w) => !w.pr && !w.dive && w.branch).map((w) => `- Branch ${w.branch}: ${w.agent ?? "no agent"} in ${w.path}, ${state(w.path)}, no PR yet`);
	const rows = [...prs, ...dives, ...branches];
	out.push(...(rows.length ? rows : ["- None recorded (katy:agent records each agent's worktree, PR and dive)."]), WIND_DOWN_END);
	return out.join("\n");
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * A wind-down section exactly as `braindump` writes it, from its start marker to its end marker: its title, its line,
 * and its three headings, each over bullets. Anything else between two markers (an orphan start before the pilot's
 * notes, a marker of their own) is not katy's to replace.
 */
const SECTION = new RegExp(
	// A section written under Rest's earlier name (Stop) is still katy's to replace.
	`${escape(WIND_DOWN_START)}\\n## ${escape(WIND_DOWN_TITLE)} \\((?:${escape(L.stop)}|Stop) at [^)\\n]*\\)\\n\\nKaty wrote this[^\\n]*\\n\\n`
		+ ["In flight", "Waiting on the pilot", "PRs and dives"].map((heading) => `### ${heading}\\n\\n(?:- [^\\n]*\\n)+`).join("\\n")
		+ escape(WIND_DOWN_END),
	"y",
);

/** Where in `text` an earlier wind-down section is, whole and well formed: its first, else null. */
function sectionIn(text: string): { start: number; end: number } | null {
	for (let start = text.indexOf(WIND_DOWN_START); start >= 0; start = text.indexOf(WIND_DOWN_START, start + 1)) {
		SECTION.lastIndex = start;
		const match = SECTION.exec(text);
		if (match) return { start, end: start + match[0].length };
	}
	return null;
}

/**
 * Puts `section` into BRAIN.md in place of an earlier wind-down section (else at its end), written whole at once. Only a
 * well-formed section is replaced: a stray or mismatched marker leaves the text around it as it is, and the new section
 * goes at the end.
 */
export function writeBraindump(hero: Hero, section: string): string {
	const file = brainFile(hero);
	let text = "";
	try {
		text = readFileSync(file, "utf8");
	} catch { /* no brain yet */ }
	const at = sectionIn(text);
	const next = at
		? `${text.slice(0, at.start)}${section}${text.slice(at.end)}`
		: `${text}${text && !text.endsWith("\n") ? "\n" : ""}${text ? "\n" : ""}${section}\n`;
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.wind-down.tmp`;
	writeFileSync(temp, next);
	renameSync(temp, file);
	return file;
}

/** `archive`: where Safe to switch's compaction archived the brain (relative to the hero), when it was long enough to. */
export type WindDownStep = { opened?: string; safe?: string; closed?: string[]; brain?: string; archive?: string; windDown: WindDown | null };

/** What the wind-down owes the log now: threads to close, one to open, Safe to switch to post. */
function owed(events: readonly KatyEvent[], running: number) {
	const stop = stopSignalOf(events);
	const marks = windDownMarks(events);
	const closed = new Set(marks.flatMap((m) => (m.winddown.step === "closed" ? [m.winddown.stop] : [])));
	const stale = marks.filter((m) => m.winddown.step === "open" && !closed.has(m.winddown.stop) && m.winddown.stop !== stop?.id);
	const head = stop ? marks.find((m) => m.winddown.step === "open" && m.winddown.stop === stop.id) : undefined;
	const open = Boolean(stop && !head && !closed.has(stop.id));
	const safe = Boolean(stop && !closed.has(stop.id) && (head || open) && running === 0 && !marks.some((m) => m.winddown.step === "safe" && m.winddown.stop === stop.id));
	return { stop, stale, head, open, safe };
}

/**
 * One step of Stop's wind-down: closes the Winding down thread of a stop the pilot left, opens the current stop's (and
 * writes the braindump), and posts Safe to switch once no subagent runs (and refreshes the braindump). Reads the log
 * first and takes its lock only when something is owed, so the rpc clock can run it every tick.
 */
export async function windDownStep(hero: Hero, channel: KatyChannel, o: { now?: () => number; running?: () => Running[] } = {}): Promise<WindDownStep> {
	const runningNow = o.running ?? (() => runningAgents(hero));
	const log = await channel.events();
	// Rest and Wrap up for me rotate katy's log (lib/katy/rotate.ts), at most twice a day; best effort, never in the way.
	const rotation = await rotateAtRest(channel, log, o.now?.()).catch(() => null);
	if (rotation?.threads) await wrapUpRotated(channel, log, rotation.threads).catch(() => undefined);
	const before = owed(log, runningNow().length);
	if (!before.stale.length && !before.open && !before.safe) return { windDown: windDownOf(await channel.events()) };
	const claim = await channel.claim().catch(() => null);
	// git before the lock; the lock reads only the log (and the roster's own file).
	let placed = before.open || before.safe ? placements(hero) : undefined;
	const done = await channel.transact<{ opened?: string; safe?: string; closed: string[]; brain?: string; archive?: string }>(async (events, { mint, iso, now }) => {
		const running = runningNow();
		const s = owed(events, running.length);
		const append: KatyEvent[] = [];
		const say = sayer(mint, iso);
		const closed: string[] = [];
		const presence = presenceOf(events);
		for (const head of s.stale) {
			const thread = head.thread ?? head.id;
			append.push(
				say(`You left ${L.stop} (now ${L[presence.presence]}): katy resumes the work. Closing this thread.`, thread, { stop: head.winddown.stop, step: "closed" }),
				{ kind: "thread", id: mint(), at: iso(), thread, action: "closed", by: "katy", session: SCRIPTED },
			);
			closed.push(thread);
		}
		let opened: string | undefined;
		let thread = s.head ? s.head.thread ?? s.head.id : undefined;
		if (s.open && s.stop) {
			const head = openingOf(hero, say, s.stop.id, running);
			append.push(head);
			opened = thread = head.id;
		}
		// The braindump is written under the log's lock, from the log as it will stand, so an earlier step's ("running")
		// never lands after a later one's (Safe to switch's refresh). Safe to switch's message adds nothing it reads.
		const posting = Boolean(s.safe && s.stop && thread);
		let brain: string | undefined;
		if ((opened || posting) && s.stop) {
			// Stop pressed between the read above and the lock: git, this once, under it.
			placed ??= placements(hero);
			brain = brainWritten(hero, [...events, ...append], { running, stopAt: s.stop.at, safe: posting, now: o.now?.() ?? now(), placed });
		}
		let safe: string | undefined;
		let archive: string | undefined;
		if (posting && s.stop && thread) {
			// Compact the brain: archived (the braindump in it) as a backstop before Safe to switch tells katy's session to
			// add its notes, archive again and rewrite it.
			const compaction = compactBrain(hero, o.now?.() ?? now());
			if (compaction && !("error" in compaction)) archive = compaction.archive;
			const app = typeof s.stop.via === "string" && s.stop.via ? s.stop.via : null;
			const message = say(safeText({ harness: claim?.harness ?? null, connectedAt: claim?.connectedAt ?? null, app, now: now(), brain: brainShown(hero), archive: compaction, rotated: rotatedSince(channel, s.stop.at) }), thread, { stop: s.stop.id, step: "safe", ...(archive ? { archive } : {}) });
			append.push(message);
			safe = message.id;
		}
		return { append, result: { opened, safe, closed, brain, archive } };
	});
	const { opened, safe, closed, brain, archive } = done;
	return { ...(opened ? { opened } : {}), ...(safe ? { safe } : {}), ...(closed.length ? { closed } : {}), ...(brain ? { brain } : {}), ...(archive ? { archive } : {}), windDown: windDownOf(await channel.events()) };
}

type Say = (text: string, thread: string, winddown: WindDownMark, extra?: { title?: string }) => Extract<KatyEvent, { kind: "message" }>;

/** Katy's wind-down message, an FYI from the scripted session, minted under the log's lock. */
const sayer = (mint: () => string, iso: () => string): Say => (text, thread, winddown, extra = {}) =>
	({ kind: "message", id: mint(), at: iso(), from: "katy", text, thread, session: SCRIPTED, attention: "fyi", winddown, ...extra });

/** The Winding down thread's head for the stop `stop`: what katy does now, and the subagents still running. */
function openingOf(hero: Hero, say: Say, stop: string, running: Running[]): Extract<KatyEvent, { kind: "message" }> {
	const list = running.map((r) => `- ${r.name}${r.description ? `: ${oneLine(r.description)}` : ""}`);
	const head = say([
		`${L.stop}: katy starts nothing new and publishes nothing, and winds down.`,
		"",
		running.length ? `Still running, each told to stop at a safe point and report here:\n${list.join("\n")}` : "No subagent is running.",
		"",
		`The braindump (what's in flight, what waits on you, each PR and dive) is in the brain (${brainShown(hero)}). Safe to switch comes here once nothing runs.`,
	].join("\n"), "", { stop, step: "open" }, { title: WIND_DOWN_TITLE });
	// The head starts its own thread (its id), as a titled message does.
	delete head.thread;
	return head;
}

/** Writes the braindump into the brain; undefined when it can't (the thread says where it goes, and stays as it is). */
function brainWritten(hero: Hero, events: readonly KatyEvent[], o: Parameters<typeof braindump>[2]): string | undefined {
	try {
		return writeBraindump(hero, braindump(hero, events, o));
	} catch {
		return undefined;
	}
}

/**
 * Whether a subagent's stop owes the Winding down thread its report: the presence is stop and Safe to switch isn't
 * posted (its thread open, or not yet: the presence is written before its thread is opened). Read without the lock, so
 * the SubagentStop hook takes it, and reads the transcript, only then.
 */
export function reportOwed(events: readonly KatyEvent[]): boolean {
	return Boolean(stopSignalOf(events)) && windDownOf(events)?.state !== "safe";
}

/**
 * A subagent stopped (katy's SubagentStop hook) while Stop winds down: its safe-point report, its last words clipped to
 * REPORT_CHARS, goes in the Winding down thread. When the presence is stop but its thread isn't open yet (the presence
 * command writes the switch, then takes the lock again to open it), the report opens it, as windDownStep would, and
 * writes the braindump. Nothing outside Stop, or once Safe to switch was posted.
 */
export async function windDownReport(hero: Hero, channel: KatyChannel, agent: string, report: string | null, o: { now?: () => number; running?: () => Running[] } = {}): Promise<string | null> {
	const runningNow = o.running ?? (() => runningAgents(hero));
	const before = await channel.events();
	if (!reportOwed(before)) return null;
	let placed = owed(before, 1).open ? placements(hero) : undefined;
	return channel.transact<string | null>(async (events, { mint, iso, now }) => {
		if (!reportOwed(events)) return { append: [], result: null };
		const say = sayer(mint, iso);
		const append: KatyEvent[] = [];
		// Its name is still held, so a head it opens lists it as running; Safe to switch is the step's, after the release.
		const running = runningNow();
		const s = owed(events, running.length);
		let thread = s.head ? s.head.thread ?? s.head.id : undefined;
		if (s.open && s.stop) {
			const head = openingOf(hero, say, s.stop.id, running);
			append.push(head);
			thread = head.id;
		}
		if (!thread || !s.stop) return { append: [], result: null };
		const text = report?.trim()
			? `${agent} stopped at its safe point and reported:\n\n${clip(report.trim(), REPORT_CHARS).split("\n").map((line) => `> ${line}`).join("\n")}`
			: `${agent} stopped (no report in its last words).`;
		const message = say(text, thread, { stop: s.stop.id, step: "report", agent });
		append.push(message);
		if (s.open) {
			placed ??= placements(hero);
			brainWritten(hero, [...events, ...append], { running, stopAt: s.stop.at, safe: false, now: o.now?.() ?? now(), placed });
		}
		return { append, result: message.id };
	});
}
