import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Waits for the pilot's Allow or Deny on an approval card, up to its expiry; answers the card as it ended
 *
 * Runs katy's approval-wait command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approval-wait <approval> [--timeout <seconds>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i8a0b786642025806874d3847b90047d6(args: Args, ctx: Ctx): Promise<void> {
	return cli("approval-wait", args, ctx);
}
