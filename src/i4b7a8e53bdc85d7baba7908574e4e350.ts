import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Unparks a parked thread: a Sweep reviews it again
 *
 * Katy unparks a thread, as when its work starts: idempotent (`changed`), and the thread lists no `parked` again. Runs katy's unpark command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"thread","parked","changed"}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `unpark <session> <thread>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i4b7a8e53bdc85d7baba7908574e4e350(args: Args, ctx: Ctx): Promise<void> {
	return cli("unpark", args, ctx);
}
