import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Parks a thread, an idea or spec kept for later: a Sweep leaves it out of its rows; the pilot's word or Katy's question there unparks it
 *
 * Katy parks an open thread: idempotent (`changed`), and the thread lists `parked: true`, `parkedAt` and `parkedBy: katy`. Runs katy's park command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"thread","parked","at","changed"}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `park <session> <thread>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function id7d2974d322b5fa680b5ddf32c52df0d(args: Args, ctx: Ctx): Promise<void> {
	return cli("park", args, ctx);
}
