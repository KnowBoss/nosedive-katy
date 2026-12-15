import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Waits for the pilot's Allow or Deny on an approval card, checked against what approval-request answered, up to its expiry; answers the card as it ended
 *
 * Runs katy's approval-wait command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approval-wait <approval> --digest <digest> --expires-at <time> [--key-id <key>] [--timeout <seconds>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i9ab16b2f8d04578ebf815e3135458dc8(args: Args, ctx: Ctx): Promise<void> {
	return cli("approval-wait", args, ctx);
}
