import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Switches to an effort or the hero (no effort; main still works), makes one, hands efforts over by a dash, retires one whose PR merged, moves its root to meta.iterations, or checks a dive against its effort's stage
 *
 * Runs katy's effort command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `effort --migrate <name> [--dry-run]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i8a95b9475c545fd387556aa2126d9c00(args: Args, ctx: Ctx): Promise<void> {
	return cli("effort", args, ctx);
}
