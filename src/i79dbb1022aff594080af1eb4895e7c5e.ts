import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Runs katy's `state restore` (lib/katy/commands.ts): restores katy's live state from the pilot's state ref. Prints one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What the usage matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i79dbb1022aff594080af1eb4895e7c5e(args: Args, ctx: Ctx): Promise<void> {
	return cli("state", { ...args, step: "restore" }, ctx);
}
