import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Takes back a message of the pilot's that katy has not read yet
 *
 * Runs katy's withdraw command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `withdraw <id>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i4ceec6f90aee5882a32e6fd78f785d5f(args: Args, ctx: Ctx): Promise<void> {
	return cli("withdraw", args, ctx);
}
