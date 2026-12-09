import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Closes a thread: katy when it is done, or the pilot's Close anyway, which katy hears
 *
 * Runs katy's close command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `close <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ica083847e45052c3b02c9d3b6dc891fd(args: Args, ctx: Ctx): Promise<void> {
	return cli("close", args, ctx);
}
