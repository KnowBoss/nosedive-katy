import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook agent-start` (lib/katy/hooks.ts) for a harness (Claude Code's PreToolUse on the Agent tool): for
 * katy's own calls in the session katy's claim names, holds an idle roster name for the subagent and prints the hook's
 * JSON (who it is, or a deny when the roster is full or the pilot is stopped); nothing otherwise, never failing.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, how it reads stdin and prints.
 * @returns Nothing.
 */
export async function i7f627194e8615bbabdf9ee13e5a3ae00(_args: Args, ctx: Ctx): Promise<void> {
	return hook("agent-start", ctx);
}
