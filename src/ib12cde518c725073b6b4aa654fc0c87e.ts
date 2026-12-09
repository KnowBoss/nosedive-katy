import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy proposes work in a thread, for the pilot to approve or decline
 *
 * Runs katy's propose command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `propose <session> <text> --thread <id>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ib12cde518c725073b6b4aa654fc0c87e(args: Args, ctx: Ctx): Promise<void> {
	return cli("propose", args, ctx);
}
