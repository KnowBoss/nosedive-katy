import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { KatyChannel } from "./channel.ts";
import type { Hero } from "./hero.ts";
import { brainFile } from "./live-state.ts";
import { readStateClaim, saveState, stateConfig } from "./state.ts";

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

/**
 * Before a compaction: saves katy's state (`katy:state save --reason pre-compact`). Silent (`printed: null`) with no
 * pilot known, nothing changed or any failure; a save that committed says so in one line.
 */
export async function preCompact(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv): Promise<{ event: "pre-compact"; saved: boolean; printed: string | null; why?: string }> {
	let config;
	try {
		config = await stateConfig(hero, env);
	} catch {
		return { event: "pre-compact", saved: false, printed: null, why: "no-pilot" };
	}
	try {
		const result = await saveState(hero, channel, config, "pre-compact", { env });
		if (!result.changed) return { event: "pre-compact", saved: false, printed: null, ...(result.error ? { why: result.error } : {}) };
		return { event: "pre-compact", saved: true, printed: `katy: saved its state to ${result.ref} (${result.commit?.slice(0, 8)}${result.pushed ? "" : ", not pushed yet"}) before the compaction.` };
	} catch (error) {
		return { event: "pre-compact", saved: false, printed: null, why: (error as Error).message };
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
export function reminder(session: string, brain: string | null, path: string): string {
	const lines = [
		`Your context was just compacted. You are katy, the pilot's orchestration agent (session ${session}). Before anything else, run \`nosedive katy:onboard --session ${session}\` and do what it says.`,
		"Then open your reply with the items under \"## Open with these\" in BRAIN.md below, one at a time, and remind the pilot of what is under \"## Waiting on the pilot\".",
	];
	if (brain === null) lines.push("", `There is no BRAIN.md at ${path} yet: write it now from what you know.`);
	else lines.push("", `Your live state, ${path}:`, "", brain.replace(/\n*$/, ""));
	return `${lines.join("\n")}\n`;
}

/**
 * After a compaction (Claude Code's SessionStart with matcher `compact`): prints the reminder and BRAIN.md for the
 * session katy's claim names, nothing for any other session or source.
 */
export async function sessionStart(hero: Hero, channel: KatyChannel, env: NodeJS.ProcessEnv, input: { session: string | null; source: string | null }): Promise<{ event: "session-start"; katy: boolean; printed: string | null }> {
	if (!input.session || (input.source !== null && input.source !== "compact")) return { event: "session-start", katy: false, printed: null };
	const held = await claimedSession(hero, channel, env);
	if (held !== input.session) return { event: "session-start", katy: false, printed: null };
	const path = brainFile(hero);
	const brain = existsSync(path) ? readFileSync(path, "utf8") : null;
	return { event: "session-start", katy: true, printed: reminder(input.session, brain, path) };
}

// ---- installing them

export const DEFAULT_NOSEDIVE = "npx -y nosedive@dev";
/** The `ask` rule that makes the harness prompt before `katy:state compact`, the one command that force-pushes. */
export const COMPACT_ASK = "Bash(*katy:state compact*)";

/** The Claude Code hook entries, each command ending `2>/dev/null || true` so a hero without katy or a pilot sees no error. */
export function claudeHooks(nosedive = DEFAULT_NOSEDIVE) {
	const run = (event: string) => `NOSEDIVE_HERO="$CLAUDE_PROJECT_DIR" ${nosedive} katy:hook ${event} 2>/dev/null || true`;
	return {
		PreCompact: { hooks: [{ type: "command", command: run("pre-compact") }] },
		SessionStart: { matcher: "compact", hooks: [{ type: "command", command: run("session-start") }] },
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
	for (const [event, entry] of Object.entries(claudeHooks(options.nosedive))) {
		const kind = event === "PreCompact" ? "pre-compact" : "session-start";
		const list = (hooks[event] ?? []).filter((each) => !(each.hooks ?? []).some((hook) => (hook.command ?? "").includes(`katy:hook ${kind}`)));
		for (const each of list) for (const hook of each.hooks ?? []) if (/bridge --save-state|bridge --onboard|CONTEXT\.md/.test(hook.command ?? "")) others.push(`${event}: ${hook.command}`);
		hooks[event] = [...list, entry];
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
