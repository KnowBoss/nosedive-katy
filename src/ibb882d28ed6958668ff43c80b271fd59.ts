import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Unparks a parked thread: a Sweep reviews it again
 *
 * The pilot unparks a thread through an app: idempotent (`changed`), not handed to katy, and the thread lists no `parked` again. Runs katy's unpark command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"thread","parked","changed"}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `unpark <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ibb882d28ed6958668ff43c80b271fd59(args: Args, ctx: Ctx): Promise<void> {
	return cli("unpark", args, ctx);
}
