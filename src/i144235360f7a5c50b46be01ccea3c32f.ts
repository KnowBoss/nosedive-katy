import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Ends katy's connection; helm keeps working without it
 *
 * Runs katy's disconnect command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `disconnect <session>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i144235360f7a5c50b46be01ccea3c32f(args: Args, ctx: Ctx): Promise<void> {
	return cli("disconnect", args, ctx);
}
