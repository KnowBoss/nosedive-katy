import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Reads the pilot's approval review: whether it is on, and each approval card brij shows that waits on the pilot, reviewed or not
 *
 * Runs katy's approval-review command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approval-review` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i3715dbba8eeb5f80937964a2eedde2ce(args: Args, ctx: Ctx): Promise<void> {
	return cli("approval-review", args, ctx);
}
