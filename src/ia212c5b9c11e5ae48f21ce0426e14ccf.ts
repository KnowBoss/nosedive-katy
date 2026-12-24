import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Closes the effort's iteration the checkout records to, in one flow: re-checks its commit subjects and merges the trunk into it; on the pilot's word (--request) pushes it, fast-forwards the effort's branch to it, compacts that branch into one commit per bucket and runs the lease push itself, core's pre-push hook running, then describes the PR as `<effort title>: iteration <n>`; once merged, cuts the next iteration, or, with --done, cuts none (the effort is done: retire it)
 *
 * Runs katy's push command with --close-iteration (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `push --close-iteration [--done] [--dry-run] [--request <thread>] [--gist:<bucket> <text>]...` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ia212c5b9c11e5ae48f21ce0426e14ccf(args: Args, ctx: Ctx): Promise<void> {
	return cli("push", args, ctx);
}
