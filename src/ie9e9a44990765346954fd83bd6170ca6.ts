import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Sets a feat's work branch in a subject repo outright, such as an existing subject branch kept as it is
 *
 * Runs katy's work-branch command (lib/katy/commands.ts, lib/katy/work-branch.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `work-branch <feat> --repo <repo> --branch <branch>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ie9e9a44990765346954fd83bd6170ca6(args: Args, ctx: Ctx): Promise<void> {
	return cli("work-branch", args, ctx);
}
