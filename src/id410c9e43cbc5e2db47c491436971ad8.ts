import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy asks the pilot a question with buttons, each option a minted id
 *
 * Runs katy's ask command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `ask <session> <question> <options>... [--thread <id>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function id410c9e43cbc5e2db47c491436971ad8(args: Args, ctx: Ctx): Promise<void> {
	return cli("ask", args, ctx);
}
