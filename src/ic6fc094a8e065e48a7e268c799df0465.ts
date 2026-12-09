import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot hires an agent for katy's roster, a first-last name
 *
 * Runs katy's hire command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `hire --pilot <user> [--name <name>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ic6fc094a8e065e48a7e268c799df0465(args: Args, ctx: Ctx): Promise<void> {
	return cli("hire", args, ctx);
}
