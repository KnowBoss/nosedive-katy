import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { KatyChannel, KatyEvent } from "./channel.ts";
import { nosediveHome, type Hero } from "./hero.ts";
import { mintSecret, secretMatches } from "./guard.ts";
import { brainFile } from "./live-state.ts";
import { readStateClaim, redact, saveState, secretsOf, stateConfig } from "./state.ts";

/**
 * Katy's compaction hooks (goal katy-compaction-hooks), harness-agnostic commands a harness runs around a context
 * compaction: `pre-compact` saves katy's state, `session-start` re-onboards the session katy's claim names. Each reads the
 * hook's JSON on stdin (`session_id`, as Claude Code sends it; `session` and `sessionId` too) and never fails the harness.
 */

/** A hook's input: its JSON on stdin, or nothing. */
export function hookInput(text: string): { session: string | null; source: string | null } {
	try {
		const value = JSON.parse(text) as Record<string, unknown>;
		const session = [value.session_id, value.sessionId, value.session].find((each) => typeof each === "string" && each.trim()) as string | undefined;
		const source = [value.source, value.trigger].find((each) => typeof each === "string") as string | undefined;
		return { session: session?.trim() ?? null, source: source ?? null };
	} catch {
		return { session: null, source: null };
	}
}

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

/** What the session katy's claim names is told after a compaction: run onboard first, then what BRAIN.md says. */
export function reminder(session: string, brain: string | null, path: string, last: PreCompactRecord | null = null): string {
	const lines = [
		`Your context was just compacted. You are katy, the pilot's orchestration agent (session ${session}). Before anything else, run \`nosedive katy:onboard --session ${session}\` and do what it says.`,
		"Then open your reply with the items under \"## Open with these\" in BRAIN.md below, one at a time, and remind the pilot of what is under \"## Waiting on the pilot\".",
	];
	if (last && !last.ok) lines.push("", `The pre-compact save failed (${last.at}): ${last.why ?? "no reason given"}. Your state on the pilot's state ref may be behind BRAIN.md: tell the pilot, fix the cause, then run \`nosedive katy:state save\` and check it saved.`);
	else if (last?.offline) lines.push("", `The pre-compact save was kept on this machine only (${last.at}, not pushed: ${last.why}). Run \`nosedive katy:state save\` once the remote is reachable.`);
	if (brain === null) lines.push("", `There is no BRAIN.md at ${path} yet: write it now from what you know.`);
	else lines.push("", `Your live state, ${path}:`, "", brain.replace(/\n*$/, ""));
	return `${lines.join("\n")}\n`;
}

/**
 * After a compaction (Claude Code's SessionStart with matcher `compact`): prints the reminder and BRAIN.md for the
 * session katy's claim names (saying so when the pre-compact save failed or wasn't pushed), nothing for any other session
 * or source.
 */
export async function sessionStart(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: { session: string | null; source: string | null }): Promise<{ event: "session-start"; katy: boolean; printed: string | null }> {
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
	return { event: "session-start", katy: true, printed: reminder(input.session, brain, path, report) };
}

// ---- the session key: katy's session secret, kept in the harness's session environment (goal katy-session-secret)

/**
 * Where the session key of one harness session lives: `~/.nosedive/katy/session-keys/<sha256(session, transcript)>`, a
 * 0600 file in a 0700 folder outside every hero. The slot needs the transcript's path too, which katy never prints, so a
 * process that knows only the session id (a public name: onboard, status and errors print it) can't find it.
 */
function keySlot(env: NodeJS.ProcessEnv, session: string, transcript: string | null): string {
	const name = createHash("sha256").update(`${session}\0${transcript ?? ""}`).digest("hex");
	return join(nosediveHome(env), "katy", "session-keys", name);
}

/** The session's key, or null when its harness never ran session-key for it. */
export function readSessionKey(env: NodeJS.ProcessEnv, session: string, transcript: string | null): string | null {
	try {
		const key = readFileSync(keySlot(env, session, transcript), "utf8").trim();
		// Only a key katy minted (32 random bytes, base64url): anything else in the slot is never exported or trusted.
		return /^[A-Za-z0-9_-]{43}$/.test(key) ? key : null;
	} catch {
		return null;
	}
}

/**
 * Claude Code's SessionStart, every source (startup, resume, clear, compact): makes this session's key once and keeps it,
 * then exports it as `KATY_SECRET` into the harness's session environment (`$CLAUDE_ENV_FILE`), which every later Bash
 * command of the session (and its subagents) gets. Prints nothing, so the key never reaches the transcript. A resumed or
 * compacted session gets the same key back, so its reconnect presents the claim's secret. Without `CLAUDE_ENV_FILE` it
 * only keeps the key (the chat hooks still prove the session with it).
 */
export function sessionKey(env: NodeJS.ProcessEnv, input: { session: string | null; transcript: string | null }): { event: "session-key"; kept: boolean; exported: boolean; printed: null; why?: string } {
	if (!input.session) return { event: "session-key", kept: false, exported: false, printed: null, why: "no-session" };
	try {
		const slot = keySlot(env, input.session, input.transcript);
		mkdirSync(dirname(slot), { recursive: true, mode: 0o700 });
		chmodSync(dirname(slot), 0o700);
		let key = readSessionKey(env, input.session, input.transcript);
		if (!key) {
			try {
				writeFileSync(slot, `${mintSecret()}\n`, { mode: 0o600, flag: "wx" });
			} catch { /* another hook of this session made it first: read theirs */ }
			key = readSessionKey(env, input.session, input.transcript);
			if (!key) throw new Error("the session key slot holds something katy didn't mint: nothing exported");
		}
		const file = env.CLAUDE_ENV_FILE;
		if (!file) return { event: "session-key", kept: true, exported: false, printed: null, why: "no-env-file" };
		const line = `export KATY_SECRET='${key}'`;
		const had = existsSync(file) && readFileSync(file, "utf8").split("\n").includes(line);
		if (!had) appendFileSync(file, `${line}\n`, { mode: 0o600 });
		return { event: "session-key", kept: true, exported: true, printed: null };
	} catch (error) {
		return { event: "session-key", kept: false, exported: false, printed: null, why: (error as Error).message };
	}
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

/**
 * Credential shapes a pasted prompt or an echoed reply may carry, each value replaced by `<redacted>` before anything is
 * written: API keys and tokens by their prefixes, JWTs, Authorization and Bearer values, `password=` style pairs and PEM
 * private-key blocks.
 */
export function redactCredentials(text: string): string {
	return text
		.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, "<redacted private key>")
		.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{36})\b/g, "<redacted>")
		.replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, "<redacted>")
		.replace(/(\bauthorization\s*[:=]\s*)(?:(bearer|basic|token|bot)\s+)?[^\s"'`,;]+/gi, (_all, lead: string, scheme?: string) => `${lead}${scheme ? `${scheme} ` : ""}<redacted>`)
		.replace(/(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1<redacted>")
		.replace(/(\b(?:password|passwd|pwd|passphrase|secret|client[_-]?secret|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|token|auth[_-]?token)\b["']?\s*[:=]\s*["']?)[^\s"'`,;&]+/gi, "$1<redacted>");
}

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

const hash = (...parts: string[]) => createHash("sha256").update(parts.join("\u0000")).digest("hex");
/** The key prefix of one session's chat prompts, so its Stop hook finds the turn's prompt. */
const promptPrefix = (session: string) => `chat-p:${hash(session).slice(0, 12)}:`;

/** Katy's claim when the hook's session holds it in chat mode, else why not. */
async function chatClaim(channel: KatyChannel, input: ChatHookInput, env: NodeJS.ProcessEnv): Promise<{ ok: true } | { ok: false; why: string }> {
	const session = input.session;
	if (!session) return { ok: false, why: "no-session" };
	const claim = await channel.claim();
	if (!claim) return { ok: false, why: "no-claim" };
	if (claim.session !== session) return { ok: false, why: "not-katy" };
	// The harness proves the session: its session key (kept by session-key for this session and transcript) is the claim's
	// secret. A claim made before secrets is taken on the session alone, until katy reconnects.
	if (claim.secretHash && !secretMatches(claim, readSessionKey(env, session, input.transcript) ?? undefined)) return { ok: false, why: "no-session-key" };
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
 * Claude Code's UserPromptSubmit: records the prompt as the pilot's message (`via: chat`, heard), only for the session
 * katy's claim names and only in chat mode. Keyed by the session, the prompt's hash and the transcript entry before it,
 * so a replayed hook stores nothing new. Silent and writing nothing otherwise.
 */
export async function userPrompt(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: ChatHookInput): Promise<{ event: "user-prompt"; recorded: boolean; printed: null; id?: string; thread?: string; why?: string }> {
	const held = await chatClaim(channel, input, env);
	if (!held.ok) return { event: "user-prompt", recorded: false, printed: null, why: held.why };
	if (!input.prompt?.trim()) return { event: "user-prompt", recorded: false, printed: null, why: "no-prompt" };
	const session = input.session!;
	const entries = transcriptEntries(input.transcript);
	// The entry before this prompt: the transcript may or may not hold the prompt itself yet.
	let last = entries.length - 1;
	if (last >= 0 && isPrompt(entries[last]!) && entryText(entries[last]!) === input.prompt.trim()) last--;
	const anchor = (last >= 0 ? entries[last]!.uuid ?? entries[last]!.timestamp : undefined) ?? "start";
	const key = `${promptPrefix(session)}${hash(input.prompt, anchor).slice(0, 40)}`;
	const text = chatText(input.prompt, secretsOf(hero));
	const result = await channel.chatMessage(session, text, await pilotName(hero, env), key);
	return { event: "user-prompt", recorded: !result.duplicate, printed: null, id: result.id, thread: result.thread };
}

/**
 * Claude Code's Stop: records katy's final reply of the turn (the last assistant text after the turn's prompt), answering
 * the turn's pilot message, only for the session katy's claim names in chat mode. Keyed by the reply's transcript uuid
 * (else its hash), so a replayed hook stores nothing new.
 */
export async function stop(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: ChatHookInput): Promise<{ event: "stop"; recorded: boolean; printed: null; id?: string; thread?: string; why?: string }> {
	const held = await chatClaim(channel, input, env);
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

// ---- installing them

export const DEFAULT_NOSEDIVE = "npx -y nosedive@dev";
/** The `ask` rule that makes the harness prompt before `katy:state compact`, the one command that force-pushes. */
export const COMPACT_ASK = "Bash(*katy:state compact*)";

/** The Claude Code hook entries, each command ending `2>/dev/null || true` so a hero without katy or a pilot sees no error. */
export function claudeHooks(nosedive = DEFAULT_NOSEDIVE) {
	const run = (event: string) => `NOSEDIVE_HERO="$CLAUDE_PROJECT_DIR" ${nosedive} katy:hook ${event} 2>/dev/null || true`;
	return {
		PreCompact: [{ hooks: [{ type: "command", command: run("pre-compact") }] }],
		// session-key on every start (startup, resume, clear, compact), silent; session-start's reminder after a compaction.
		SessionStart: [{ hooks: [{ type: "command", command: run("session-key") }] }, { matcher: "compact", hooks: [{ type: "command", command: run("session-start") }] }],
		UserPromptSubmit: [{ hooks: [{ type: "command", command: run("user-prompt") }] }],
		Stop: [{ hooks: [{ type: "command", command: run("stop") }] }],
	};
}

type Settings = { hooks?: Record<string, { matcher?: string; hooks?: { type?: string; command?: string }[] }[]>; permissions?: { ask?: string[] } } & Record<string, unknown>;

/**
 * Adds katy's compaction hooks and the compact `ask` rule to a Claude Code settings file (`.claude/settings.json`, or
 * `settings.local.json` with `local`), keeping everything else; an entry already running `katy:hook <event>` is replaced,
 * so running it again changes nothing. Names the team bridge's own compaction entries it finds, which do the same job.
 */
export function installClaudeHooks(hero: Hero, options: { local?: boolean; nosedive?: string } = {}): { file: string; changed: boolean; added: string[]; others: string[] } {
	const file = join(hero.dir, ".claude", options.local ? "settings.local.json" : "settings.json");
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
		const kinds = ({ PreCompact: ["pre-compact"], SessionStart: ["session-key", "session-start"], UserPromptSubmit: ["user-prompt"], Stop: ["stop"] } as Record<string, string[]>)[event]!;
		const list = (hooks[event] ?? []).filter((each) => !(each.hooks ?? []).some((hook) => kinds.some((kind) => (hook.command ?? "").includes(`katy:hook ${kind}`))));
		for (const each of list) for (const hook of each.hooks ?? []) if (/bridge --save-state|bridge --onboard|CONTEXT\.md/.test(hook.command ?? "")) others.push(`${event}: ${hook.command}`);
		hooks[event] = [...list, ...entries];
		added.push(event);
	}
	const ask = [...new Set([...(settings.permissions?.ask ?? []), COMPACT_ASK])];
	const next: Settings = { ...settings, permissions: { ...(settings.permissions ?? {}), ask }, hooks };
	const changed = JSON.stringify(next) !== before;
	if (changed) {
		// The file's own indentation, tabs or spaces, kept.
		const indent = existsSync(file) ? /\n([ \t]+)\S/.exec(readFileSync(file, "utf8"))?.[1] ?? "\t" : "\t";
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, `${JSON.stringify(next, null, indent)}\n`);
	}
	return { file, changed, added, others };
}
