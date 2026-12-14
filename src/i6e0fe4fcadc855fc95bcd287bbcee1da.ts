import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Switches to an effort or the hero (no effort; main still works), makes one, hands efforts over by a dash or sets one's lead (--lead), retires one whose PR merged, or checks a dive against its effort's stage
 *
 * Runs katy's effort command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `effort --retire <name> --into <effort> [--dry-run] [--as-lead]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i6e0fe4fcadc855fc95bcd287bbcee1da(args: Args, ctx: Ctx): Promise<void> {
	return cli("effort", args, ctx);
}
