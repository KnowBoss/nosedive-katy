import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Makes an agent session katy, refusing while another holds it unless --take-over
 *
 * Runs katy's connect command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `connect <session> [--harness <name>] [--take-over]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i996f2a9140e158f39b4214dc41d7fc66(args: Args, ctx: Ctx): Promise<void> {
	return cli("connect", args, ctx);
}
