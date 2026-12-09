import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy marks the pilot's items heard, so they are not delivered again
 *
 * Runs katy's ack command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `ack <session> <ids>...` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i28a038124c6e5fed9e4430ac1f601ad1(args: Args, ctx: Ctx): Promise<void> {
	return cli("ack", args, ctx);
}
