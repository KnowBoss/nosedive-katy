import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Whether katy has been tested on the session's harness and model; --confirm records the pilot's yes to an untested one, once per session
 *
 * Runs katy's setup command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `setup <session> [--confirm]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i78d0b522f4995e52b477e7e5255c6908(args: Args, ctx: Ctx): Promise<void> {
	return cli("setup", args, ctx);
}
