import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot has seen a thread: clears its New mark
 *
 * Runs katy's seen command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `seen <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i632e0d69b8e65760993e01fc5ce82ddb(args: Args, ctx: Ctx): Promise<void> {
	return cli("seen", args, ctx);
}
