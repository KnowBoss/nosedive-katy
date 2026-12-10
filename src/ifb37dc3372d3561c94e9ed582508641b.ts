import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Makes an agent session katy, refusing while another holds it unless --take-over
 *
 * Runs katy's connect command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `connect <session> [--harness <name>] [--model <name>] [--mode <mode>] [--take-over]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ifb37dc3372d3561c94e9ed582508641b(args: Args, ctx: Ctx): Promise<void> {
	return cli("connect", args, ctx);
}
