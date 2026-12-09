import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook stop` (lib/katy/hooks.ts) for a harness (Claude Code's Stop): records katy's final reply of the turn
 * in katy's conversation log, only for the session katy's claim names in chat mode. Prints nothing; never fails.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, and how it reads stdin.
 * @returns Nothing.
 */
export async function i29b4f47516465479b69a5e827fe3249c(_args: Args, ctx: Ctx): Promise<void> {
	return hook("stop", ctx);
}
