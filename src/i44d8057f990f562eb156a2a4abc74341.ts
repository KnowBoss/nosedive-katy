import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot tells katy something; it waits for katy's next wait
 *
 * Runs katy's tell command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--images <names>] [--command <name>] [--instruction <text>] [--effort <name>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i44d8057f990f562eb156a2a4abc74341(args: Args, ctx: Ctx): Promise<void> {
	return cli("tell", args, ctx);
}
