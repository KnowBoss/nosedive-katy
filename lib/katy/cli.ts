import type { Args, Ctx } from "nosedive-core";
import { failure, runCommand } from "./commands.ts";
import { serveRpc } from "./rpc.ts";
import { writerFromEnv } from "./guard.ts";

/**
 * Runs one katy command for `nosedive katy:<name>` and prints its answer as one line of JSON. A failure prints
 * `{"ok":false,...}` on stdout too, so a harness reads one shape, then throws so nosedive exits 1.
 */
/** A failure already printed as JSON: nosedive only turns it into exit code 1. */
export class KatyFailed extends Error {}

export async function cli(name: string, args: Args, ctx: Ctx): Promise<void> {
	try {
		// Who runs it: katy's session (KATY_SESSION) or an app's process (KATY_TOKEN); conversation writes from neither are refused while katy is claimed.
		ctx.out(JSON.stringify(await runCommand(name, args as Record<string, unknown>, { cwd: ctx.cwd, writer: writerFromEnv(process.env) })));
	} catch (error) {
		const failed = failure(error);
		ctx.out(JSON.stringify(failed));
		// nosedive sets the exit code from a thrown error: 1, with the message on stderr too.
		throw new KatyFailed(failed.error);
	}
}

/**
 * Runs a compaction hook for its harness: the hook's JSON from stdin, and only what the harness should show (the
 * reminder for katy's session, a saved line) on stdout. Never fails: a hook must not break the harness's compaction.
 */
export async function hook(step: "pre-compact" | "session-start" | "user-prompt" | "stop" | "agent-start" | "agent-brief" | "agent-stop" | "permission" | "floor", ctx: Ctx): Promise<void> {
	try {
		const input = await ctx.stdin().catch(() => "");
		const result = await runCommand("hook", { step, input }, { cwd: ctx.cwd });
		if (typeof result.printed === "string" && result.printed) ctx.out(result.printed.replace(/\n$/, ""));
	} catch {
		// Silent: no hero, no katy, no pilot.
	}
}

export async function rpc(args: Args, ctx: Ctx): Promise<void> {
	const app = typeof args.app === "string" ? args.app : undefined;
	const protocol = typeof args.protocol === "string" ? args.protocol : undefined;
	const { refused } = await serveRpc(process.stdin, process.stdout, { cwd: ctx.cwd }, { ...(app ? { app } : {}), ...(protocol ? { protocol } : {}), watchParent: true });
	if (refused) throw new KatyFailed(`katy:rpc refused: ${refused}`);
}
