import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type ApprovalCard, type ApproveConfig, type Grade, blockedAgents, pendingApprovals, askRuleFor, askRules, expireApproval, gradeCall, HOOK_TIMEOUT_S, markRecommend, qualifiedApp, requestApproval, runGrader, waitApproval } from "./approvals.ts";
import { approvalRequestOf, reviewReminder, unreviewedApprovals } from "./approval-review.ts";
import { KATY_DIR, KatyError, trimEndOf } from "./channel.ts";
import { closeContinue, closeReminder } from "./close-continue.ts";
import { expiredMessage, keepExpiredAsk, pendingRetries, retryReminder } from "./approval-retry.ts";
import { asker } from "./asker.ts";
import type { KatyChannel, KatyEvent } from "./channel.ts";
import { type Effort, effortAtText } from "./efforts.ts";
import type { Hero } from "./hero.ts";
import { brainFile } from "./live-state.ts";
import { katyZerostarsBlock } from "./zerostar-tiers.ts";
import { COMMAND_RULES } from "./playbook.ts";
import { readStateClaim, redact, saveState, secretsOf, stateConfig } from "./state.ts";
import { redactCredentials } from "./secrets.ts";
import { reportOwed, windDownReport, windDownStep } from "./winddown.ts";
import { AGENT_NAME, approvalReview, assign, effectiveApproveConfig, assignments, configFile, dropWaits, ensureRoster, pastNameOf, prunedOff, restedFirst, rosterLimit, subagentMeta, unhold, unplace, WAIT_WHAT_MAX, waitAtStop, withStarted, type Assignment, type TidyFill, type StartedFile, type StartedRecord, type SubagentMeta } from "./roster.ts";

/**
 * Katy's compaction hooks (goal katy-compaction-hooks), harness-agnostic commands a harness runs around a context
 * compaction: `pre-compact` saves katy's state, `session-start` re-onboards the session katy's claim names. Each reads the
 * hook's JSON on stdin (`session_id`, as Claude Code sends it; `session` and `sessionId` too) and never fails the harness.
 */

/** A hook's input: its JSON on stdin, or nothing. */
export function hookInput(text: string): HookInput {
	try {
		const value = JSON.parse(text) as Record<string, unknown>;
		const session = [value.session_id, value.sessionId, value.session].find((each) => typeof each === "string" && each.trim()) as string | undefined;
		const source = [value.source, value.trigger].find((each) => typeof each === "string") as string | undefined;
		// The model the session runs on, where the harness says it (Claude Code's SessionStart `model`, a string or `{id}`).
		const named = (each: unknown) => typeof each === "string" ? each : each && typeof each === "object" && typeof (each as { id?: unknown }).id === "string" ? (each as { id: string }).id : undefined;
		const model = named(value.model)?.trim();
		return { session: session?.trim() ?? null, source: source ?? null, model: model ? model.slice(0, 80) : null };
	} catch {
		return { session: null, source: null, model: null };
	}
}

/** A compaction hook's input: the session, the hook's source or trigger, and the model when the harness gives one. */
export type HookInput = { session: string | null; source: string | null; model?: string | null };

/** How the last pre-compact save went, kept in katy's folder so the session-start after the compaction can say so. */
export type PreCompactRecord = { at: string; session: string; ok: boolean; offline?: boolean; why?: string; skipped?: string; reported?: string };
const recordFile = (channel: KatyChannel) => join(channel.dir, "pre-compact.json");

function writeRecord(channel: KatyChannel, record: PreCompactRecord) {
	try {
		mkdirSync(channel.dir, { recursive: true });
		writeFileSync(recordFile(channel), `${JSON.stringify(record, null, 2)}\n`);
	} catch { /* a hook never fails */ }
}

export function lastPreCompact(channel: KatyChannel): PreCompactRecord | null {
	try {
		const value = JSON.parse(readFileSync(recordFile(channel), "utf8")) as PreCompactRecord;
		return value && typeof value.ok === "boolean" && typeof value.at === "string" ? value : null;
	} catch {
		return null;
	}
}

/**
 * Before a compaction: saves katy's state (`katy:state save --reason pre-compact`), only when the hook's session is the
 * one katy's claim names (a subagent's or another window's compaction saves nothing). Silent (`printed: null`) for any
 * other session, with no pilot known, nothing changed or any failure; a save that committed says so in one line. How it
 * went is recorded (`.nosedive/local/katy/pre-compact.json`) for session-start to report a failure.
 */
export async function preCompact(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: { session: string | null } = { session: null }): Promise<{ event: "pre-compact"; saved: boolean; printed: string | null; why?: string }> {
	if (!input.session) return { event: "pre-compact", saved: false, printed: null, why: "no-session" };
	if ((await claimedSession(hero, channel, env)) !== input.session) return { event: "pre-compact", saved: false, printed: null, why: "not-katy" };
	let config;
	const at = new Date().toISOString();
	const session = input.session;
	try {
		config = await stateConfig(hero, env);
	} catch {
		// Nothing to save to; recorded all the same, so session-start never reports an older failure for this compaction.
		writeRecord(channel, { at, session, ok: true, skipped: "no-pilot" });
		return { event: "pre-compact", saved: false, printed: null, why: "no-pilot" };
	}
	try {
		const result = await saveState(hero, channel, config, "pre-compact", { env });
		if (result.error && !result.commit) {
			writeRecord(channel, { at, session, ok: false, why: result.error });
			return { event: "pre-compact", saved: false, printed: null, why: result.error };
		}
		writeRecord(channel, { at, session, ok: true, ...(result.offline ? { offline: true, why: result.error ?? "offline" } : {}) });
		if (!result.changed) return { event: "pre-compact", saved: false, printed: null };
		return { event: "pre-compact", saved: true, printed: `katy: saved its state to ${result.ref} (${result.commit?.slice(0, 8)}${result.pushed ? "" : ", not pushed yet"}) before the compaction.` };
	} catch (error) {
		const why = `${(error as { code?: string }).code ? `${(error as { code?: string }).code}: ` : ""}${(error as Error).message}`;
		writeRecord(channel, { at, session, ok: false, why });
		return { event: "pre-compact", saved: false, printed: null, why };
	}
}

/** Who is katy now, for the hook: this machine's claim, else the one on the local copy of the pilot's state ref (no fetch). */
async function claimedSession(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv): Promise<string | null> {
	const local = await channel.claim();
	if (local?.session) return local.session;
	try {
		return (await readStateClaim(hero, await stateConfig(hero, env), false))?.session ?? null;
	} catch {
		return null;
	}
}

/** A value for a POSIX shell line: kept bare when it holds only safe characters, else single-quoted. */
export function shellQuote(value: string): string {
	return /^[\w./:@-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * What the session katy's claim names is told after a compaction: run onboard first, then what BRAIN.md says. Onboard's
 * line carries the harness and the model the session runs on now, when the hook input says them, so the reconnect onboard
 * hands on says them (a reconnect without --model leaves katy not knowing its model: katy issue #138); else it says to
 * give them.
 */
export function reminder(session: string, brain: string | null, path: string, last: PreCompactRecord | null = null, runsOn: { harness?: string | null; model?: string | null } = {}, review: readonly ApprovalCard[] = [], close: readonly string[] = [], zerostars: string | null = null): string {
	const who = shellQuote(session);
	const harness = runsOn.harness && runsOn.harness !== "unknown" ? runsOn.harness : null;
	const model = runsOn.model || null;
	const said = `${harness ? ` --harness ${shellQuote(harness)}` : ""}${model ? ` --model ${shellQuote(model)}` : ""}`;
	const lines = [
		`Your context was just compacted. You are katy, the pilot's orchestration agent (session ${session}). Before anything else, run \`KATY_SESSION=${who} nosedive katy:onboard --session ${who}${said}\` and do what it says.${model ? "" : ` Add \`${harness ? "" : "--harness <your harness> "}--model <id>\`, the model id your harness runs you as now, there and on katy:connect: a reconnect without --model leaves katy not knowing your model, and it publishes nothing until you say it.`}`,
		"Then open your reply with the items under \"## Open with these\" in BRAIN.md below, one at a time, and remind the pilot of what is under \"## Waiting on the pilot\".",
	];
	// Approval review on (katy-rpc 1.28.12): the cards waiting with no recommendation of katy's, each with its command.
	const cards = reviewReminder(review, who);
	if (cards.length) lines.push("", ...cards);
	if (last && !last.ok) lines.push("", `The pre-compact save failed (${last.at}): ${last.why ?? "no reason given"}. Your state on the pilot's state ref may be behind BRAIN.md: tell the pilot, fix the cause, then run \`nosedive katy:state save\` and check it saved.`);
	else if (last?.offline) lines.push("", `The pre-compact save was kept on this machine only (${last.at}, not pushed: ${last.why}). Run \`nosedive katy:state save\` once the remote is reachable.`);
	// A close to carry on (katy-rpc 1.28.15): what katy:wait hands back, so a compaction can't drop it.
	if (close.length) lines.push("", ...close);
	if (brain === null) lines.push("", `There is no BRAIN.md at ${path} yet: write it now from what you know.`);
	else lines.push("", `Your live state, ${path}:`, "", trimEndOf(brain, /\n/));
	// Zerostars first (goal zerostars-first): the pilot's guiding principles open the re-onboarding, above everything else.
	return `${zerostars ? `${trimEndOf(zerostars, /\n/)}\n\n` : ""}${lines.join("\n")}\n`;
}

/**
 * After a compaction (Claude Code's SessionStart with matcher `compact`): prints the reminder and BRAIN.md for the
 * session katy's claim names (saying so when the pre-compact save failed or wasn't pushed), nothing for any other session
 * or source.
 */
export async function sessionStart(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: HookInput): Promise<{ event: "session-start"; katy: boolean; printed: string | null }> {
	if (!input.session || (input.source !== null && input.source !== "compact")) return { event: "session-start", katy: false, printed: null };
	const held = await claimedSession(hero, channel, env);
	if (held !== input.session) return { event: "session-start", katy: false, printed: null };
	const path = brainFile(hero);
	const brain = existsSync(path) ? readFileSync(path, "utf8") : null;
	// The last pre-compact save's record, when it was this session's and failed or stayed local.
	const last = lastPreCompact(channel);
	const report = last && last.session === input.session && !last.reported ? last : null;
	// Reported once: a later start of this session, with no pre-compact run since, isn't told again.
	if (report && (!report.ok || report.offline)) writeRecord(channel, { ...report, reported: new Date().toISOString() });
	// What the session runs on now, for onboard's line: the claim's harness, and the hook's own model. Never the
	// transcript's: at SessionStart it holds only turns from before the compaction, so its model may not be the one running.
	const local = await channel.claim();
	const runsOn = { harness: local?.session === input.session ? local.harness : null, model: input.model || null };
	// Approval review on: the cards katy hasn't recommended on yet, so a compaction can't drop one (off: nothing asks).
	const review = approvalReview(hero).on ? unreviewedApprovals(channel.dir) : [];
	// A close to carry on (katy-rpc 1.28.15): what katy:wait hands back, so a compaction can't drop it.
	const close = closeReminder(await closeContinue(hero.dir, channel).catch(() => null));
	// The pilot's picks on cards that ran out of time (katy-rpc 1.28.19), not handled yet: what katy:wait hands back.
	const retries = retryReminder(await channel.events().then((events) => pendingRetries(events, input.session!)).catch(() => []));
	// The Zerostars block for the effort katy is focused on now: what onboard's answer opens with too.
	// team.ts reaches this module through pr-watch.ts, so it is imported when needed.
	const { currentEffort, pilotOf } = await import("./team.ts");
	const effort = await pilotOf(hero, env).catch(() => "").then((pilot) => currentEffort(hero.dir, pilot)).catch(() => null);
	const zerostars = await katyZerostarsBlock(hero, effort, env);
	return { event: "session-start", katy: true, printed: reminder(input.session, brain, path, report, runsOn, review, [...close, ...(close.length && retries.length ? [""] : []), ...retries], zerostars) };
}

// ---- chat mode: the pilot's messages and katy's replies into the conversation log (goal katy-chat-mode-threads)

/** What a chat hook reads from its JSON: the session, the prompt (UserPromptSubmit), the transcript, a last reply where the harness gives one. */
export type ChatHookInput = { session: string | null; prompt: string | null; transcript: string | null; lastReply: string | null };

export function chatHookInput(text: string): ChatHookInput {
	try {
		const value = JSON.parse(text) as Record<string, unknown>;
		const pick = (...names: string[]) => names.map((name) => value[name]).find((each) => typeof each === "string" && each.trim()) as string | undefined;
		return {
			session: pick("session_id", "sessionId", "session")?.trim() ?? null,
			prompt: pick("prompt", "user_prompt") ?? null,
			transcript: pick("transcript_path", "transcriptPath") ?? null,
			lastReply: pick("last_assistant_message", "lastAssistantMessage") ?? null,
		};
	} catch {
		return { session: null, prompt: null, transcript: null, lastReply: null };
	}
}

export { jwtSpans, redactCredentials } from "./secrets.ts";

/** A chat text made safe to log: credential shapes, link tokens and the hero's known secrets redacted. */
export function chatText(text: string, secrets: readonly string[]): string {
	return redact(redactCredentials(text), secrets);
}

type Entry = { type?: string; uuid?: string; timestamp?: string; isMeta?: boolean; isSidechain?: boolean; message?: { role?: string; content?: unknown } };

/** A transcript's entries (Claude Code's JSONL), oldest first; lines that aren't JSON are skipped. */
export function transcriptEntries(path: string | null): Entry[] {
	if (!path) return [];
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	const out: Entry[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			const value = JSON.parse(line);
			if (value && typeof value === "object") out.push(value as Entry);
		} catch { /* skipped */ }
	}
	return out;
}

/** An entry's text blocks joined, null when it has none (tool calls, tool results, thinking). */
function entryText(entry: Entry): string | null {
	const content = entry.message?.content;
	if (typeof content === "string") return content.trim() || null;
	if (!Array.isArray(content)) return null;
	const texts = content.flatMap((block) => block && typeof block === "object" && (block as { type?: string }).type === "text" && typeof (block as { text?: unknown }).text === "string" ? [(block as { text: string }).text] : []);
	const joined = texts.join("\n\n").trim();
	return joined || null;
}

/** Whether an entry is the pilot's own prompt: a user entry with text and no tool result, not harness metadata. */
function isPrompt(entry: Entry): boolean {
	if (entry.type !== "user" || entry.isMeta || entry.isSidechain) return false;
	const content = entry.message?.content;
	if (Array.isArray(content) && content.some((block) => (block as { type?: string })?.type === "tool_result")) return false;
	return entryText(entry) !== null;
}

/**
 * The turn's final reply: the last assistant text after the turn's prompt (the transcript's last pilot prompt), never a
 * tool call, tool result or thinking; with its entry's uuid. Null when the turn has no text yet.
 */
export function finalReply(entries: readonly Entry[]): { text: string; uuid: string | null; prompt: string | null } | null {
	let start = -1;
	for (let at = entries.length - 1; at >= 0; at--) if (isPrompt(entries[at]!)) {
		start = at;
		break;
	}
	for (let at = entries.length - 1; at > start; at--) {
		const entry = entries[at]!;
		if (entry.type !== "assistant" || entry.isSidechain) continue;
		const text = entryText(entry);
		if (text) return { text, uuid: entry.uuid ?? null, prompt: start >= 0 ? entries[start]!.uuid ?? null : null };
	}
	return null;
}

/** A subagent's last words: the last assistant text in its own transcript (sidechain entries included), else null. */
export function lastWords(entries: readonly Entry[]): string | null {
	for (let at = entries.length - 1; at >= 0; at--) {
		const entry = entries[at]!;
		if (entry.type !== "assistant") continue;
		const text = entryText(entry);
		if (text) return text;
	}
	return null;
}

const hash = (...parts: string[]) => createHash("sha256").update(parts.join("\u0000")).digest("hex");
/** The key prefix of one session's chat prompts, so its Stop hook finds the turn's prompt. */
const promptPrefix = (session: string) => `chat-p:${hash(session).slice(0, 12)}:`;

/** Katy's claim when the hook's session holds it in chat mode, else why not. */
async function chatClaim(channel: KatyChannel, session: string | null): Promise<{ ok: true } | { ok: false; why: string }> {
	if (!session) return { ok: false, why: "no-session" };
	const claim = await channel.claim();
	if (!claim) return { ok: false, why: "no-claim" };
	if (claim.session !== session) return { ok: false, why: "not-katy" };
	if ((claim.mode ?? "chat") !== "chat") return { ok: false, why: "hook-mode" };
	return { ok: true };
}

async function pilotName(hero: Hero, env: NodeJS.ProcessEnv): Promise<string> {
	try {
		return (await stateConfig(hero, env)).pilot;
	} catch {
		return "pilot";
	}
}

/**
 * The blocks Claude Code injects as a prompt of their own, never the pilot's words, by tag, each with the patterns its
 * body must each contain (none: any body): a `<task-notification>` (a background command or agent finished; it carries
 * its own `<task-id>` and `<status>` children), a `<system-reminder>` and an `<agent-message from="…">` (a subagent's
 * hand-back). A pattern never holds a `<` but at its own tags, so no match spans one of the block's closing tags. A new
 * block is one line here.
 */
const HARNESS_BLOCKS: Readonly<Record<string, readonly RegExp[]>> = {
	"task-notification": [/<task-id>[^<]+<\/task-id>/, /<status>[^<]+<\/status>/],
	"system-reminder": [],
	"agent-message": [],
};
/**
 * A block's opening tag where the last one ended (sticky): its tag, attributes allowed, never a `<`, so a tag the pilot
 * left unclosed can't swallow the next one.
 */
const LEADING_BLOCK = /<([a-z][a-z0-9-]*)(?:\s[^<>]*)?>/y;

/** The first index of a sorted array whose value is at least `value`. */
function lowerBound(sorted: readonly number[], value: number): number {
	let lo = 0;
	let hi = sorted.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (sorted[mid]! < value) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/**
 * One harness tag's places in a prompt, found once: its opening and closing tags in order (`at`, `end`, `close`), for
 * each the next closing and the next opening tag at or after it, and where each of its body patterns matches.
 */
type TagIndex = { at: number[]; end: number[]; close: boolean[]; nextClose: number[]; nextOpen: number[]; needs: { at: number[]; end: number[] }[] };

function indexTag(text: string, tag: string): TagIndex {
	const at: number[] = [];
	const end: number[] = [];
	const close: boolean[] = [];
	for (const m of text.matchAll(new RegExp(`<${tag}(?:\\s[^<>]*)?>|</${tag}>`, "g"))) {
		at.push(m.index);
		end.push(m.index + m[0].length);
		close.push(m[0][1] === "/");
	}
	const nextClose = Array<number>(at.length + 1).fill(at.length);
	const nextOpen = Array<number>(at.length + 1).fill(at.length);
	for (let i = at.length - 1; i >= 0; i--) {
		nextClose[i] = close[i] ? i : nextClose[i + 1]!;
		nextOpen[i] = close[i] ? nextOpen[i + 1]! : i;
	}
	const needs = HARNESS_BLOCKS[tag]!.map((pattern) => {
		const found = { at: [] as number[], end: [] as number[] };
		for (const m of text.matchAll(new RegExp(pattern.source, "g"))) {
			found.at.push(m.index);
			found.end.push(m.index + m[0].length);
		}
		return found;
	});
	return { at, end, close, nextClose, nextOpen, needs };
}

/** Whether the body from `body` to `until` holds a match of each of the tag's patterns (matches don't overlap, so ends are sorted too). */
const bodyPasses = (tags: TagIndex, body: number, until: number) =>
	tags.needs.every((found) => {
		const i = lowerBound(found.at, body);
		return i < found.at.length && found.end[i]! <= until;
	});

/**
 * Where a block whose body starts at `body` may end, from the prompt's index of its tag: after its first closing tag (the
 * lazy match) when its body passes; with `later`, after each closing tag up to the next opening tag of its name whose
 * body passes. So a hand-back that quotes its own closing tag runs on to the real one, while a block of the same name
 * after it, the pilot's words between, is never folded in. A body that passes up to one closing tag passes up to every
 * later one, so the first that passes is found by halving, and the ends from it on are each the same for every block
 * that reaches them: the caller stops at the first it has seen.
 */
function* blockEnds(tags: TagIndex, body: number, later: boolean): Generator<number> {
	const first = tags.nextClose[lowerBound(tags.at, body)]!;
	if (first === tags.at.length) return;
	if (!later) {
		if (bodyPasses(tags, body, tags.at[first]!)) yield tags.end[first]!;
		return;
	}
	const stop = tags.nextOpen[first]!;
	let lo = first;
	let hi = stop;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (bodyPasses(tags, body, tags.at[mid]!)) hi = mid;
		else lo = mid + 1;
	}
	for (let i = lo; i < stop; i++) yield tags.end[i]!;
}

/**
 * Whether the (trimmed) text is only the harness's blocks, nothing else but whitespace between them; with `later`, a block
 * may end at a later closing tag of its name (`blockEnds`). Each place a block may start is tried once, and each end is
 * reached once, so the parse is linear but for the halving.
 */
function blocksOnly(text: string, later: boolean): boolean {
	const index = new Map<string, TagIndex>();
	const starts = [0];
	const seen = new Set(starts);
	while (starts.length) {
		let at = starts.pop()!;
		while (at < text.length && /\s/.test(text[at]!)) at++;
		if (at === text.length) return true;
		LEADING_BLOCK.lastIndex = at;
		const m = LEADING_BLOCK.exec(text);
		if (!m || !Object.hasOwn(HARNESS_BLOCKS, m[1]!)) continue;
		const tag = m[1]!;
		if (!index.has(tag)) index.set(tag, indexTag(text, tag));
		for (const end of blockEnds(index.get(tag)!, at + m[0].length, later)) {
			if (seen.has(end)) break;
			seen.add(end);
			starts.push(end);
		}
	}
	return false;
}

/**
 * Whose a prompt is, read from its text alone: `harness` when it is only the harness's blocks, each ending at its first
 * closing tag; `unsure` when it is only the harness's blocks just if some block runs on to a later closing tag of its name
 * (a hand-back quoting its own closing tag, and the pilot's own text after a block, ending in that block's bare closing
 * tag, are the same text); else `pilot`: any text of the pilot's, a block pasted among it included.
 */
export function promptSource(prompt: string): "harness" | "unsure" | "pilot" {
	const text = prompt.trim();
	if (!text) return "pilot";
	if (blocksOnly(text, false)) return "harness";
	return blocksOnly(text, true) ? "unsure" : "pilot";
}

/**
 * Claude Code's UserPromptSubmit: records the prompt as the pilot's message (`via: chat`, heard), only for the session
 * katy's claim names and only in chat mode. Keyed by the session, the prompt's hash and the transcript entry before it,
 * so a replayed hook stores nothing new. Silent and writing nothing otherwise.
 */
export async function userPrompt(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: ChatHookInput): Promise<{ event: "user-prompt"; recorded: boolean; printed: null; id?: string; thread?: string; why?: string; attribution?: "unsure" }> {
	const held = await chatClaim(channel, input.session);
	if (!held.ok) return { event: "user-prompt", recorded: false, printed: null, why: held.why };
	if (!input.prompt?.trim()) return { event: "user-prompt", recorded: false, printed: null, why: "no-prompt" };
	// A prompt that is only the harness's blocks (a background task's completion, a reminder, a subagent's hand-back) is not
	// the pilot's: nothing is logged (a `<task-notification>`, then an `<agent-message>`, once showed as a pilot message).
	// One that may be either is logged, marked `attribution: "unsure"`, so no words of the pilot's are ever lost.
	const source = promptSource(input.prompt);
	if (source === "harness") return { event: "user-prompt", recorded: false, printed: null, why: "harness-only" };
	const unsure = source === "unsure" ? { attribution: "unsure" as const } : {};
	const session = input.session!;
	const entries = transcriptEntries(input.transcript);
	// The entry before this prompt: the transcript may or may not hold the prompt itself yet.
	let last = entries.length - 1;
	if (last >= 0 && isPrompt(entries[last]!) && entryText(entries[last]!) === input.prompt.trim()) last--;
	const anchor = (last >= 0 ? entries[last]!.uuid ?? entries[last]!.timestamp : undefined) ?? "start";
	const key = `${promptPrefix(session)}${hash(input.prompt, anchor).slice(0, 40)}`;
	const text = chatText(input.prompt, secretsOf(hero));
	const result = await channel.chatMessage(session, text, await pilotName(hero, env), key, unsure);
	return { event: "user-prompt", recorded: !result.duplicate, printed: null, id: result.id, thread: result.thread, ...unsure };
}

/**
 * Claude Code's Stop: records katy's final reply of the turn (the last assistant text after the turn's prompt), answering
 * the turn's pilot message, only for the session katy's claim names in chat mode. Keyed by the reply's transcript uuid
 * (else its hash), so a replayed hook stores nothing new.
 */
export async function stop(hero: Hero, channel: KatyChannel, _env: NodeJS.ProcessEnv, input: ChatHookInput): Promise<{ event: "stop"; recorded: boolean; printed: null; id?: string; thread?: string; why?: string }> {
	const held = await chatClaim(channel, input.session);
	if (!held.ok) return { event: "stop", recorded: false, printed: null, why: held.why };
	const session = input.session!;
	const found = finalReply(transcriptEntries(input.transcript));
	const reply = found ?? (input.lastReply?.trim() ? { text: input.lastReply.trim(), uuid: null, prompt: null } : null);
	if (!reply) return { event: "stop", recorded: false, printed: null, why: "no-reply" };
	const key = `chat-r:${hash(session, reply.uuid ?? reply.text).slice(0, 40)}`;
	// The turn's pilot message: the last one this session's prompt hook recorded, unless katy answered it already.
	const items = await channel.items(5000);
	const prefix = promptPrefix(session);
	const events = await channelEvents(channel);
	const prompts = events.filter((event) => event.kind === "message" && event.from === "pilot" && typeof (event as { key?: string }).key === "string" && (event as { key: string }).key.startsWith(prefix));
	const turn = prompts.at(-1);
	const answered = turn && items.some((item) => item.kind === "message" && item.from === "katy" && item.replyTo === (turn as { id: string }).id);
	const text = chatText(reply.text, secretsOf(hero));
	const result = await channel.chatReply(session, text, key, turn && !answered ? (turn as { id: string }).id : undefined);
	return { event: "stop", recorded: !result.duplicate, printed: null, id: result.id, thread: result.thread };
}

/** The log's raw events (keys included), read through the channel's own file. */
async function channelEvents(channel: KatyChannel): Promise<KatyEvent[]> {
	try {
		return readFileSync(join(channel.dir, "log.jsonl"), "utf8").split("\n").flatMap((line) => {
			if (!line.trim()) return [];
			try {
				return [JSON.parse(line) as KatyEvent];
			} catch {
				return [];
			}
		});
	} catch {
		return [];
	}
}

// ---- the roster, kept by hooks (goal katy-agent-hooks: mechanical, not left to the model)

/** What an agent hook reads from Claude Code's JSON: PreToolUse's call, SubagentStart's and SubagentStop's subagent. */
export type AgentHookInput = { session: string | null; tool: string | null; callerAgent: string | null; description: string; prompt: string; type: string; model?: string | null; agentId: string | null; agentTranscript: string | null; transcript: string | null; lastReply?: string | null; backgroundTasks?: BackgroundTask[] };

/** A background task a stop hook's `background_tasks` lists (Claude Code 2.1.321): its id, type, status and description. */
export type BackgroundTask = { id: string; type: string; status: string; description: string };

/** A stop hook's `background_tasks`, each with an id; anything else in it is skipped. */
function backgroundTasksOf(value: unknown): BackgroundTask[] {
	if (!Array.isArray(value)) return [];
	const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
	return value.flatMap((t) => {
		if (!t || typeof t !== "object") return [];
		const task = t as Record<string, unknown>;
		const id = s(task.id);
		// Never its command line (`command`), which may hold a secret: the description only.
		return id ? [{ id, type: s(task.type), status: s(task.status), description: s(task.description) }] : [];
	});
}

/**
 * An agent hook's input. On PreToolUse `agent_id` is the caller's (a subagent's own Agent call) and a missing
 * `subagent_type` means general-purpose; on SubagentStart and SubagentStop `agent_id` is the subagent's and `agent_type`
 * is taken as given (empty for Claude Code's internal agents).
 */
export function agentHookInput(text: string): AgentHookInput {
	try {
		const value = JSON.parse(text) as Record<string, unknown>;
		const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
		const input = (value.tool_input && typeof value.tool_input === "object" ? value.tool_input : {}) as Record<string, unknown>;
		const pre = s(value.hook_event_name) === "PreToolUse" || s(value.tool_use_id) !== null;
		return {
			session: s(value.session_id) ?? s(value.sessionId) ?? s(value.session),
			tool: s(value.tool_use_id),
			callerAgent: pre ? s(value.agent_id) : null,
			description: s(input.description) ?? "",
			prompt: typeof input.prompt === "string" ? input.prompt : "",
			type: pre ? s(input.subagent_type) ?? "general-purpose" : typeof value.agent_type === "string" ? value.agent_type.trim() : "",
			// The model a PreToolUse call asks the subagent to run on (`tool_input.model`); null: the session's own.
			model: pre ? s(input.model) : null,
			agentId: pre ? null : s(value.agent_id),
			agentTranscript: s(value.agent_transcript_path),
			transcript: s(value.transcript_path),
			// SubagentStop's last words (Claude Code's `last_assistant_message`), the subagent's report.
			lastReply: s(value.last_assistant_message) ?? s(value.lastAssistantMessage),
			// SubagentStop's background work still running (Claude Code's `background_tasks`).
			backgroundTasks: backgroundTasksOf(value.background_tasks),
		};
	} catch {
		return { session: null, tool: null, callerAgent: null, description: "", prompt: "", type: "", agentId: null, agentTranscript: null, transcript: null };
	}
}

/** The name a launch's description opens with ("ada-voss: port the roster", as the harness notes have katy write it), else null. */
function leadName(description: string | null | undefined): string | null {
	const lead = /^\s*([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\s*:/i.exec(description ?? "")?.[1]?.toLowerCase();
	return lead && AGENT_NAME.test(lead) ? lead : null;
}

/** The names a brief gives its subagent ("You are ada-voss", any first-last name), roster or not, in order. */
function namesIn(prompt: string): string[] {
	return [...prompt.matchAll(/\byou are ([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b/gi)].map((m) => m[1]!.toLowerCase()).filter((name) => AGENT_NAME.test(name));
}

/** The name a brief gives its subagent ("You are ada-voss"), else null. */
const namedIn = (prompt: string): string | null => namesIn(prompt)[0] ?? null;

/**
 * The worktree a brief gives its own subagent: a line `Your worktree: <absolute path>`, only that. A bare `Worktree:`
 * line is not enough, since a reviewer's brief (even one that names the reviewer, "You are <name>") routinely names the
 * worktree of the agent whose work it reviews. The path is what is in backticks, else the rest of the line (a path may
 * hold spaces), its trailing punctuation dropped. Else null.
 */
export function worktreeIn(prompt: string): string | null {
	const line = /^[ \t>*-]*your worktree:[ \t]*(.+)$/im.exec(prompt)?.[1]?.trim();
	if (!line) return null;
	const path = (/^`([^`]+)`/.exec(line)?.[1] ?? line).trim().replace(/[.,;:)]+$/, "");
	return path.startsWith("/") ? path : null;
}

/** How much of the session transcript's end is read for refusals: a hold is at most UNBOUND_TTL old, so its result is recent. */
export const TRANSCRIPT_TAIL = 4 * 1024 * 1024;

/**
 * The Agent calls katy's session transcript shows refused: each tool_use_id with an error tool_result (`is_error: true`).
 * PreToolUse runs before Claude Code's own permission check, so a call a deny rule, the classifier, the pilot or another
 * hook refused leaves a hold no subagent will take; its error result is in the transcript by the next Agent call or
 * SubagentStart, while a call whose subagent is starting has none yet. A background call's own result ("Async agent
 * launched successfully", no `is_error`) comes before its SubagentStart, so only errors count (checked on 2.1.321). Only
 * the transcript's last TRANSCRIPT_TAIL bytes are read, so the cost doesn't grow with the session.
 */
export function refusedCalls(transcript: string | null): Set<string> {
	const out = new Set<string>();
	const text = transcriptTail(transcript);
	if (text === null) return out;
	for (const line of text.split("\n")) {
		if (!line.includes('"tool_result"') || !line.includes('"is_error"')) continue;
		try {
			const content = (JSON.parse(line) as Entry).message?.content;
			if (!Array.isArray(content)) continue;
			for (const block of content as { type?: string; tool_use_id?: unknown; is_error?: unknown }[]) {
				if (block?.type === "tool_result" && block.is_error === true && typeof block.tool_use_id === "string") out.add(block.tool_use_id);
			}
		} catch { /* not JSON */ }
	}
	return out;
}

/** An Agent call of katy's session whose subagent Claude Code has launched: its call (`tool`) and description. */
export type Launch = { tool: string; description: string | null };

/**
 * The subagents katy's session transcript shows launched, by `agent_id`: each main-chain tool_result whose
 * `toolUseResult` names an `agentId` (a background call's "Async agent launched successfully", or a foreground call's
 * finished one), with its tool_use_id and description. SubagentStart carries only `agent_id` and `agent_type`, and
 * Claude Code writes the subagent's meta file (its `toolUseId`) only after SubagentStart's hooks have run, so this is
 * how a starting background subagent finds its own Agent call: its launch result is in the transcript before its
 * SubagentStart (checked on 2.1.321). Only the transcript's last TRANSCRIPT_TAIL bytes are read.
 */
export function launchedCalls(transcript: string | null): Map<string, Launch> {
	const out = new Map<string, Launch>();
	const text = transcriptTail(transcript);
	if (text === null) return out;
	const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
	for (const line of text.split("\n")) {
		if (!line.includes('"tool_result"') || !line.includes('"agentId"')) continue;
		try {
			const entry = JSON.parse(line) as Entry & { toolUseResult?: { agentId?: unknown; description?: unknown } };
			if (entry.isSidechain) continue;
			const agentId = s(entry.toolUseResult?.agentId);
			const content = entry.message?.content;
			if (!agentId || !Array.isArray(content)) continue;
			const tool = s((content as { type?: string; tool_use_id?: unknown }[]).find((b) => b?.type === "tool_result")?.tool_use_id);
			if (tool) out.set(agentId, { tool, description: s(entry.toolUseResult?.description) });
		} catch { /* not JSON */ }
	}
	return out;
}

/** A transcript's last TRANSCRIPT_TAIL bytes, null when there is none to read. A cut first line isn't JSON, so callers skip it. */
function transcriptTail(transcript: string | null): string | null {
	if (!transcript) return null;
	try {
		const fd = openSync(transcript, "r");
		try {
			const size = fstatSync(fd).size;
			const length = Math.min(size, TRANSCRIPT_TAIL);
			const buffer = Buffer.alloc(length);
			readSync(fd, buffer, 0, length, size - length);
			return buffer.toString("utf8");
		} finally {
			closeSync(fd);
		}
	} catch {
		return null;
	}
}

/** A launch result's background id: a Bash call run in the background, or moved there once it ran long. */
const LAUNCHED_ID = /\b(?:running in background with ID|moved to the background \(ID): ([A-Za-z0-9_-]{6,})/g;

/**
 * The background work a transcript's own tool calls launched (katy-rpc 1.27.5): each id a tool_result answering one of
 * the transcript's own tool_use calls names as launched ("Command running in background with ID: <id>", "moved to
 * the background (ID: <id>)"), or its `toolUseResult` names (`agentId`, `backgroundTaskId`, `taskId`: a background
 * subagent or task). An id that is only mentioned (a prompt, a handoff, a message, an assistant's own words, a result
 * that doesn't say it launched it) is never one. Only the transcript's last TRANSCRIPT_TAIL bytes are read.
 */
export function launchedIds(transcript: string | null): Set<string> {
	const out = new Set<string>();
	const text = transcriptTail(transcript);
	if (text === null) return out;
	const calls = new Set<string>();
	for (const line of text.split("\n")) {
		let entry: Entry & { toolUseResult?: Record<string, unknown> };
		try {
			entry = JSON.parse(line) as typeof entry;
		} catch {
			continue;
		}
		const content = entry.message?.content;
		if (!Array.isArray(content)) continue;
		for (const block of content as { type?: string; id?: unknown; tool_use_id?: unknown; content?: unknown }[]) {
			if (block?.type === "tool_use" && typeof block.id === "string") calls.add(block.id);
			if (block?.type !== "tool_result" || typeof block.tool_use_id !== "string" || !calls.has(block.tool_use_id)) continue;
			const said = typeof block.content === "string" ? block.content : Array.isArray(block.content) ? (block.content as { text?: unknown }[]).map((b) => (typeof b?.text === "string" ? b.text : "")).join("\n") : "";
			for (const m of said.matchAll(LAUNCHED_ID)) out.add(m[1]!);
			for (const key of ["agentId", "backgroundTaskId", "taskId"]) {
				const id = entry.toolUseResult?.[key];
				if (typeof id === "string" && id.length >= 6) out.add(id);
			}
		}
	}
	return out;
}

/**
 * The background work a stopping subagent started itself and that still runs (katy-rpc 1.27.5): the stop's
 * `background_tasks` still running or pending whose id one of the subagent's own tool calls launched (launchedIds, in
 * its own transcript). Claude Code's list may hold work the session's other agents started, and a mere mention of
 * another's id never makes it this one's; an id of fewer than 6 characters, or no transcript to read, counts none.
 */
export function ownBackgroundWork(input: Pick<AgentHookInput, "backgroundTasks" | "agentTranscript">): BackgroundTask[] {
	const tasks = (input.backgroundTasks ?? []).filter((t) => (t.status === "running" || t.status === "pending") && t.id.length >= 6);
	if (!tasks.length) return [];
	const own = launchedIds(input.agentTranscript);
	return tasks.filter((t) => own.has(t.id));
}

/**
 * What a wait on background work says: its tasks' descriptions (never a command line, which may hold a secret), control
 * characters dropped, one line of at most WAIT_WHAT_MAX characters.
 */
export function waitWhat(tasks: readonly BackgroundTask[]): string {
	const text = tasks.map((t) => t.description || t.type || "background work").join("; ").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim() || "background work";
	return text.length > WAIT_WHAT_MAX ? `${text.slice(0, WAIT_WHAT_MAX - 1)}…` : text;
}

// ---- the model the session runs on (katy-model-drift)

/**
 * The model of the transcript's latest main-chain assistant entry (Claude Code's `message.model`), from its last
 * TRANSCRIPT_TAIL bytes: a subagent's (sidechain) entry and Claude Code's own `<synthetic>` ones (an error or an
 * interrupt it writes itself) are skipped. Null for no transcript, or none with a model: best effort, never a throw.
 */
export function latestModel(transcript: string | null): string | null {
	const text = transcriptTail(transcript);
	if (text === null) return null;
	const lines = text.split("\n");
	for (let at = lines.length - 1; at >= 0; at--) {
		const line = lines[at]!;
		if (!line.includes('"assistant"') || !line.includes('"model"')) continue;
		try {
			const entry = JSON.parse(line) as Entry & { message?: { model?: unknown } };
			if (entry.type !== "assistant" || entry.isSidechain) continue;
			const model = typeof entry.message?.model === "string" ? entry.message.model.trim() : "";
			if (model && !/^<.*>$/.test(model)) return model;
		} catch { /* not JSON */ }
	}
	return null;
}

/**
 * Claude Code's Stop, UserPromptSubmit and PreToolUse on the Agent tool (agent-start), in either mode: the model the session's transcript shows, recorded on katy's
 * claim for the session it names (the channel warns the pilot once when it differs from the claim's). Nothing for any
 * other session, no transcript or no model; never fails the hook. `turnBefore`: UserPromptSubmit's, which reads the turn
 * before the prompt, so may read a model from before a reconnect that left the model unknown: it doesn't end that.
 */
export async function observeModel(channel: KatyChannel, input: ChatHookInput, turnBefore = false): Promise<{ model?: { observed: string; claimed: string | null; drift: boolean; warned: string | null } }> {
	try {
		if (!input.session) return {};
		if ((await channel.claim())?.session !== input.session) return {};
		const seen = latestModel(input.transcript);
		if (!seen) return {};
		const result = await channel.observeModel(input.session, seen, turnBefore);
		return result ? { model: { observed: result.observed.model, claimed: result.claimed, drift: result.drift, warned: result.warned } } : {};
	} catch {
		return {};
	}
}

/** The started file without the unbound holds and noted calls whose Agent call was refused. */
function withoutRefused(value: StartedFile, refused: Set<string>): StartedFile {
	if (!refused.size) return value;
	return { ...value, started: value.started.filter((r) => r.agentId || !r.tool || !refused.has(r.tool)), nested: value.nested.filter((n) => !n.tool || !refused.has(n.tool)) };
}

const preToolUse = (fields: Record<string, string>) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", ...fields } });

/**
 * Claude Code's PreToolUse on the Agent tool, for the session katy's claim names (anything else: nothing). A subagent's
 * own Agent call (it carries `agent_id`) is noted, so its subagent, which starts under katy's session id too, takes no
 * name. Katy's own call holds a roster name for the subagent: the one its brief gives ("You are <name>") when that one
 * isn't running already, else the first idle one, busy with the call's description and type. It never changes the
 * call's input (auto mode denies a call a hook changed). Tells katy who it is; with every name busy it denies ("roster
 * full: ..."), or with `subagents-limit: soft` warns and lets it run unnamed. Stopped: denies. A local config katy can't
 * be sure it reads (`bad-config`): denies, with what to fix.
 */
export async function agentStart(hero: Hero, channel: KatyChannel, input: AgentHookInput, opts: { stopped?: () => Promise<boolean>; untested?: () => Promise<string | null>; unapproved?: (target: { worktree?: string; text?: string; model?: string | null }) => Promise<string | null>; tidy?: () => Promise<boolean> } = {}): Promise<{ event: "agent-start"; agent: string | null; printed: string | null; why?: string }> {
	if (!input.session) return { event: "agent-start", agent: null, printed: null, why: "no-session" };
	if ((await channel.claim())?.session !== input.session) return { event: "agent-start", agent: null, printed: null, why: "not-katy" };
	const refused = refusedCalls(input.transcript);
	if (input.callerAgent) {
		withStarted(hero, (value, now) => ({ value: { ...withoutRefused(value, refused), nested: [...value.nested.filter((n) => !n.tool || !refused.has(n.tool)), { tool: input.tool, type: input.type, since: new Date(now).toISOString() }] }, result: null }));
		return { event: "agent-start", agent: null, printed: null, why: "subagent" };
	}
	if (await opts.stopped?.()) return { event: "agent-start", agent: null, why: "stopped", printed: preToolUse({ permissionDecision: "deny", permissionDecisionReason: "katy: the pilot's presence is stop: start no subagents until they leave it." }) };
	const placed = new Map(assignments(hero).flatMap((a) => (a.agent ? [[a.agent, a] as const] : [])));
	const asked = namedIn(input.prompt);
	// Work for a KnowBoss repo on a model that isn't approved (approved-models.ts): denied, whatever the pilot said yes to.
	// The subagent's work reaches the work tree katy gave its name (katy:agent), else the hero's, and any KnowBoss repo its brief names.
	// It runs on the session's model, or on the one the call names (`model`), judged too.
	const placedAt = asked ? placed.get(asked)?.path : undefined;
	const unapproved = await opts.unapproved?.({ ...(placedAt ? { worktree: placedAt } : {}), text: `${input.description}\n${input.prompt}`, model: input.model ?? null });
	if (unapproved) return { event: "agent-start", agent: null, why: "unapproved-model", printed: preToolUse({ permissionDecision: "deny", permissionDecisionReason: `katy: ${unapproved}` }) };
	// An untested setup the pilot hasn't said yes to (tested-setups.ts): no subagents until they do.
	const untested = await opts.untested?.();
	if (untested) return { event: "agent-start", agent: null, why: "untested-setup", printed: preToolUse({ permissionDecision: "deny", permissionDecisionReason: `katy: ${untested}` }) };
	const lead = leadName(input.description);
	type Outcome = { agent: string | null; names: string[]; running?: StartedRecord; holds: StartedRecord[] };
	let outcome: Outcome;
	let soft: boolean;
	try {
		outcome = withStarted<Outcome>(hero, (found, now) => {
			// A hold whose call was refused after this hook ran is dropped first, so its name is free again.
			const value = withoutRefused(found, refused);
			const changed = value.started.length !== found.started.length || value.nested.length !== found.nested.length;
			// Under the lock: parallel first calls make the roster once.
			const { names } = ensureRoster(hero);
			// A call seen already (a replayed hook) keeps its name.
			const again = input.tool ? value.started.find((r) => r.tool === input.tool) : undefined;
			if (again) return { ...(changed ? { value } : {}), result: { agent: again.agent, names, holds: value.started } };
			const held = new Map(value.started.map((r) => [r.agent, r]));
			const mine = asked && names.includes(asked) ? asked : lead && names.includes(lead) ? lead : null;
			// A name katy gave a worktree before starting its subagent (`katy:agent` first) is that subagent's. Else an idle
			// one, a name released only just now last (restedFirst: its old subagent's report may still be arriving).
			const name = mine && !held.has(mine) ? mine : mine ? null : restedFirst(names, value.past, now).find((n) => !held.has(n) && !placed.has(n)) ?? null;
			if (!name) return { ...(changed ? { value } : {}), result: { agent: null, names, running: mine ? held.get(mine) : undefined, holds: value.started } };
			const worktree = worktreeIn(input.prompt);
			const record: StartedRecord = { agent: name, session: input.session!, tool: input.tool, agentId: null, description: input.description, type: input.type, since: new Date(now).toISOString(), ...(worktree ? { worktree } : {}) };
			return { value: { ...value, started: [...value.started, record] }, result: { agent: name, names, holds: value.started } };
		});
		soft = rosterLimit(read(configFile(hero))) === "soft";
	} catch (error) {
		// A local config katy can't be sure it reads: the call is denied with what to fix, never a hook error.
		if ((error as { code?: string }).code !== "bad-config") throw error;
		return { event: "agent-start", agent: null, why: "bad-config", printed: preToolUse({ permissionDecision: "deny", permissionDecisionReason: `katy: no roster name for this subagent: ${(error as Error).message}` }) };
	}
	if (outcome.agent) {
		const unknown = asked && asked !== outcome.agent ? ` Its brief names ${asked}, who isn't on the roster (${outcome.names.join(", ")}).` : "";
		return { event: "agent-start", agent: outcome.agent, printed: preToolUse({ additionalContext: `katy: this subagent is ${outcome.agent} on the pilot's roster (katy:agents); its name is released when it stops.${unknown}` }) };
	}
	if (outcome.running) return { event: "agent-start", agent: null, why: "running", printed: preToolUse({ permissionDecision: "deny", permissionDecisionReason: `katy: ${outcome.running.agent} is running already (${outcome.running.description}); name another idle one, or leave the name out and katy picks one.` }) };
	const busy = outcome.names.map((n) => `${n} (${placed.get(n)?.path ?? (outcome.holds.find((r) => r.agent === n)?.description || "busy")})`).join(", ");
	// Tidy (katy-rpc 1.26.57): an agent blocked on an approval card counts as idle, so the team doesn't stall: this
	// subagent fills its slot, unnamed, for Tidy work only; the card stays for the pilot. At most one fill per blocked
	// agent, recorded under the roster's lock. A fill whose subagent started holds the slot until it stops (or goes
	// quiet), its card decided or not, so fillers never stack when the agent blocks again; one whose subagent never
	// started goes when its card ends. Ship (and Wrap up's Tidy) reads nothing of it.
	if (await opts.tidy?.()) {
		const katyDir = join(hero.local, KATY_DIR);
		const fill = withStarted<TidyFill | null>(hero, (value, now) => {
			const pending = new Set(pendingApprovals(katyDir, now).map((c) => c.id));
			const fills = value.tidyFills.filter((f) => f.agentId || pending.has(f.card));
			const free = [...blockedAgents(katyDir, now)].find(([name]) => !fills.some((f) => f.blocked === name));
			const kept = fills.length !== value.tidyFills.length ? { value: { ...value, tidyFills: fills } } : {};
			if (!free) return { ...kept, result: null };
			const record: TidyFill = { card: free[1].card, blocked: free[0], tool: input.tool, agentId: null, since: new Date(now).toISOString(), description: input.description };
			return { value: { ...value, tidyFills: [...fills, record] }, result: record };
		});
		if (fill) return { event: "agent-start", agent: null, why: "tidy-blocked", printed: preToolUse({ additionalContext: `katy: roster full, but ${fill.blocked} is blocked on an approval card for over 2 minutes; in Tidy this subagent fills its slot (filling for ${fill.blocked}) without a roster name, for low-risk Tidy work only. ${fillBrief(fill.blocked)} ${TIDY_BRIEF}` }) };
	}
	if (soft) return { event: "agent-start", agent: null, why: "full-soft", printed: preToolUse({ additionalContext: `katy: roster full: ${busy}. The pilot's limit is soft, so this subagent runs without a roster name.` }) };
	return { event: "agent-start", agent: null, why: "full", printed: preToolUse({ permissionDecision: "deny", permissionDecisionReason: `katy: roster full: ${busy}. Wait for one to finish, or ask the pilot to hire another (katy:hire). A name held by a subagent that isn't running any more: \`katy:agent <name> --done\` frees it.` }) };
}

const read = (file: string) => {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
};

/**
 * What a subagent is told its name is, how it registers its worktree, a pointer to the playbook's Public tool PRs
 * rule and the command rules (`COMMAND_RULES`); while an effort is current, the `--at` it mints new docs with (nothing
 * in the hero mode).
 */
export function agentBriefText(name: string, session: string, description: string, effort: Pick<Effort, "name" | "id" | "path" | "branch"> | null = null, tidy = false, alike: readonly string[] = []): string {
	return `${agentBriefBase(name, session, description)}${alike.length ? ` ${guessBrief(name, alike)}` : ""} ${COMMAND_RULES}${effort ? ` ${effortAtText(effort)}` : ""}${tidy ? ` ${TIDY_BRIEF}` : ""}`;
}

/**
 * What a subagent bound by a guess is told (#179): katy started others with it that the hook can't tell apart yet, so
 * the name its brief gives it, if one of theirs, is its own; katy's hooks set the roster right once Claude Code says.
 */
export const guessBrief = (name: string, alike: readonly string[]) => `Katy started other subagents with you at once (${alike.join(", ")}), and this hook can't yet tell which is which: if your brief names you as one of them ("You are <name>"), that name and its task are yours, so run katy:agent under it, not ${name}; katy's hooks set the roster right on their own.`;

/**
 * What a subagent of katy's session with no roster name (a subagent's own subagent, or one running unnamed under a soft
 * roster limit or in a slot Tidy filled for a blocked agent) is told: the command rules, while an effort is current the
 * `--at` it mints new docs with, and in Tidy the Tidy rule.
 */
export function unnamedBriefText(effort: Pick<Effort, "name" | "id" | "path" | "branch"> | null = null, tidy = false): string {
	return `You are a subagent in a katy session's tree, with no roster name. ${COMMAND_RULES}${effort ? ` ${effortAtText(effort)}` : ""}${tidy ? ` ${TIDY_BRIEF}` : ""}`;
}

/**
 * What a resumed subagent is told when its earlier roster name now belongs to another subagent or worktree: it runs with
 * no name, and must neither register under nor free the name it had (`unnamedBriefText`, with that warning first).
 */
export function elsewhereBriefText(name: string, effort: Pick<Effort, "name" | "id" | "path" | "branch"> | null = null, tidy = false): string {
	return `You are a subagent in a katy session's tree, with no roster name. Your earlier name ${name} now works elsewhere: don't run katy:agent under it, and never --done it. ${COMMAND_RULES}${effort ? ` ${effortAtText(effort)}` : ""}${tidy ? ` ${TIDY_BRIEF}` : ""}`;
}

/**
 * What every subagent is told while the pilot's presence is Tidy at brief time (katy-rpc 1.26.57): low-risk work only,
 * and stop before any merge, force push, delete or publish, leaving it as a card for Ship.
 */
export const TIDY_BRIEF = "The pilot's presence is Tidy (they aren't watching): do only low-risk work (reviews and checks, rebases, tests, docs, flaky-test fixes and cleanup). Stop before any merge, force push, delete or publish step: leave it as a card for the pilot to settle in Ship (ask, never do it), say so in your report, and carry on with other low-risk work or stop.";

/** What a subagent filling a blocked agent's slot in Tidy is told: other Tidy work, never the blocked agent's. */
export const fillBrief = (blocked: string) => `You fill the slot of ${blocked}, blocked on an approval card: never take its PR, branch or worktree; pick other Tidy work.`;

function agentBriefBase(name: string, session: string, description: string): string {
	return `You are ${name}, a katy subagent${description ? ` (${description})` : ""}, on the pilot's roster (katy's agent hook says so; your brief should name you too). When your clone or worktree exists, run \`KATY_SESSION=${session} npx -y nosedive@dev katy:agent ${name} --worktree <its absolute path> [--pr <url>]\` (and again with --pr once its pull request exists), so the pilot's agent pool shows where you work. In a public tool repo (a KnowBoss nosedive-* repo public on GitHub), nothing from the pilot's hero goes into PRs, commits, code, docs, tests or proof: your brief carries the full rule. Write no ad-hoc scripts (a helper file in /tmp, an inline parser, a retry loop): use an existing action, or propose a canonical action in the cape that owns the data and ask. Proposing never blocks the work: until the action exists, do the step by hand with a one-off command (not a saved script), say so in your report, and carry on. Your name is released when you stop; stopping while background work of yours still runs (a VM booting, CI you watch) shows you waiting instead, and \`katy:agent ${name} --waiting "<what>"\` says what you wait on.`;
}

/** Where Claude Code keeps a subagent's transcript: `<session transcript without .jsonl>/subagents/agent-<id>.jsonl`. */
const agentTranscriptOf = (transcript: string | null, agentId: string) => (transcript ? join(transcript.replace(/\.jsonl$/, ""), "subagents", `agent-${agentId}.jsonl`) : null);

/**
 * Claude Code's SubagentStart, for the session katy's claim names. A subagent katy's hooks know (started again while
 * held, or resumed after its stop released the name, which it gets back while no later subagent had it, idle or placed
 * again since its release: katy's `katy:agent` before the resume; see pastNameOf) is told its name again; resumed while
 * another holds, had or works under that name, it takes none and is told so (`elsewhereBriefText`). Else, in
 * the order the calls came: a pending call a subagent made (its own subagent) takes nothing, and katy's oldest hold of
 * that agent type no subagent took yet is bound to this `agent_id` and the subagent told its name (`additionalContext`).
 * Each is told the command rules; a subagent that takes no name is told only those (`unnamedBriefText`). Claude Code's
 * internal agents (an empty type) take nothing. First, holds and noted calls whose Agent call katy's
 * transcript has refused (refused after agent-start: a deny rule, the classifier, the pilot, another hook) are dropped,
 * so a refused call's name and task never pass to the next subagent. Where Claude Code's meta file for the subagent, or
 * (none yet, as for any fresh subagent: Claude Code writes it after SubagentStart) its launch result in katy's
 * transcript (launchedCalls), says more: the hold of its own Agent call is its own whatever type it was held as; one a subagent started takes no
 * name; and katy's own subagent no hold names (agent-start wasn't loaded, or ran for another type) takes the name its
 * description opens with, else the first idle one, so the roster never shows a running subagent idle. Parallel starts
 * reach SubagentStart in any order, so call order is only the fallback, and never takes a hold whose call the
 * transcript shows launched another subagent, nor, when its own Agent call is known, another call's hold. A binding by
 * call order is a guess (#179): the subagent is told which other names it could be, one whose own call turns out known
 * takes its hold back, and the meta files, once written, set the roster right (reconciled). A worktree its
 * brief gave it (`Your worktree: <absolute path>`, see worktreeIn) is given to its name, when it is a work tree no other
 * agent has.
 */
export async function agentBrief(hero: Hero, channel: KatyChannel, input: AgentHookInput, opts: { effort?: () => Promise<Pick<Effort, "name" | "id" | "path" | "branch"> | null>; tidy?: () => Promise<boolean> } = {}): Promise<{ event: "agent-brief"; agent: string | null; printed: string | null; why?: string }> {
	if (!input.session || !input.agentId) return { event: "agent-brief", agent: null, printed: null, why: "no-session" };
	if ((await channel.claim())?.session !== input.session) return { event: "agent-brief", agent: null, printed: null, why: "not-katy" };
	if (!input.type) return { event: "agent-brief", agent: null, printed: null, why: "internal" };
	const placed = new Map(assignments(hero).flatMap((a) => (a.agent ? [[a.agent, a.since] as const] : [])));
	const transcript = agentTranscriptOf(input.transcript, input.agentId) ?? input.agentTranscript;
	// Claude Code writes the meta file after SubagentStart's hooks, so a fresh subagent has none yet: its Agent call is
	// found by its launch result in katy's transcript instead (katy's own call, so depth 1).
	const launches = launchedCalls(input.transcript);
	const launch = launches.get(input.agentId);
	const meta: SubagentMeta | null = subagentMeta(transcript) ?? (launch ? { toolUseId: launch.tool, description: launch.description, agentType: null, spawnDepth: 1, finished: false } : null);
	// The Agent calls another subagent was launched from: their holds are never this one's.
	const othersCalls = new Set([...launches].filter(([id]) => id !== input.agentId).map(([, l]) => l.tool));
	const refused = refusedCalls(input.transcript);
	// The names of the other holds a guessed binding could have been (parallel starts katy's hooks can't tell apart yet).
	let alike: string[] = [];
	const record = withStarted<StartedRecord | { elsewhere: string } | null>(hero, (found, now, freed) => {
		const bound = found.started.find((r) => r.agentId === input.agentId);
		if (bound) return { result: bound };
		// Holds and noted calls whose Agent call was refused take nobody.
		const value = withoutRefused(found, refused);
		// A name this very call freed (its subagent finished) is taken off its worktree once the call is done, unless it was
		// given that worktree after the finish mark (prunedOff): then it stays placed, the name's next work.
		const isPlaced = (n: string) => placed.has(n) && !(freed.has(n) && prunedOff(placed.get(n) ?? null, freed.get(n)!));
		// A resumed subagent whose name was released: the same name while it is still its own (pastNameOf, the rule its
		// approval cards name it by: nobody holds it, no later subagent had it, and a placement of it was made since its
		// release, katy's `katy:agent` before the resume, #204). Before any open hold, so a resume never takes a new call's.
		const past = value.past.findLast((p) => p.agentId === input.agentId);
		if (past) {
			if (pastNameOf(value, input.agentId!, isPlaced(past.agent) ? placed.get(past.agent) ?? null : undefined) !== past.agent) return { value, result: { elsewhere: past.agent } };
			const back: StartedRecord = { agent: past.agent, session: input.session!, tool: past.tool ?? null, agentId: input.agentId, description: past.description, type: past.type, since: new Date(now).toISOString(), transcript };
			return { value: { ...value, started: [...value.started, back] }, result: back };
		}
		const take = (hold: StartedRecord, guess = false) => {
			const { guess: _, ...rest } = hold;
			const taken: StartedRecord = { ...rest, agentId: input.agentId, transcript, ...(guess ? { guess: true as const } : {}) };
			return { value: { ...value, started: value.started.map((r) => (r === hold ? taken : r)) }, result: taken };
		};
		// The hold of this subagent's own Agent call, whatever type it was held as: free, or taken by a guess (#179) of a
		// subagent started at the same time, which moves to another hold it could be (still a guess), else holds none.
		const own = meta?.toolUseId ? value.started.find((r) => r.tool === meta.toolUseId && (!r.agentId || (r.guess && r.agentId !== input.agentId))) : undefined;
		if (own?.agentId) {
			const { guess: _, ...rest } = own;
			const mine: StartedRecord = { ...rest, agentId: input.agentId, transcript };
			// Its own Agent call's hold when the transcript shows its launch by now, else the first it could be.
			const theirs = launches.get(own.agentId)?.tool;
			const other = theirs ? value.started.find((r) => !r.agentId && r.tool === theirs) : value.started.find((r) => r !== own && !r.agentId && r.session === own.session && r.type === own.type && !(r.tool && othersCalls.has(r.tool)));
			const moved: StartedRecord | undefined = other ? { ...other, agentId: own.agentId, transcript: own.transcript ?? null, ...(theirs ? {} : { guess: true as const }) } : undefined;
			return { value: { ...value, started: value.started.map((r) => (r === own ? mine : r === other ? moved! : r)) }, result: mine };
		}
		if (own) return take(own);
		// Started by a subagent (Claude Code says how deep): it takes the call noted for that, never a name.
		if (meta?.spawnDepth && meta.spawnDepth > 1) {
			const nested = value.nested.find((n) => meta.toolUseId && n.tool === meta.toolUseId) ?? value.nested.find((n) => n.type === input.type);
			return { value: nested ? { ...value, nested: value.nested.filter((n) => n !== nested) } : value, result: null };
		}
		// The oldest pending call of this type, katy's hold or (depth unknown) a subagent's own call, takes this subagent.
		// Never one whose Agent call the transcript shows launched another subagent, and, when this subagent's own Agent call
		// is known (it held nothing: no hold has it), never one held for another call (a foreground call not launched yet).
		// With its own Agent call unknown this is a guess (`guess`): its meta file, once written, sets it right (reconciled),
		// and a subagent whose own call is known takes its hold back. With other holds it could be, it is told so.
		const could = value.started.filter((r) => !r.agentId && r.session === input.session && r.type === input.type && !(r.tool && (othersCalls.has(r.tool) || (meta?.toolUseId && r.tool !== meta.toolUseId))));
		const hold = could[0];
		const nested = meta?.spawnDepth === 1 ? undefined : value.nested.find((n) => n.type === input.type);
		if (nested && (!hold || Date.parse(nested.since) <= Date.parse(hold.since))) return { value: { ...value, nested: value.nested.filter((n) => n !== nested) }, result: null };
		if (hold) {
			// The other names it could be: the holds still free, and those another subagent of the batch took by a guess.
			if (!meta?.toolUseId) alike = [...could.slice(1), ...value.started.filter((r) => r.guess && r.agentId && r.session === input.session && r.type === input.type)].map((r) => r.agent);
			return take(hold, !meta?.toolUseId);
		}
		// Katy's own subagent (Claude Code says so) that no hold names: its Agent call held none (agent-start wasn't loaded,
		// or the roster was full then). It takes the name its description opens with, else the first idle one.
		if (meta?.spawnDepth !== 1) return { value, result: null };
		let names: string[];
		try {
			names = ensureRoster(hero).names;
		} catch {
			return { value, result: null };
		}
		const held = (n: string) => value.started.some((r) => r.agent === n);
		const lead = leadName(meta.description);
		// As agent-start: a name katy gave a worktree before starting its subagent (`katy:agent` first) is that subagent's.
		const name = lead && names.includes(lead) && !held(lead) ? lead : restedFirst(names, value.past, now).find((n) => !held(n) && !isPlaced(n));
		if (!name) return { value, result: null };
		const fresh: StartedRecord = { agent: name, session: input.session!, tool: meta.toolUseId, agentId: input.agentId, description: meta.description ?? "", type: input.type, since: new Date(now).toISOString(), transcript };
		return { value: { ...value, started: [...value.started, fresh] }, result: fresh };
	});
	const effort = (await opts.effort?.().catch(() => null)) ?? null;
	// Tidy at brief time: every subagent, named or not, is told to stop before merge, force push, delete or publish.
	const tidy = (await opts.tidy?.().catch(() => false)) ?? false;
	// A Tidy fill's subagent: bound to its fill (its Agent call's), so its stop frees the slot, and told whose slot it fills.
	const filled = !record && meta?.toolUseId ? withStarted<TidyFill | null>(hero, (value) => {
		const fill = value.tidyFills.find((f) => f.tool === meta.toolUseId && !f.agentId);
		if (!fill) return { result: null };
		const bound = { ...fill, agentId: input.agentId, transcript };
		return { value: { ...value, tidyFills: value.tidyFills.map((f) => (f === fill ? bound : f)) }, result: bound };
	}) : null;
	// Every subagent of katy's session gets the command rules, named or not.
	if (!record) return { event: "agent-brief", agent: null, printed: JSON.stringify({ hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: `${unnamedBriefText(effort, tidy)}${filled ? ` ${fillBrief(filled.blocked)}` : ""}` } }), why: filled ? "tidy-fill" : "unheld" };
	// A resumed subagent whose earlier name another holds or works under: no name, and told not to use or free that one.
	if ("elsewhere" in record) return { event: "agent-brief", agent: null, printed: JSON.stringify({ hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: elsewhereBriefText(record.elsewhere, effort, tidy) } }), why: "name-elsewhere" };
	if (record.worktree) placeFromBrief(hero, input.agentId, record.agent, record.worktree);
	return { event: "agent-brief", agent: record.agent, printed: JSON.stringify({ hookSpecificOutput: { hookEventName: "SubagentStart", additionalContext: agentBriefText(record.agent, input.session, record.description, effort, tidy, alike) } }) };
}

/**
 * Gives `name`, bound to the subagent `agentId`, the worktree its brief gave it (`Your worktree: <path>`), as
 * `katy:agent <name> --worktree` would; null when it isn't placed there. `place` (assign) runs many git calls, so not
 * under started.json's lock, which goes stale by age after a few seconds; assign reads again who works where. Under the
 * lock after, only the cheap check that the name is still this subagent's: if not (it finished, or its hold was dropped
 * meanwhile), the placement just made is undone. A name that works somewhere already is left where it is.
 */
export function placeFromBrief(hero: Hero, agentId: string, name: string, worktree: string, place: (hero: Hero, name: string, worktree: string) => Assignment = assign): Assignment | null {
	if (assignments(hero).some((a) => a.agent === name)) return null;
	let made: Assignment;
	try {
		made = place(hero, name, worktree);
	} catch {
		// Not a work tree (yet), another agent's, or its name works elsewhere: the subagent registers it itself.
		return null;
	}
	const still = withStarted(hero, (value) => ({ result: value.started.some((r) => r.agentId === agentId && r.agent === name) }));
	if (still) return made;
	const now = assignments(hero).find((a) => a.agent === name && a.path === made.path);
	try {
		if (now) unplace(hero, now);
	} catch { /* an agents file katy can't read: left as it is */ }
	return null;
}

/**
 * Claude Code's SubagentStop: releases the name bound to the subagent's `agent_id` (else to its Agent call, read from
 * Claude Code's meta file): its hold and any worktree `katy:agent` gave it. Whatever session katy's claim names now:
 * only katy's session ever made a hold, and one left after a takeover would stay busy. Prints nothing: a SubagentStop's
 * output would keep the subagent running. `opts.beforeRelease` runs between its two locks (a test's seam). A subagent
 * that stops with background work of its own still running (ownBackgroundWork) is waiting, not done: its hold and
 * worktree stay, and `waiting` says on what (katy-rpc 1.27.5); one that stops with none has any wait dropped.
 */
export async function agentStop(hero: Hero, channel: KatyChannel, input: AgentHookInput, opts: { windDown?: boolean; beforeRelease?: () => unknown } = {}): Promise<{ event: "agent-stop"; agent: string | null; printed: null; released?: string | null; why?: string; reported?: string | null; safe?: string; waiting?: { what: string; since: string } }> {
	if (!input.agentId) return { event: "agent-stop", agent: null, printed: null, why: "no-agent" };
	const tool = subagentMeta(input.agentTranscript)?.toolUseId ?? null;
	// Background work of its own still runs (katy-rpc 1.27.5): its name stays held, waiting, not released; it resumes
	// when that work ends. Decided first, under the lock and before any prune can drop the hold or its worktree. In Stop
	// its report waits too (the wind-down sees it still running), and a Tidy fill it runs stays its.
	const own = ownBackgroundWork(input);
	if (own.length) {
		const wait = waitAtStop(hero, { agentId: input.agentId, tool, transcript: input.agentTranscript }, waitWhat(own));
		if (wait) return { event: "agent-stop", agent: wait.agent, printed: null, waiting: { what: wait.what, since: wait.since } };
	}
	// Bound to this agent, else (its SubagentStart was missed) the hold of its Agent call, bound now so the release
	// remembers it for a resume. This relies on SubagentStop running before Claude Code marks the meta file `finished`
	// (as 2.1.x does): marked first, withStarted's prune drops the hold as finished before this sees it. So a hold this
	// call's prune freed (in `past`, its name in `freed`) is still this subagent's: withStarted has dropped its hold and
	// taken it off its worktree already, so nothing is released by name after (a parallel agent-start or agent-brief may
	// take the freed name meanwhile, and its hold and worktree are its own). One an earlier call pruned was taken off then.
	let pruned = false as boolean;
	const held = withStarted<StartedRecord | null>(hero, (value, now, freed) => {
		const bound = value.started.find((r) => r.agentId === input.agentId);
		if (bound) return { result: bound };
		const past = value.past.findLast((p) => p.agentId === input.agentId);
		if (past && freed.has(past.agent)) {
			pruned = true;
			return { result: { ...past, session: "", tool: null, since: past.at } };
		}
		const hold = tool ? value.started.find((r) => r.tool === tool && !r.agentId) : undefined;
		if (!hold) return { result: null };
		const taken = { ...hold, agentId: input.agentId };
		return { value: { ...value, started: value.started.map((r) => (r === hold ? taken : r)) }, result: taken };
	});
	// A Tidy fill's subagent stopping frees its slot (katy-rpc 1.26.57). After the call above, whose prune is its own.
	withStarted(hero, (value) => {
		const left = value.tidyFills.filter((f) => f.agentId !== input.agentId && !(tool && f.tool === tool));
		return left.length === value.tidyFills.length ? { result: null } : { value: { ...value, tidyFills: left }, result: null };
	});
	if (!held) return { event: "agent-stop", agent: null, printed: null, why: "unheld" };
	// Nothing of its own runs: any wait it had ends with it.
	dropWaits(hero, (w) => w.agent === held.agent && (w.agentId === null || w.agentId === input.agentId));
	// A hold this call's prune freed has no name left to release (see above): it winds down all the same.
	const gone = { event: "agent-stop" as const, agent: held.agent, printed: null, released: null, why: "pruned" };
	// Released by this agent's id, in a second lock: if Claude Code marked the meta file finished meanwhile, that lock's
	// prune has dropped the hold (and taken it off its worktree), and a parallel agent-start or agent-brief may hold the
	// name again for a new call. Its hold and worktree are its own, so nothing is released by name: "pruned" then. The
	// worktree is read before the hold is dropped: while this agent holds the name nobody else is placed under it, so a
	// worktree read then is this agent's if the hold is still there; read after, the freed name may be a new call's.
	const releaseMine = async (): Promise<Assignment | null | "pruned"> => {
		await opts.beforeRelease?.();
		const w = assignments(hero).find((a) => a.agent === held.agent) ?? null;
		if (!unhold(hero, (r) => r.agentId === input.agentId)) return "pruned";
		if (w) unplace(hero, w);
		return w;
	};
	// Outside Stop (or once Safe to switch is posted) a stop owes the wind-down nothing: read the log without its lock,
	// as windDownStep does, and take the lock, and read the transcript, only when a report is owed.
	if (!opts.windDown || !(await channel.events().then(reportOwed, () => false))) {
		if (pruned) return gone;
		const w = await releaseMine();
		if (w === "pruned") return gone;
		return { event: "agent-stop", agent: held.agent, printed: null, released: w?.path ?? null };
	}
	// Stop winds down (lib/katy/winddown.ts): the subagent's report goes in the Winding down thread while its name is
	// still held, so no step (another subagent's stop, the rpc clock) can post Safe to switch before it; then the name is
	// released (unless the prune freed it already), and once none runs, Safe to switch. Never fails the hook.
	let reported: string | null = null;
	try {
		const words = input.lastReply ?? lastWords(transcriptEntries(input.agentTranscript));
		reported = await windDownReport(hero, channel, held.agent, words ? chatText(words, secretsOf(hero)) : null);
	} catch { /* the name is released all the same */ }
	const w = pruned ? "pruned" : await releaseMine();
	let safe: string | undefined;
	try {
		safe = (await windDownStep(hero, channel)).safe;
	} catch { /* the rpc clock posts it on its next tick */ }
	const tail = { ...(reported ? { reported } : {}), ...(safe ? { safe } : {}) };
	if (w === "pruned") return { ...gone, ...tail };
	return { event: "agent-stop", agent: held.agent, printed: null, released: w?.path ?? null, ...tail };
}

// ---- what katy's own session alone runs, never a subagent

/**
 * The commands katy's subagents should not run: `approval-recommend` (katy's advice on a card is katy's own) and
 * `katy:wait` and `katy:inbox` (they hand over katy's inbound and mark it heard, approval requests included).
 */
export const KATY_ONLY = ["approval-recommend", "wait", "inbox"] as const;

/**
 * The one `if` that limits katy-only's PreToolUse Bash entry to calls naming a katy command (all three are `katy:<name>`
 * with arguments), so one hook spawns for them, and for no other Bash call; the hook tells the three apart itself. One
 * entry, not one per command: a harness that ignores `if` spawns it once per Bash call, never three times.
 */
export const KATY_ONLY_IF = "Bash(*katy:* *)";

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

const KATY_ACTION = /^katy:[a-z][\w-]*$/;
const NOSEDIVE_WORD = /(^|\/)nosedive(@[\w.-]+)?$/;

/**
 * What joins a katy action (`katy:<action>` after a nosedive word) to anything else in one Bash call (a heredoc, `&&`,
 * `||`, `;`, a pipe, a second line, a substitution, a subshell, a trailing `&`), or null: no katy action, or a plain one.
 * It reads the shell's quoting, so `&&` or `;` inside a quoted argument is text, and skips a heredoc's body.
 */
export function katyChain(command: string): string | null {
	const segments: string[][] = [[]];
	const joins: string[] = [];
	const flags: string[] = [];
	const heredocs: { delim: string; strip: boolean }[] = [];
	let word: string | null = null;
	const add = (text: string) => { word = (word ?? "") + text; };
	const end = () => { if (word !== null) segments[segments.length - 1]!.push(word); word = null; };
	const split = (what: string | null) => { end(); if (what) joins.push(what); segments.push([]); };
	let i = 0;
	while (i < command.length) {
		const c = command[i]!;
		const next = command[i + 1];
		if (c === "'") {
			const close = command.indexOf("'", i + 1);
			add(command.slice(i + 1, close < 0 ? command.length : close));
			i = close < 0 ? command.length : close + 1;
		} else if (c === '"') {
			let j = i + 1;
			let text = "";
			for (; j < command.length && command[j] !== '"'; j++) {
				if (command[j] === "\\" && j + 1 < command.length) text += command[++j];
				else {
					if (command[j] === "`" || (command[j] === "$" && command[j + 1] === "(")) flags.push("a command substitution");
					text += command[j];
				}
			}
			add(text);
			i = j + 1;
		} else if (c === "\\") {
			if (next !== "\n" && next !== undefined) add(next);
			i += 2;
		} else if (c === " " || c === "\t") {
			end();
			i++;
		} else if (c === "#" && word === null) {
			while (i < command.length && command[i] !== "\n") i++;
		} else if (c === "\n") {
			split("a second command on a new line");
			i++;
			for (const doc of heredocs.splice(0)) {
				while (i < command.length) {
					const eol = command.indexOf("\n", i);
					const line = command.slice(i, eol < 0 ? command.length : eol);
					i = eol < 0 ? command.length : eol + 1;
					if ((doc.strip ? line.replace(/^\t+/, "") : line) === doc.delim) break;
				}
			}
		} else if (c === ";") {
			split("`;`");
			i++;
		} else if (c === "&" && next === "&") {
			split("`&&`");
			i += 2;
		} else if (c === "&" && (next === ">" || /[<>]$/.test(word ?? ""))) {
			add(c);
			i++;
		} else if (c === "&") {
			flags.push("a trailing `&`");
			split(null);
			i++;
		} else if (c === "|") {
			split(next === "|" ? "`||`" : "a pipe `|`");
			i += next === "|" || next === "&" ? 2 : 1;
		} else if (c === "<" && next === "<" && command[i + 2] === "<") {
			flags.push("a here-string `<<<`");
			add("<<<");
			i += 3;
		} else if (c === "<" && next === "<") {
			end();
			i += 2;
			const strip = command[i] === "-";
			if (strip) i++;
			while (command[i] === " " || command[i] === "\t") i++;
			const start = i;
			while (i < command.length && !/[\s;&|<>()]/.test(command[i]!)) i++;
			heredocs.push({ delim: command.slice(start, i).replace(/['"\\]/g, ""), strip });
			flags.push("a heredoc");
		} else if (c === "`" || (c === "$" && next === "(")) {
			flags.push("a command substitution");
			split(null);
			i += c === "`" ? 1 : 2;
		} else if (c === "(" || c === ")") {
			if (c === "(") flags.push("a subshell");
			split(null);
			i++;
		} else {
			add(c);
			i++;
		}
	}
	end();
	const filled = segments.filter((words) => words.length > 0);
	const katy = filled.some((words) => words.some((w, at) => KATY_ACTION.test(w) && words.slice(0, at).some((before) => NOSEDIVE_WORD.test(before))));
	if (!katy) return null;
	if (flags.length) return flags[0]!;
	return filled.length > 1 ? joins[0] ?? "a second command" : null;
}

/** Why katy-only refuses a chained katy command: read by the agent that ran it, not by the pilot. */
export function chainReason(what: string): string {
	return `run a katy command on its own, never chained with anything else (this one has ${what}): the pilot's allow rules match only a plain katy command, so a chained one stops for their approval. Write the text with your file-write tool (Write) to .nosedive/local/katy/drafts/say.md in the hero, then run the katy command alone in a Bash call of its own, such as \`npx -y nosedive@dev katy:say <session> --text-file say.md\` (the same action and nosedive command you ran: ask, propose and close read --text-file too); any other step gets its own Bash call (a wait: the harness's background option, not \`&\`).`;
}

/**
 * Claude Code's PreToolUse on Bash, for the calls `KATY_ONLY_IF` matches. Claude Code's input carries `agent_id` only for
 * a subagent's call, and a subagent shares its parent's session id, so a command's own session check can't tell katy from
 * its subagent: this hook can, for a call whose text names the command. A subagent's `approval-recommend` is denied in
 * any session; its `katy:wait` or `katy:inbox` in katy's own session (the one katy's claim names). Each
 * `approval-recommend` it sees leaves a mark on the cards it names (`markRecommend`), the session's own or the
 * subagent's, so the card says who recommended: `katy` only on the session's own mark. Any session's katy command
 * chained with anything else (`katyChain`) is denied too, with `chainReason` telling the agent how to send it plainly.
 *
 * A guard against an honest subagent's mistake, not a boundary: it reads the command's text, so quoting, a script,
 * `katy:rpc`'s stdin or a write to katy's files gets around it (and such a recommendation is marked `unverified`).
 */
export async function katyOnly(channel: KatyChannel, input: PermissionHookInput): Promise<{ event: "katy-only"; denied: string | null; marked: string[]; printed: string | null }> {
	const command = input.tool === "Bash" && typeof input.input.command === "string" ? input.input.command : "";
	const none = (marked: string[] = []) => ({ event: "katy-only" as const, denied: null, marked, printed: null });
	const deny = (denied: string, reason: string, marked: string[] = []) => ({ event: "katy-only" as const, denied, marked, printed: preToolUse({ permissionDecision: "deny", permissionDecisionReason: `katy: ${reason}` }) });
	if (!command) return none();
	const chained = katyChain(command);
	if (/approval-recommend\b/.test(command)) {
		// katy's own chained call never runs, so it leaves no mark a later call could be credited with.
		if (chained && !input.agentId) return deny("chained", chainReason(chained));
		const ids = command.match(UUIDS) ?? [];
		const marked = input.session ? markRecommend(channel.dir, ids, { session: input.session, agentId: input.agentId ?? null }) : [];
		if (input.agentId) return deny("approval-recommend", "only katy's own session recommends on an approval card, never a subagent. Tell katy what you know in your report instead.", marked);
		return none(marked);
	}
	if (chained) return deny("chained", chainReason(chained));
	if (!input.agentId) return none();
	const waits = /\bkaty:(wait|inbox)\b/.exec(command);
	if (waits && input.session && (await channel.claim())?.session === input.session) return deny(waits[1]!, `katy:${waits[1]} hands over katy's own inbound (the pilot's messages, approval requests) and marks it heard: only katy's own session runs it, never a subagent.`);
	return none();
}

// ---- approvals: a prompt the harness is about to raise, routed to the pilot's brij page (goal brij-approve-hook)

/** What a permission hook reads from Claude Code's PermissionRequest JSON. */
export type PermissionHookInput = { event: string; session: string | null; tool: string | null; input: Record<string, unknown>; cwd: string | null; agentId: string | null; agentType: string | null; mode: string | null };

export function permissionHookInput(text: string): PermissionHookInput {
	try {
		const value = JSON.parse(text) as Record<string, unknown>;
		const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
		return {
			event: s(value.hook_event_name) ?? "PermissionRequest",
			session: s(value.session_id) ?? s(value.sessionId) ?? s(value.session),
			tool: s(value.tool_name),
			input: value.tool_input && typeof value.tool_input === "object" && !Array.isArray(value.tool_input) ? value.tool_input as Record<string, unknown> : {},
			cwd: s(value.cwd),
			agentId: s(value.agent_id),
			agentType: s(value.agent_type),
			mode: s(value.permission_mode),
		};
	} catch {
		return { event: "PermissionRequest", session: null, tool: null, input: {}, cwd: null, agentId: null, agentType: null, mode: null };
	}
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
/** The most a card shows of what runs: a longer call isn't carded (the pilot must see all of it), and the harness prompts. */
export const MAX_COMMAND = 8000;

/** What a call does, for the card: its line ("run `git push origin main`") and what runs in full (the command, else the input as JSON). */
export function describeCall(tool: string, input: Record<string, unknown>, cwd: string, scrub: (text: string) => string = (text) => text): { summary: string; command: string } {
	const str = (name: string) => (typeof input[name] === "string" ? input[name] as string : "");
	const rel = (path: string) => (path && cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path);
	const json = JSON.stringify(input, null, 2);
	// Scrubbed before it is clipped: a credential cut in two by the clip would slip past the scrubber into the summary,
	// which brij shows on the card and in its desktop notification.
	if (tool === "Bash" && str("command")) return { summary: `run \`${clip(oneLine(scrub(str("command"))), 160)}\``, command: str("command") };
	if ((tool === "Edit" || tool === "MultiEdit") && str("file_path")) return { summary: `edit ${rel(str("file_path"))}`, command: json };
	if (tool === "Write" && str("file_path")) return { summary: `write ${rel(str("file_path"))}`, command: json };
	if (tool === "NotebookEdit" && str("notebook_path")) return { summary: `edit ${rel(str("notebook_path"))}`, command: json };
	if (tool === "Read" && str("file_path")) return { summary: `read ${rel(str("file_path"))}`, command: json };
	if (tool === "WebFetch" && str("url")) return { summary: `fetch ${clip(scrub(str("url")), 160)}`, command: json };
	const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
	if (mcp) return { summary: `use ${mcp[2]} on ${mcp[1]}`, command: json };
	return { summary: `use ${tool}`, command: json };
}

const permissionAnswer = (behavior: "allow" | "deny", message?: string) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior, ...(message ? { message } : {}) } } });
const clock = (iso: string) => iso.slice(11, 16);

export type PermissionResult = { event: "permission"; decision: "allow" | "deny" | null; printed: string | null; approval?: string; askRule?: string | null; grade?: Grade | null; why?: string; kept?: string };

/** Text safe on one card line: no control characters or newlines (a line a caller wrote can't pose as another). */
const plain = (text: string) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * The card a permission hook in this process is waiting on, so the CLI entry's signal handler (`abandonWaitingCard`) can
 * expire it when the harness or the terminal answers first and stops the hook. Library code installs no signal handler.
 */
let waiting: { dir: string; id: string } | null = null;

/** Expires the card this process's permission hook is waiting on, if any (the harness answered first). Never throws. */
export function abandonWaitingCard(): void {
	const card = waiting;
	waiting = null;
	if (!card) return;
	try {
		expireApproval(card.dir, card.id, Date.now(), "harness");
	} catch { /* the card expires by itself */ }
}

/**
 * Claude Code's PermissionRequest (matcher `*`): the harness is about to prompt the pilot for a call. While brij is
 * qualified (`qualifiedApp`: running, its katy:rpc holding its slot, a page open), katy records an approval card for it
 * (who asks by `asker`, what, the ask rule it looks like, its grade), brij shows it, and the hook waits for the pilot's
 * Allow or Deny there (up to the pilot's `Approve wait`, default 5 min, at most 500 s) and answers it. Only a decision
 * signed by the brij rpc whose key the hook read when it made the card, over this card's own id, expiry and digest (from
 * this hook's stdin), counts: a grade is an advisory label and never allows a card. No answer in time (katy-rpc
 * 1.28.19): it answers deny, telling the agent to stop at a safe point and report, and keeps the ask as a Decide for the
 * pilot (lib/katy/approval-retry.ts), never leaving it on a terminal prompt no one watches. No brij, no presence, brij
 * gone meanwhile or any failure: it prints nothing, and the harness's own prompt, open alongside the card all along, is
 * the only place to answer. A router, not a boundary (README, "Approvals").
 */
export async function permission(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: PermissionHookInput, opts: { config?: ApproveConfig; app?: { app: string; pub: string } | null; pollMs?: number; now?: () => number; sleep?: (ms: number) => Promise<void>; onCard?: (card: ApprovalCard) => void } = {}): Promise<PermissionResult> {
	const silent = (why: string, extra: Partial<PermissionResult> = {}): PermissionResult => ({ event: "permission", decision: null, printed: null, why, ...extra });
	if (!input.tool) return silent("no-tool");
	const app = opts.app !== undefined ? opts.app : qualifiedApp(hero.local, channel.dir);
	if (!app) return silent("no-app");
	try {
		await channel.pilotPresence();
	} catch {
		return silent("no-presence");
	}
	let card: ApprovalCard;
	try {
		card = await requestCard(hero, channel, env, input, { ...(opts.config ? { config: opts.config } : {}), ...(opts.now ? { now: opts.now() } : {}), trusted: true, appKey: app.pub });
	} catch (error) {
		return silent(`no-card: ${(error as Error).message}`);
	}
	opts.onCard?.(card);
	waiting = { dir: channel.dir, id: card.id };
	let done: ApprovalCard | null;
	try {
		// What the hook made (`card`, in memory) is what a decision must be signed over: never the card file's id, expiry or digest.
		done = await waitApproval(channel.dir, { id: card.id, expiresAt: card.expiresAt, digest: card.digest, pub: app.pub }, {
			alive: () => qualifiedApp(hero.local, channel.dir)?.pub === app.pub,
			...(opts.pollMs ? { pollMs: opts.pollMs } : {}), ...(opts.now ? { now: opts.now } : {}), ...(opts.sleep ? { sleep: opts.sleep } : {}),
		}).catch(() => null);
	} finally {
		waiting = null;
	}
	const base = { approval: card.id, askRule: card.askRule, grade: card.grade };
	// Only the pilot's own decision allows (recorded by brij's approval-decide); a grade never does.
	if (done?.state === "allow") return { event: "permission", decision: "allow", printed: permissionAnswer("allow"), ...base };
	if (done?.state === "deny") return { event: "permission", decision: "deny", printed: permissionAnswer("deny", `The pilot denied this in ${app.app}${done.decidedAt ? ` at ${clock(done.decidedAt)} UTC` : ""}. Don't retry it: stop that work and ask them what they want instead.`), ...base };
	// katy-rpc 1.28.19: a card that ran out of time unanswered never falls back to the terminal, which no one watches
	// while the pilot is away: the agent is denied, told to stop at a safe point and report, and the ask is kept as a
	// Decide for the pilot (lib/katy/approval-retry.ts). Any other end (the harness answered, brij went) is as before.
	// Ran out by the hook's own clock too, whatever the card file says then (edited, gone, unreadable): no verified
	// decision came by the deadline, so it is a timeout, kept from the card the hook holds.
	const pastDeadline = (opts.now?.() ?? Date.now()) >= Date.parse(card.expiresAt);
	if ((done?.state === "expired" && done.by === "timeout") || pastDeadline) {
		// The call is the hook's own (`card`); the recommendation is the last the card file carried, made while it waited.
		const advice = done && done.id === card.id && done.recommendation ? { recommendation: done.recommendation, reason: done.reason ?? null, rule: done.rule ?? null, recommendedAt: done.recommendedAt ?? null, recommendedBy: done.recommendedBy ?? null } : {};
		// The cwd is scrubbed as the command was (chatText, with the hero's known secrets) before the Decide, its record and
		// the pick keep it; the card's digest stays the card's own.
		const cwd = chatText(card.cwd, secretsOf(hero));
		const kept = await keepExpiredAsk(channel, { ...card, ...advice, cwd, state: "expired", decidedAt: done?.decidedAt ?? card.expiresAt, by: "timeout" }).catch(() => null);
		const waited = Date.parse(card.expiresAt) - Date.parse(card.at);
		return { event: "permission", decision: "deny", printed: permissionAnswer("deny", expiredMessage(app.app, waited, Boolean(kept))), ...base, why: "timeout", ...(kept ? { kept: kept.question } : {}) };
	}
	return silent(done ? (done.by && done.by !== "timeout" ? done.by : "timeout") : "card-gone", base);
}

/**
 * Records a pending approval card for a call (`approval-request`, the permission hook): who asks (`asker`, from the
 * session, the subagent's `agent_id` and `agent_type`, and the cwd), what (secrets redacted), the pilot's `ask` rule it
 * looks like (`askRuleFor`, from the project's and the user's Claude Code settings; shown), and
 * its grade when the pilot grades (`Risk grade`, `Risk grader`); a card made for brij's key is queued for katy's wait as an
 * `approval-request`, for katy's recommendation (`approval-recommend`). Answers the card. `trusted` is the harness's own hook:
 * only then is who asks read from the JSON given; a plain command's card says "unverified caller", names no agent, feat
 * or dive. No card allows itself. A call longer than `MAX_COMMAND` is refused `too-long`: the card would not show all of it.
 */
export async function requestCard(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: PermissionHookInput, opts: { config?: ApproveConfig; now?: number; trusted?: boolean; appKey?: string | null } = {}): Promise<ApprovalCard> {
	const tool = input.tool ?? "unknown";
	const config = opts.config ?? effectiveApproveConfig(hero);
	const cwd = input.cwd ?? hero.dir;
	const secrets = secretsOf(hero);
	const { summary, command } = describeCall(tool, input.input, cwd, (text) => chatText(text, secrets));
	if (command.length > MAX_COMMAND) throw new KatyError(`This call is over ${MAX_COMMAND} characters: a card wouldn't show all of it, so the harness asks.`, 413, "too-long");
	const askRule = askRuleFor(tool, input.input, askRules(env.CLAUDE_PROJECT_DIR || hero.dir, env));
	let grade: Grade | null = null;
	if (config.grade) {
		const grades = [gradeCall(tool, input.input)];
		// An independent grader that fails counts as high.
		if (config.grader) grades.push(runGrader(config.grader, { tool_name: tool, tool_input: input.input, cwd }, cwd) ?? "high");
		grade = grades.includes("high") ? "high" : grades.includes("mid") ? "mid" : "low";
	}
	const who = asker(hero, await channel.presence(), { cwd, ...(input.session ? { session: input.session } : {}), ...(input.agentId ? { agentId: input.agentId } : {}), ...(input.agentType ? { agentType: input.agentType } : {}) });
	const trusted = opts.trusted === true;
	const description = typeof input.input.description === "string" ? plain(input.input.description) : "";
	// The agent's own words on what it is doing are shown as its own, after katy's own note: never above it.
	// Scrubbed before it is clipped, as the summary is: a secret the clip cuts in two would slip past the scrubber.
	const hint = [askRule ? `Matches your ask rule ${plain(askRule)}.` : "", description ? `The agent says: ${clip(chatText(description, secrets), 200)}` : ""].filter(Boolean).join(" ");
	const card = requestApproval(channel.dir, {
		event: input.event, tool, command: chatText(command, secrets), summary: plain(chatText(summary, secrets)), label: tool, hint,
		grade, askRule, asker: trusted ? who.long : "an unverified caller (katy:approval-request)", askerShort: trusted ? who.name : "an unverified caller", askerKind: trusted ? who.kind : "unverified", agent: trusted ? who.agent : null, cwd, session: input.session, agentId: input.agentId, agentType: input.agentType,
		feat: trusted ? who.feat : null, dive: trusted ? who.dive : null, via: trusted ? "hook" : "command", appKey: opts.appKey ?? null,
	}, { waitMs: config.waitMs, ...(opts.now !== undefined ? { now: opts.now } : {}) });
	// katy-rpc 1.26.48: a card brij can show is queued for katy's next wait too, so katy, which knows what it asked each
	// agent to do, can recommend on it (`approval-recommend`). Best effort: a failure leaves the card as it was made.
	if (card.appKey) {
		await channel.approvalRequest(approvalRequestOf(card)).catch(() => undefined);
	}
	return card;
}

// ---- installing them

export const DEFAULT_NOSEDIVE = "npx -y nosedive@dev";
/** What `katy:hook install` denies the harness's file tools (Edit, Write and the like): the approval cards, the rpc slots and the apps' serve.json. */
export const APPROVAL_DENY = ["Edit(./.nosedive/local/katy/approvals/**)", "Edit(./.nosedive/local/katy/rpc/**)", "Edit(./.nosedive/local/*/serve.json)"];
/** The `ask` rule that makes the harness prompt before `katy:state compact`, the one command that force-pushes. */
export const COMPACT_ASK = "Bash(*katy:state compact*)";

/**
 * The launcher every katy hook command starts with, `node -e "<this>" <command…>`: it reads the hook's JSON from stdin,
 * finds the hero (the nearest directory up with a `.nosedive/config.yaml`) from CLAUDE_PROJECT_DIR (the checkout the
 * harness opened, where nosedive has built the hero's capes), else the JSON's `cwd` when it sits in a hero (the session's
 * own, for a harness that sets no CLAUDE_PROJECT_DIR: an exported NOSEDIVE_HERO naming another hero doesn't win over it),
 * else NOSEDIVE_HERO or its own cwd, and runs `<command…>` there with NOSEDIVE_HERO set, the same JSON on its stdin and its
 * stdout passed through. A feat worktree holds its own `.nosedive/config.yaml`, so a session opened in one finds that
 * worktree, as Claude Code's CLAUDE_PROJECT_DIR does. It always exits 0, whatever happens (no hero, no node module, the
 * command missing or failing), so a harness that runs hooks fail-closed is never blocked by one; a hook's deliberate
 * answer is its stdout, which passes. It runs the command without a shell on POSIX, and on Windows as one command line
 * through the shell (so `npx.cmd` resolves; hookCommand admits only plain words). It needs no shell feature, no
 * environment variable and no cwd: it holds no `$`, backtick, double quote, backslash, `!` or `%`, so sh, bash, zsh,
 * PowerShell and cmd all pass it to node as is.
 */
export const HOOK_LAUNCHER = [
	"process.on('uncaughtException',()=>process.exit(0));",
	"const f=require('fs'),p=require('path'),c=require('child_process'),e=process.env,a=process.argv.slice(1);",
	"let s='';process.stdin.on('error',()=>{});process.stdin.on('data',d=>{s+=d});",
	"process.stdin.on('end',()=>{let j={};try{j=JSON.parse(s)||{}}catch(x){}let h=null;",
	"for(const t of [e.CLAUDE_PROJECT_DIR,j.cwd,e.NOSEDIVE_HERO,process.cwd()]){let d=typeof t=='string'&&t?p.resolve(t):null;",
	"while(d&&h==null){if(f.existsSync(p.join(d,'.nosedive','config.yaml')))h=d;else{const u=p.dirname(d);d=u==d?null:u}}}",
	"if(h==null||a.length==0)process.exit(0);",
	"const o={cwd:h,env:Object.assign({},e,{NOSEDIVE_HERO:h}),stdio:['pipe','inherit','ignore']};",
	"const k=process.platform=='win32'?c.spawn(a.join(' '),Object.assign(o,{shell:true})):c.spawn(a[0],a.slice(1),o);",
	"k.on('error',()=>process.exit(0));k.on('exit',()=>process.exit(0));k.stdin.on('error',()=>{});k.stdin.end(s);",
	"for(const g of ['SIGTERM','SIGINT','SIGHUP'])process.on(g,()=>{k.kill(g);process.exit(0)})});",
].join("");

/** A word hookCommand admits in the nosedive command: nothing a shell (sh, PowerShell or cmd) would read. */
const PLAIN_WORD = /^[\w@:./-]+$/;

/**
 * One katy hook's command: the launcher, then `<nosedive> katy:hook <event>` (the nosedive command split on spaces).
 * Every word of `nosedive` must be plain (letters, digits, `_ @ : . / -`): the harness's shell reads the line, and the
 * launcher runs it through cmd on Windows. Anything else is refused.
 */
export function hookCommand(event: string, nosedive = DEFAULT_NOSEDIVE): string {
	const words = nosedive.trim().split(/\s+/);
	const bad = words.find((word) => !PLAIN_WORD.test(word));
	if (bad !== undefined) throw new KatyError(`--nosedive ${JSON.stringify(nosedive)} holds ${bad ? `the word ${JSON.stringify(bad)}` : "no command"}: each word may hold only letters, digits and _ @ : . / - (a shell would read anything else). Give a plain command, such as "npx -y nosedive@dev" or "nosedive"; katy changed nothing.`, 400, "bad-nosedive");
	return `node -e "${HOOK_LAUNCHER}" ${words.join(" ")} katy:hook ${event}`;
}

/** Whether a hook command is katy's for `kind`, in any form katy:hook install ever wrote: `katy:hook <kind>` as whole words. */
export function isKatyHook(command: string, kind: string): boolean {
	return new RegExp(`katy:hook ${kind.replace(/[-]/g, "\\-")}(?![\\w-])`).test(command);
}

/** An older katy's hook command: shell-specific (an env prefix, a redirect, `|| true`), so it fails under another shell. */
export function isShellSpecificKatyHook(command: string): boolean {
	return /katy:hook /.test(command) && !command.startsWith('node -e "');
}

/**
 * The Claude Code hook entries: each command shell-neutral (see HOOK_LAUNCHER), so it runs the same under Claude Code
 * and under any other harness that runs these settings (GitHub Copilot CLI among them), from any cwd and shell, with
 * CLAUDE_PROJECT_DIR set or not; and it exits 0, so a hero without katy or a pilot sees no error. By event: PreToolUse
 * has two, the Agent call's `agent-start`, and `katy-only` on Bash: one hook, limited by `KATY_ONLY_IF` to the calls
 * naming a katy command, so no other Bash call spawns it (and a harness that ignores `if` spawns it once, not three times).
 */
export function claudeHooks(nosedive = DEFAULT_NOSEDIVE): Record<string, { matcher?: string; hooks: HookEntry[] }[]> {
	const run = (event: string) => hookCommand(event, nosedive);
	return {
		PreCompact: [{ hooks: [{ type: "command", command: run("pre-compact") }] }],
		SessionStart: [{ matcher: "compact", hooks: [{ type: "command", command: run("session-start") }] }],
		UserPromptSubmit: [{ hooks: [{ type: "command", command: run("user-prompt") }] }],
		Stop: [{ hooks: [{ type: "command", command: run("stop") }] }],
		PreToolUse: [
			{ matcher: "Agent|Task", hooks: [{ type: "command", command: run("agent-start") }] },
			{ matcher: "Bash", hooks: [{ type: "command", if: KATY_ONLY_IF, command: run("katy-only") }] },
		],
		SubagentStart: [{ hooks: [{ type: "command", command: run("agent-brief") }] }],
		SubagentStop: [{ hooks: [{ type: "command", command: run("agent-stop") }] }],
		// A timed-out or failed permission hook prints nothing, and the harness prompts as before.
		PermissionRequest: [{ hooks: [{ type: "command", command: run("permission"), timeout: HOOK_TIMEOUT_S }] }],
	};
}

/** The katy:hook steps each Claude Code event runs. */
export const HOOK_STEPS: Record<string, string[]> = { PreCompact: ["pre-compact"], SessionStart: ["session-start"], UserPromptSubmit: ["user-prompt"], Stop: ["stop"], PreToolUse: ["agent-start", "katy-only"], SubagentStart: ["agent-brief"], SubagentStop: ["agent-stop"], PermissionRequest: ["permission"] };

type HookEntry = { type?: string; command?: string; if?: string; timeout?: number };
type Settings = { hooks?: Record<string, { matcher?: string; hooks?: HookEntry[] }[]>; permissions?: { ask?: string[]; deny?: string[] } } & Record<string, unknown>;

/**
 * Adds katy's compaction hooks and the compact `ask` rule to a Claude Code settings file (`.claude/settings.json`, or
 * `settings.local.json` with `local`), keeping everything else; an entry already running `katy:hook <event>` is replaced,
 * so running it again changes nothing. Names the team bridge's own compaction entries it finds, which do the same job.
 */
export function installClaudeHooks(hero: Hero, options: { local?: boolean; nosedive?: string; dir?: string } = {}): { file: string; changed: boolean; added: string[]; others: string[] } {
	const file = join(options.dir ?? hero.dir, ".claude", options.local ? "settings.local.json" : "settings.json");
	let settings: Settings = {};
	if (existsSync(file)) {
		try {
			settings = JSON.parse(readFileSync(file, "utf8")) as Settings;
		} catch {
			throw new Error(`${file} isn't valid JSON: fix it first; katy changed nothing.`);
		}
	}
	const before = JSON.stringify(settings);
	const hooks = { ...(settings.hooks ?? {}) };
	const added: string[] = [];
	const others: string[] = [];
	for (const [event, entries] of Object.entries(claudeHooks(options.nosedive))) {
		const kinds = HOOK_STEPS[event]!;
		// Katy's own entries for this event, in any form an older katy wrote (the shell-specific one too), are replaced in
		// place, where the first of them stood among the event's hooks; an older katy's per-call `katy:hook floor` entry is
		// dropped (it's gone).
		const current = hooks[event] ?? [];
		const katys = (each: { hooks?: HookEntry[] }) => (each.hooks ?? []).some((hook) => [...kinds, "floor"].some((kind) => isKatyHook(hook.command ?? "", kind)));
		const at = current.findIndex(katys);
		const list = current.filter((each) => !katys(each));
		for (const each of list) for (const hook of each.hooks ?? []) if (/bridge --save-state|bridge --onboard|bridge --approve-hook|CONTEXT\.md/.test(hook.command ?? "") && !others.includes(`${event}: ${hook.command}`)) others.push(`${event}: ${hook.command}`);
		hooks[event] = at < 0 ? [...list, ...entries] : [...list.slice(0, at), ...entries, ...list.slice(at)];
		if (!added.includes(event)) added.push(event);
	}
	const ask = [...new Set([...(settings.permissions?.ask ?? []), COMPACT_ASK])];
	const deny = [...new Set([...(settings.permissions?.deny ?? []), ...APPROVAL_DENY])];
	const next: Settings = { ...settings, permissions: { ...(settings.permissions ?? {}), ask, deny }, hooks };
	const changed = JSON.stringify(next) !== before;
	if (changed) {
		// The file's own indentation, tabs or spaces, kept.
		const indent = existsSync(file) ? /\n([ \t]+)\S/.exec(readFileSync(file, "utf8"))?.[1] ?? "\t" : "\t";
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, `${JSON.stringify(next, null, indent)}\n`);
	}
	return { file, changed, added, others };
}
