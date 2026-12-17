import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Args, Ctx } from "nosedive-core";
import { KatyError } from "./channel.ts";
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

export async function cli(name: string, args: Args, ctx: Ctx, textInto?: string): Promise<void> {
	try {
		// `--text-file <path>` (say's text, ask's question): read here, so the command sees only the text, never the path.
		const params = textInto ? await textFromFile(args, ctx, textInto) : (args as Record<string, unknown>);
		// Who runs it: katy's session (KATY_SESSION) or an app's process (KATY_TOKEN); conversation writes from neither are refused while katy is claimed.
		ctx.out(JSON.stringify(await runCommand(name, params, { cwd: ctx.cwd, writer: writerFromEnv(process.env) })));
	} catch (error) {
		const failed = failure(error);
		ctx.out(JSON.stringify(failed));
		// nosedive sets the exit code from a thrown error: 1, with the message on stderr too.
		throw new KatyFailed(failed.error);
	}
}

/**
 * `--text-file <path>`, or `-` for stdin: the text a long `katy:say` or `katy:ask` would otherwise pass as one quoted
 * argument, which a harness can't parse and so asks the pilot to approve. Returns the args with the file's text under
 * `into` and no `textFile`, so neither the path nor the flag reaches the command or the thread. Trailing line breaks
 * are dropped; the file is only read, never deleted. An unreadable or blank file is refused (`invalid`).
 */
export async function textFromFile(args: Args, ctx: Ctx, into: string): Promise<Record<string, unknown>> {
	const { textFile = (args as Record<string, unknown>)["text-file"], "text-file": _, ...rest } = args as Record<string, unknown>;
	if (typeof textFile !== "string" || !textFile) throw new KatyError("Give --text-file <path>, or - to read stdin.", 400, "invalid");
	let text: string;
	try {
		// A relative path is the shell's, from the process's own directory: ctx.cwd is the hero under NOSEDIVE_HERO.
		text = textFile === "-" ? await ctx.stdin() : await readFile(resolve(textFile), "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		throw new KatyError(`Can't read --text-file ${textFile}${code ? ` (${code})` : ""}.`, 400, "invalid");
	}
	text = text.replace(/[\r\n]+$/, "");
	if (!text.trim()) throw new KatyError(`--text-file ${textFile === "-" ? "- (stdin)" : textFile} is empty: nothing to ${into === "question" ? "ask" : "say"}.`, 400, "invalid");
	return { ...rest, [into]: text };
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
	const { refused } = await serveRpc(process.stdin, process.stdout, { cwd: ctx.cwd }, { ...(app ? { app } : {}), ...(protocol ? { protocol } : {}), watchParent: true });
	if (refused) throw new KatyFailed(`katy:rpc refused: ${refused}`);
}
