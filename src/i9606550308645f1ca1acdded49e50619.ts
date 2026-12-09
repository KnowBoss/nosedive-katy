import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * An app records the outcome of an approval card, so katy can follow up a deny
 *
 * Runs katy's approval command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approval <approval> <outcome> --command <command> [--pilot <user>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i9606550308645f1ca1acdded49e50619(args: Args, ctx: Ctx): Promise<void> {
	return cli("approval", args, ctx);
}
