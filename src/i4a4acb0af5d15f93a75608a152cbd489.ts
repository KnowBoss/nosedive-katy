import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy brings an agent's reviewed branch into its target (the effort's branch, a dive's work branch; never the trunk): one squashed commit, or --ff, pushed with an explicit refspec; the agent branch then starts over from the new tip
 *
 * Runs katy's adopt command (lib/katy/agent-branches.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `adopt <agent> --reviewed <sha> [--repo <repo>] [--ff] [--dry-run]` matched: `agent`, `reviewed`, `repo`, `ff` and `dryRun`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i4a4acb0af5d15f93a75608a152cbd489(args: Args, ctx: Ctx): Promise<void> {
	return cli("adopt", args, ctx);
}
