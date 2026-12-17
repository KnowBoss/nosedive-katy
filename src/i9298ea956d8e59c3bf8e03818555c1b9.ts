import type { Args, Ctx } from "nosedive-core";
import { perf } from "../lib/katy/cli.ts";

/**
 * Times katy's read commands on this hero in fresh processes of its own, never a running rpc: wall time cold and warm, the longest event-loop stall and the child processes each spawned
 *
 * Runs katy:perf (lib/katy/perf.ts) and prints its report as one line of JSON, {"ok":true,...}, with a short table on stderr; or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `perf [--commands <names>] [--warm <n>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i9298ea956d8e59c3bf8e03818555c1b9(args: Args, ctx: Ctx): Promise<void> {
	return perf(args, ctx);
}
