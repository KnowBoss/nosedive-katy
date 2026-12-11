import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Waits for the pilot and returns their messages and answers
 *
 * Runs katy's wait command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `wait <session> [--timeout <seconds>] [--no-ack]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function id23890af49fc5bb3af71a979f80a99b0(args: Args, ctx: Ctx): Promise<void> {
	return cli("wait", args, ctx);
}
