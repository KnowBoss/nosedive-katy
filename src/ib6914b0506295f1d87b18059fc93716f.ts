import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Compacts the current effort's branch into one commit per feat and prints the lease push for a subagent to run on the pilot's word; run again once pushed, describes the PR and realigns worktrees
 *
 * Runs katy's push command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `push [--dry-run]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ib6914b0506295f1d87b18059fc93716f(args: Args, ctx: Ctx): Promise<void> {
	return cli("push", args, ctx);
}
