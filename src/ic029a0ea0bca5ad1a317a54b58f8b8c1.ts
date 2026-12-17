import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot asks katy to close the effort's iteration (katy:push --close-iteration), in a thread of its own; --next says what follows the merge: the next iteration, or done (retire the effort)
 *
 * Runs katy's close-iteration-request command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `close-iteration-request --next <next> --pilot <user> [--effort <name>] [--branch <branch>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ic029a0ea0bca5ad1a317a54b58f8b8c1(args: Args, ctx: Ctx): Promise<void> {
	return cli("close-iteration-request", args, ctx);
}
