import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot sets their presence (here, away or stop) through an app; katy hears it on its next wait and in status
 *
 * Runs katy's presence command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `presence <presence> [--pilot <user>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i5e8c1e5ef15d5967b93bf8a7d7368840(args: Args, ctx: Ctx): Promise<void> {
	return cli("presence", args, ctx);
}
