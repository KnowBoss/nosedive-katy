import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot tells katy something; it waits for katy's next wait
 *
 * Runs katy's tell command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i2e6cf27d4ecb5510890d2cca693a2eab(args: Args, ctx: Ctx): Promise<void> {
	return cli("tell", args, ctx);
}
