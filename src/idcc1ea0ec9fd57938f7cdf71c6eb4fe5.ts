import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Switches katy between chat mode (in the agent session) and hook mode (through an app such as brij) without reconnecting
 *
 * Runs katy's mode command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `mode <session> <mode>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function idcc1ea0ec9fd57938f7cdf71c6eb4fe5(args: Args, ctx: Ctx): Promise<void> {
	return cli("mode", args, ctx);
}
