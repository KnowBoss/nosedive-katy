import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot asks katy to find work of a category for an idle agent, in a thread of its own
 *
 * Runs katy's find-work command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `find-work <agent> <category> --pilot <user> [--hint <hint>] [--effort <name>] [--hero-pr <url>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ib5b9de701d605a41b714ebfa66797636(args: Args, ctx: Ctx): Promise<void> {
	return cli("find-work", args, ctx);
}
