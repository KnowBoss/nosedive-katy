import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot asks katy to explain a message, a question or a thread and recommend a safe way on; katy hears the request
 *
 * Runs katy's help-request command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `help-request <thread> --pilot <user> [--message <id>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ib0d7050bf51a5fce8b30e5d2b5ed5152(args: Args, ctx: Ctx): Promise<void> {
	return cli("help-request", args, ctx);
}
