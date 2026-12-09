import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Runs katy's restore-state command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What the usage matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i45f214171f575ec8917f64de93a1c0cc(args: Args, ctx: Ctx): Promise<void> {
	return cli("restore-state", args, ctx);
}
