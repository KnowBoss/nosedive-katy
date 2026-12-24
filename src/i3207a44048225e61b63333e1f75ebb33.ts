import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Compacts the current effort's branch: with the hero's commit-subjects check on, into one commit per bucket, the files each touches deciding its subject (core's classifier), after re-checking the branch's commit subjects; off (the default), one commit per feat, needing nothing of core; on the pilot's word (--request) runs the lease push itself, core's pre-push hook running, then describes the PR and realigns worktrees
 *
 * Runs katy's push command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `push [--dry-run] [--request <thread>] [--gist:<bucket> <text>]...` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i3207a44048225e61b63333e1f75ebb33(args: Args, ctx: Ctx): Promise<void> {
	return cli("push", args, ctx);
}
