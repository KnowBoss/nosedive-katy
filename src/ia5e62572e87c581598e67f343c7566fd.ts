import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Runs katy's save-state command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What the usage matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ia5e62572e87c581598e67f343c7566fd(args: Args, ctx: Ctx): Promise<void> {
	return cli("save-state", args, ctx);
}
