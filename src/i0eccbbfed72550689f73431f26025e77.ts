import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Closes the effort's iteration the checkout records to, in one flow over three runs: merges the trunk into it and pushes it, fast-forwards the effort's branch to it, compacts that branch and prints the lease push; once pushed, describes the PR as `<effort title>: iteration <n>`; once merged, cuts the next iteration
 *
 * Runs katy's push command with --close-iteration (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `push --close-iteration [--dry-run]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i0eccbbfed72550689f73431f26025e77(args: Args, ctx: Ctx): Promise<void> {
	return cli("push", args, ctx);
}
