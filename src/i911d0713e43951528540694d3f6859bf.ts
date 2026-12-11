import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Waits until the pilot says something, then shows it as a flat list (or one line each) and marks it heard
 *
 * Runs katy's inbox command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `inbox <session> [--timeout <seconds>] [--max-wait <seconds>] [--fields <names>] [--format json|text] [--no-ack]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i911d0713e43951528540694d3f6859bf(args: Args, ctx: Ctx): Promise<void> {
	return cli("inbox", args, ctx);
}
