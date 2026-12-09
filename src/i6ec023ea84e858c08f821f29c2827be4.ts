import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot asks katy to close a thread if it is done; katy hears the request
 *
 * Runs katy's close-request command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `close-request <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i6ec023ea84e858c08f821f29c2827be4(args: Args, ctx: Ctx): Promise<void> {
	return cli("close-request", args, ctx);
}
