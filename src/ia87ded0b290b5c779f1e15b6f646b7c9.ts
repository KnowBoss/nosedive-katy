import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot deletes a closed thread: a tombstone stays, none of its text or images
 *
 * Runs katy's delete command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `delete <thread> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ia87ded0b290b5c779f1e15b6f646b7c9(args: Args, ctx: Ctx): Promise<void> {
	return cli("delete", args, ctx);
}
