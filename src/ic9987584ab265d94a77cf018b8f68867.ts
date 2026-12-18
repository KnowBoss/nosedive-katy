import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot sets how long an approval card waits (5 to 500 seconds), through an app such as brij (or at a shell while no katy is connected); never katy's own session
 *
 * Runs katy's approve-wait command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approve-wait <seconds>` matched: `seconds`, a whole number from 5 to 500.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ic9987584ab265d94a77cf018b8f68867(args: Args, ctx: Ctx): Promise<void> {
	return cli("approve-wait", args, ctx);
}
