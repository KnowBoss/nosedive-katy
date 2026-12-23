import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Resolves a feat's work branch in a subject repo (its own, else a branch template's, else katy's fallback) and writes it to the feat; with several templates and no --template, lists them to choose from
 *
 * Runs katy's work-branch command (lib/katy/commands.ts, lib/katy/work-branch.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `work-branch <feat> --repo <repo> [--template <template>] [--reason <reason>] [--issue <issue>] [--workitem <workitem>] [--dry-run]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ie335482d528c54d8baad4a83659e1bb2(args: Args, ctx: Ctx): Promise<void> {
	return cli("work-branch", args, ctx);
}
