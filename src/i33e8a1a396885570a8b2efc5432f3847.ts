import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The efforts: each effort root with its pilot, branch, PR, stage and local branch, the hero mode, the current one and its Find work
 *
 * Runs katy's efforts command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `efforts` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i33e8a1a396885570a8b2efc5432f3847(args: Args, ctx: Ctx): Promise<void> {
	return cli("efforts", args, ctx);
}
