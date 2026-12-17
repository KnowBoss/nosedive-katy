import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Parks a thread, an idea or spec kept for later: a Sweep leaves it out of its rows; the pilot's word or Katy's question there unparks it
 *
 * The pilot parks an open thread through an app: idempotent (`changed`), not handed to katy, and the thread lists `parked: true`, `parkedAt` and `parkedBy: pilot`. Runs katy's park command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"thread","parked","at","changed"}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `park <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i37ad44d5316755b887449457a0ba9ef9(args: Args, ctx: Ctx): Promise<void> {
	return cli("park", args, ctx);
}
