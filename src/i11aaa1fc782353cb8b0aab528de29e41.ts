import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Confirms the pilot chose an option on their own device, failing if they did not
 *
 * Runs katy's word command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `word <option>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i11aaa1fc782353cb8b0aab528de29e41(args: Args, ctx: Ctx): Promise<void> {
	return cli("word", args, ctx);
}
