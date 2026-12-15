import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * An agent pushes its own worktree to its own agent branch, and only there: checked, scanned for secrets (and hero details on a public repo), pushed with a lease and an explicit refspec, and logged for katy's review
 *
 * Runs katy's agent-push command (lib/katy/agent-branches.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `agent-push [--worktree <path>] [--allow-dirty]` matched: `worktree` and `allowDirty`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function ied04dfc2088c5c68837828fdef566c0c(args: Args, ctx: Ctx): Promise<void> {
	return cli("agent-push", args, ctx);
}
