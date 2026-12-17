import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy's conversation log: its size and archive
 *
 * Runs katy's log command (lib/katy/commands.ts, lib/katy/rotate.ts) and prints its answer as one line of JSON: {"ok":true,"log":{"bytes","events"},"archive":{"segments","threads","rotatedAt"}}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `log` matched: nothing to bind.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ia8cfc4a00f475c30beead63f35cb1bf4(args: Args, ctx: Ctx): Promise<void> {
	return cli("log", args, ctx);
}
