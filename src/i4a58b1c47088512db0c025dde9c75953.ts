import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook agent-stop` (lib/katy/hooks.ts) for a harness (Claude Code's SubagentStop): releases the roster
 * name bound to the subagent that stopped, its worktree included. Prints nothing; never fails.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, how it reads stdin and prints.
 * @returns Nothing.
 */
export async function i4a58b1c47088512db0c025dde9c75953(_args: Args, ctx: Ctx): Promise<void> {
	return hook("agent-stop", ctx);
}
