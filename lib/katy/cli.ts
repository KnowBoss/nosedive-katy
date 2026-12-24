import { constants } from "node:fs";
import { type FileHandle, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { Args, Ctx } from "nosedive-core";
import { learnPins } from "./canonical-kind.ts";
import { learnCore } from "./subjects.ts";
import { KatyError, MAX_TEXT } from "./channel.ts";
import { findHero, type Hero } from "./hero.ts";
import { failure, runCommand } from "./commands.ts";
import { serveRpc } from "./rpc.ts";
import { writerFromEnv } from "./guard.ts";
import { abandonWaitingCard } from "./hooks.ts";
import { perfReport, perfTable } from "./perf.ts";

/**
 * Runs one katy command for `nosedive katy:<name>` and prints its answer as one line of JSON. A failure prints
 * `{"ok":false,...}` on stdout too, so a harness reads one shape, then throws so nosedive exits 1.
 */
/** A failure already printed as JSON: nosedive only turns it into exit code 1. */
export class KatyFailed extends Error {}

/** The parameter a `--text-file` usage fills: say's, propose's and handoff's text, ask's question, close's finding. */
export type TextInto = "text" | "question" | "finding";

/**
 * `table`: the command's answer has a `markdown` view for a person at a shell (katy:worktrees --audit), printed in place
 * of the JSON unless `--json` is given, which prints the JSON without `markdown`. A failure prints its JSON either way.
 */
export async function cli(name: string, args: Args, ctx: Ctx, textInto?: TextInto, opts: { table?: boolean } = {}): Promise<void> {
	// Katy's kinds' current pins, as core recorded them for the katy it runs: what a stale effort root is told from.
	learnPins(ctx.capes);
	learnCore(ctx.capes);
	try {
		// `--text-file <path>`: read here, so the command sees only the text, never the path.
		const params = textInto ? await textFromFile(args, ctx, textInto, name) : (args as Record<string, unknown>);
		// Who runs it: katy's session (KATY_SESSION) or an app's process (KATY_TOKEN); conversation writes from neither are refused while katy is claimed.
		const result = await runCommand(name, params, { cwd: ctx.cwd, writer: writerFromEnv(process.env) });
		if (opts.table && args.json !== true && typeof result.markdown === "string") ctx.out(result.markdown);
		else if (opts.table) {
			// --json: the rows, without the table they make.
			const { markdown: _markdown, ...rest } = result;
			ctx.out(JSON.stringify(rest));
		} else ctx.out(JSON.stringify(result));
	} catch (error) {
		const failed = failure(error);
		ctx.out(JSON.stringify(failed));
		// nosedive sets the exit code from a thrown error: 1, with the message on stderr too.
		throw new KatyFailed(failed.error);
	}
}

/** Where `--text-file` reads from: the hero's own katy drafts, local and gitignored, never a shared temp dir. */
export function draftsDir(hero: Hero): string {
	return join(hero.local, "katy", "drafts");
}

/** What an empty `--text-file` leaves a command with nothing to do: "nothing to <verb>". */
const NOTHING_TO: Record<string, string> = { say: "say", ask: "ask", propose: "propose", close: "close with", handoff: "hand off" };

/** A draft's most bytes: MAX_TEXT characters at up to 4 bytes each, refused before it is read into memory. */
const MAX_DRAFT_BYTES = MAX_TEXT * 4;

/**
 * `--text-file <path>`, or `-` for stdin: the text a long `katy:say`, `katy:ask`, `katy:propose`, `katy:close` finding or
 * `katy:handoff` would otherwise pass as one quoted argument, which a harness can't parse and so asks the pilot to
 * approve. `command` names the command in a refusal. Returns the args with the text under `into`
 * and no `textFile`, so neither the path nor the flag reaches the command or the thread. Trailing line breaks are
 * dropped; the file is only read, never deleted. All refusals are `invalid`, with nothing said:
 * - the file must be in the hero's drafts dir (`.nosedive/local/katy/drafts/`; a relative path is taken from there),
 *   symlinks resolved, so an auto-approved say can't read and post a file the harness's own read rules guard;
 * - it must be a regular file, opened without following a symlink, of at most MAX_DRAFT_BYTES, checked before reading;
 * - it must be readable and not blank.
 */
export async function textFromFile(args: Args, ctx: Ctx, into: TextInto, command = "say"): Promise<Record<string, unknown>> {
	const { textFile, ...rest } = args as Record<string, unknown>;
	if (typeof textFile !== "string" || !textFile) throw new KatyError("Give --text-file <path>, or - to read stdin.", 400, "invalid");
	const text = (textFile === "-" ? await ctx.stdin() : await readDraft(textFile, ctx)).replace(/[\r\n]+$/, "");
	if (!text.trim()) throw new KatyError(`--text-file ${textFile === "-" ? "- (stdin)" : textFile} is empty: nothing to ${NOTHING_TO[command] ?? command}.`, 400, "invalid");
	return { ...rest, [into]: text };
}

async function readDraft(textFile: string, ctx: Ctx): Promise<string> {
	const drafts = draftsDir(findHero(ctx.cwd));
	const refuse = (why: string) => new KatyError(`Can't read --text-file ${textFile}: ${why}. Write the text to a file in ${drafts} (one name, reused, such as say.md) and pass its name.`, 400, "invalid");
	let real: string;
	let root: string;
	try {
		real = await realpath(resolve(drafts, textFile));
		root = await realpath(drafts);
	} catch (error) {
		throw refuse((error as NodeJS.ErrnoException).code ?? "not found");
	}
	const inside = relative(root, real);
	if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw refuse("it is outside katy's drafts dir");
	let handle: FileHandle;
	try {
		// No-follow and non-blocking: a symlink swapped in after the check fails, and a FIFO can't hang the open.
		handle = await open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	} catch (error) {
		throw refuse((error as NodeJS.ErrnoException).code ?? "unreadable");
	}
	try {
		const stat = await handle.stat();
		if (!stat.isFile()) throw refuse("not a regular file");
		if (stat.size > MAX_DRAFT_BYTES) throw refuse(`over ${MAX_DRAFT_BYTES} bytes`);
		return await handle.readFile("utf8");
	} finally {
		await handle.close();
	}
}

/**
 * Runs a compaction hook for its harness: the hook's JSON from stdin, and only what the harness should show (the
 * reminder for katy's session, a saved line) on stdout. Never fails: a hook must not break the harness's compaction.
 */
export async function hook(step: "pre-compact" | "session-start" | "user-prompt" | "stop" | "agent-start" | "agent-brief" | "agent-stop" | "permission" | "katy-only", ctx: Ctx): Promise<void> {
	// The permission hook waits on a card: when the harness or the terminal answers first, it stops this process, and the
	// card goes with it at once (not at its expiry). Here, in the CLI entry, never in the library.
	const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
	const stopped = () => {
		abandonWaitingCard();
		process.exit(0);
	};
	if (step === "permission") for (const signal of signals) process.once(signal, stopped);
	learnPins(ctx.capes);
	learnCore(ctx.capes);
	try {
		const input = await ctx.stdin().catch(() => "");
		const result = await runCommand("hook", { step, input }, { cwd: ctx.cwd });
		if (typeof result.printed === "string" && result.printed) ctx.out(result.printed.replace(/\n$/, ""));
	} catch {
		// Silent: no hero, no katy, no pilot.
	} finally {
		if (step === "permission") for (const signal of signals) process.off(signal, stopped);
	}
}

/**
 * `katy:perf`: times katy's read commands in fresh processes of its own (lib/katy/perf.ts) and prints the report as one
 * line of JSON, with a progress line per command and a short table on stderr. Not one of the rpc's commands: it never runs over, or beside, an app's rpc.
 */
export async function perf(args: Args, ctx: Ctx): Promise<void> {
	try {
		const report = await perfReport(ctx.cwd, args as Record<string, unknown>, process.env, (line) => ctx.err(line));
		ctx.err(perfTable(report.results));
		ctx.out(JSON.stringify({ ok: true, ...report }));
	} catch (error) {
		const failed = failure(error);
		ctx.out(JSON.stringify(failed));
		throw new KatyFailed(failed.error);
	}
}

export async function rpc(args: Args, ctx: Ctx): Promise<void> {
	const app = typeof args.app === "string" ? args.app : undefined;
	const protocol = typeof args.protocol === "string" ? args.protocol : undefined;
	learnPins(ctx.capes);
	learnCore(ctx.capes);
	const { refused } = await serveRpc(process.stdin, process.stdout, { cwd: ctx.cwd }, { ...(app ? { app } : {}), ...(protocol ? { protocol } : {}), watchParent: true });
	if (refused) throw new KatyFailed(`katy:rpc refused: ${refused}`);
}
