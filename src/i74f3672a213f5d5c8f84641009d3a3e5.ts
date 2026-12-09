import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy tells the pilot something, optionally inside a thread
 *
 * Runs katy's say command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i74f3672a213f5d5c8f84641009d3a3e5(args: Args, ctx: Ctx): Promise<void> {
	return cli("say", args, ctx);
}
