import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot reopens a closed thread; katy hears it
 *
 * Runs katy's reopen command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `reopen <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ic621a41a563b5a13b627a91b10fc88e7(args: Args, ctx: Ctx): Promise<void> {
	return cli("reopen", args, ctx);
}
