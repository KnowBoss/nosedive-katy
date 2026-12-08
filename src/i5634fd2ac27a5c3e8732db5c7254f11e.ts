import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The hero at a glance: katy's connection, what waits for katy, worktrees and docks
 *
 * Runs katy's status command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `status` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i5634fd2ac27a5c3e8732db5c7254f11e(args: Args, ctx: Ctx): Promise<void> {
	return cli("status", args, ctx);
}
