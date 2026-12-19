import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Lists the runs katy:delegate started from this hero, newest first, each with its status (running, limited, done or failed), or one run
 *
 * Runs katy's delegate command (lib/katy/commands.ts, lib/katy/delegate.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `delegate --status [<run>]` matched: `status`, and `run` when given.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ib17ecb06a632532088abecf170f694ec(args: Args, ctx: Ctx): Promise<void> {
	return cli("delegate", args, ctx);
}
