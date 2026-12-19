import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Turns the hero's root docs' zerostar links into scopes (a zerostar.feat link only with --feats); --dry-run writes nothing
 *
 * Runs katy's zerostars command (lib/katy/commands.ts, lib/katy/zerostar-tiers.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `zerostars --migrate [--feats] [--dry-run]` matched: `migrate`, `feats` and `dryRun`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i64b63fd77501565dbca80f7d8dc9b8b1(args: Args, ctx: Ctx): Promise<void> {
	return cli("zerostars", args, ctx);
}
