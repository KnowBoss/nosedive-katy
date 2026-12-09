import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Closes a thread: katy when it is done, or the pilot's Close anyway, which katy hears
 *
 * Runs katy's close command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `close <session> <thread>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i26e1a467684b52c08ab6fb3b6e6c84d4(args: Args, ctx: Ctx): Promise<void> {
	return cli("close", args, ctx);
}
