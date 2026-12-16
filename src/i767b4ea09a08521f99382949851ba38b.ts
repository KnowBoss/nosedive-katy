import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot dismisses a moot question of katy's: it closes unanswered, superseded, and no longer waits on them; katy hears it
 *
 * Runs katy's dismiss command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `dismiss <question> --pilot <user> [--by <id>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i767b4ea09a08521f99382949851ba38b(args: Args, ctx: Ctx): Promise<void> {
	return cli("dismiss", args, ctx);
}
