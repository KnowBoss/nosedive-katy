import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook grant` (lib/katy/hooks.ts) for a harness (Claude Code's PreToolUse on Bash): prints `allow` for a
 * call that an unspent, unexpired grant brij's rpc signed admits exactly (the pilot clicked an option carrying it), and
 * spends that grant; anything else prints nothing, so the harness decides as before. Never fails.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, how it reads stdin and prints.
 * @returns Nothing.
 */
export async function ic672dc75a3825b1980a385061f96dca0(_args: Args, ctx: Ctx): Promise<void> {
	return hook("grant", ctx);
}
