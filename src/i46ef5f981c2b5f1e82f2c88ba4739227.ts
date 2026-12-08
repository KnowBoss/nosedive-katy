import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The conversation as an app shows it, oldest first, with katy's connection
 *
 * Runs katy's thread command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `thread [--limit <n>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i46ef5f981c2b5f1e82f2c88ba4739227(args: Args, ctx: Ctx): Promise<void> {
	return cli("thread", args, ctx);
}
