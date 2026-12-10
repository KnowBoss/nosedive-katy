import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot undoes an answer katy settled from their message: the question's buttons are live again; katy hears it
 *
 * Runs katy's unsettle command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `unsettle <question> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ic1bb02190dc75d72804da4738cc18c22(args: Args, ctx: Ctx): Promise<void> {
	return cli("unsettle", args, ctx);
}
