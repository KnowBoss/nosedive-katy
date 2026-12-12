import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy sets a thread's feat (a kb doc id), or clears it with none; idempotent
 *
 * Runs katy's thread-feat command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `thread-feat <session> <thread> <feat>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i5f8043ba515a5d0e8e064d971e8c3831(args: Args, ctx: Ctx): Promise<void> {
	return cli("thread-feat", args, ctx);
}
