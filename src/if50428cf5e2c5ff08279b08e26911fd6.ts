import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot's presence, open to read: here, away or stop, since when and by whom, and what katy does in it
 *
 * Runs katy's presence command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `presence` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function if50428cf5e2c5ff08279b08e26911fd6(args: Args, ctx: Ctx): Promise<void> {
	return cli("presence", args, ctx);
}
