import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot declines katy's proposal in a find-work thread
 *
 * Runs katy's proposal-decline command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `proposal-decline <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i3e6c9ad748eb558db484e0bf7f3423ed(args: Args, ctx: Ctx): Promise<void> {
	return cli("proposal-decline", args, ctx);
}
