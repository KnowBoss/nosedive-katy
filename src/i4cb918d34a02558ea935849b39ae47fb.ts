import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Queues a braindump request for Katy
 *
 * Puts the pilot's request on the same channel as chat and prints its ID and time as one line of JSON.
 *
 * @param args What the usage matched: nothing to bind.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 */
export async function i4cb918d34a02558ea935849b39ae47fb(args: Args, ctx: Ctx): Promise<void> {
	return cli("braindump", args, ctx);
}
