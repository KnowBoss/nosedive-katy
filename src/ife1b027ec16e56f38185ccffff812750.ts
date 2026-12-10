import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot's quick action on a thread: where it's at, explain it, go with katy's recommendation, snooze it, close it, or drop it; katy hears the request
 *
 * Runs katy's thread-request command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `thread-request <thread> <kind> --pilot <user> [--message <id>] [--until <when>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ife1b027ec16e56f38185ccffff812750(args: Args, ctx: Ctx): Promise<void> {
	return cli("thread-request", args, ctx);
}
