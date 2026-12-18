import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot turns approval review on or off, through an app such as brij (or at a shell while no katy is connected); never katy's own session
 *
 * Runs katy's approval-review command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approval-review <setting>` matched: `setting`, on or off.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i97ae557167f5581b98566f8945d28d4b(args: Args, ctx: Ctx): Promise<void> {
	return cli("approval-review", args, ctx);
}
