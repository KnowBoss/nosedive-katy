import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Reads one of the pilot's brains, live or parked, by its key (an effort's id, main, or an orphaned folder's name), scrubbed as the state keeps it
 *
 * Runs katy's brain command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"key","effort","text"}, or {"ok":false,"error","code","status"} with exit code 1 (`no-brain` for an unknown or malformed one). The argument is `<brain>`, never `key`, which names an rpc's idempotency key.
 *
 * @param args What `brain <brain>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i6af5294f73465206aacb9de000fb6b7f(args: Args, ctx: Ctx): Promise<void> {
	return cli("brain", args, ctx);
}
