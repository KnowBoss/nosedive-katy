import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy recommends approve, deny or ask on a pending approval card, with a one-line reason, shown on brij's card; advisory only, it never decides the card
 *
 * Runs katy's approval-recommend command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approval-recommend <session> <approval> <recommendation> <reason> [--rule <rule>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i8ea955ccf8355a1f9c771e8e31a992e3(args: Args, ctx: Ctx): Promise<void> {
	return cli("approval-recommend", args, ctx);
}
