import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Closes a thread: katy when it is done, or the pilot's Close anyway, which katy hears
 *
 * Runs katy's close command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `close <session> <thread> [--since <id>] [--finding <text>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i4dca02ca54ff5d1bb4d7817ccba94048(args: Args, ctx: Ctx): Promise<void> {
	return cli("close", args, ctx);
}
