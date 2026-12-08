import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot's word: picks one option of katy's open question
 *
 * Runs katy's answer command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `answer <question> <option> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i62180b1967415409bc355ea1bb9dbfd6(args: Args, ctx: Ctx): Promise<void> {
	return cli("answer", args, ctx);
}
