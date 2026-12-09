import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot approves katy's proposal in a find-work thread
 *
 * Runs katy's proposal-approve command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `proposal-approve <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ieba31340cc8d584d89886e8e9afe774f(args: Args, ctx: Ctx): Promise<void> {
	return cli("proposal-approve", args, ctx);
}
