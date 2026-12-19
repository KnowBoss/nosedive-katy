import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Prints the Zerostars block exactly as it is injected: katy's own (zerostar.io's, the focused effort's, the hero's), or with --feat the one a subagent's brief opens with
 *
 * Runs katy's zerostars command (lib/katy/commands.ts, lib/katy/zerostar-tiers.ts) and prints the block as markdown (--json: one line of JSON); a failure as {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `zerostars --print [--feat <feat>]` matched: `print`, and `feat`, a feat's id, or nothing for katy's own.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i2e9c75e69b635741aa7d16705f45efdf(args: Args, ctx: Ctx): Promise<void> {
	return cli("zerostars", args, ctx, undefined, { table: true });
}
