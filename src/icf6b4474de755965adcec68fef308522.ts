import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot asks katy to push the effort's branch, in a thread of its own
 *
 * Runs katy's push-request command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `push-request --pilot <user> [--effort <name>] [--branch <branch>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function icf6b4474de755965adcec68fef308522(args: Args, ctx: Ctx): Promise<void> {
	return cli("push-request", args, ctx);
}
