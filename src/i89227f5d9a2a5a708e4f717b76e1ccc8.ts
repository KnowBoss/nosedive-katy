import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Lands a dive onto its feat's work branch: rebased onto it and pushed as a fast-forward, never forced
 *
 * Runs katy's work-branch command (lib/katy/commands.ts, lib/katy/work-branch.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `work-branch <feat> --repo <repo> --land <dir>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i89227f5d9a2a5a708e4f717b76e1ccc8(args: Args, ctx: Ctx): Promise<void> {
	return cli("work-branch", args, ctx);
}
