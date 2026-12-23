import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot tells katy something; it waits for katy's next wait
 *
 * Runs katy's tell command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1. `--draft` starts a new thread held as a draft: shown to apps (`draft: true`, `draftAt`) but never handed to katy's wait or inbox until `send-draft`, or the pilot's next word there, sends it.
 *
 * @param args What the usage matched: <text>, <user>, <id>, <app>, <id>, <names>, <name>, <text>, <name>.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 */
export async function i513049662605565982dcc7f5c371f636(args: Args, ctx: Ctx): Promise<void> {
	return cli("tell", args, ctx);
}
