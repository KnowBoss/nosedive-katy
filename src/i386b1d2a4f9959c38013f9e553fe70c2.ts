import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Reads how long an approval card waits for the pilot, and where that comes from (the setting, KATY.md's line, or the default)
 *
 * Runs katy's approve-wait command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approve-wait` matched: nothing to bind.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i386b1d2a4f9959c38013f9e553fe70c2(args: Args, ctx: Ctx): Promise<void> {
	return cli("approve-wait", args, ctx);
}
