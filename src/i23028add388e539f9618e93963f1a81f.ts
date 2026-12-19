import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Lists the pilot's zerostars in the order katy reads them, each with its tier and source: zerostar.io's, then with a feat its own and its repos', then the focused effort's and the hero's
 *
 * Runs katy's zerostars command (lib/katy/commands.ts, lib/katy/zerostar-tiers.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `zerostars [--feat <feat>]` matched: `feat`, a feat's id, or nothing for katy's own.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i23028add388e539f9618e93963f1a81f(args: Args, ctx: Ctx): Promise<void> {
	return cli("zerostars", args, ctx);
}
