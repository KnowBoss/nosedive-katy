import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook floor` (lib/katy/hooks.ts) for a harness (Claude Code's PreToolUse on Bash): a call that hits a hard
 * floor is answered `ask`, so it always goes to the pilot; anything else gets nothing. Never fails.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, how it reads stdin and prints.
 * @returns Nothing.
 */
export async function i3e056610f7005f5da86275db8ba9e847(_args: Args, ctx: Ctx): Promise<void> {
	return hook("floor", ctx);
}
