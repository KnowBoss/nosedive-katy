import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook session-key` (lib/katy/hooks.ts) for a harness (Claude Code's SessionStart, every source): keeps this
 * session's key, katy's session secret, outside every hero, and exports it as `KATY_SECRET` into the session's
 * environment (`$CLAUDE_ENV_FILE`). Prints nothing, so the key never reaches the transcript; never fails.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, and how it reads stdin.
 * @returns Nothing.
 */
export async function i0ab309f26cd2582abcdf193068c4d50d(_args: Args, ctx: Ctx): Promise<void> {
	return hook("session-key", ctx);
}
