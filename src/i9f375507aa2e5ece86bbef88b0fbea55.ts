import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Runs katy's import command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What the usage matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i9f375507aa2e5ece86bbef88b0fbea55(args: Args, ctx: Ctx): Promise<void> {
	return cli("import", args, ctx);
}
