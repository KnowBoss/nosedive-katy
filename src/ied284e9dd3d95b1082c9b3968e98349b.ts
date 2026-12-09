import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy tells the pilot something, optionally inside a thread
 *
 * Runs katy's say command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ied284e9dd3d95b1082c9b3968e98349b(args: Args, ctx: Ctx): Promise<void> {
	return cli("say", args, ctx);
}
