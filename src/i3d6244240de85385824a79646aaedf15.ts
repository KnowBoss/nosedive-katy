import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Reads one of the pilot's brains, live or parked, by its key (an effort's id, main, or an orphaned folder's name), scrubbed as the state keeps it
 *
 * Runs katy's brain command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"key","effort","text"}, or {"ok":false,"error","code","status"} with exit code 1 (`no-brain` for an unknown key).
 *
 * @param args What `brain <key>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i3d6244240de85385824a79646aaedf15(args: Args, ctx: Ctx): Promise<void> {
	return cli("brain", args, ctx);
}
