import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook user-prompt` (lib/katy/hooks.ts) for a harness (Claude Code's UserPromptSubmit): records the pilot's
 * prompt in katy's conversation log, only for the session katy's claim names in chat mode. Prints nothing; never fails.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, and how it reads stdin.
 * @returns Nothing.
 */
export async function i5654e2a8d14959f7a4a9a5ea19150cdf(_args: Args, ctx: Ctx): Promise<void> {
	return hook("user-prompt", ctx);
}
