import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Sends a draft thread to katy
 *
 * Runs katy's send-draft command (lib/katy/commands.ts): clears the draft, records `sentAt`, and queues the thread's original message for katy's next wait with its original time. Idempotent: a thread already sent answers `changed: false`. Prints one line of JSON, as every katy command does.
 *
 * @param args What the usage matched: <thread>, <user>, <id>, <app>.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 */
export async function ieda3643813c35731bce0b1c8e768aaaf(args: Args, ctx: Ctx): Promise<void> {
	return cli("send-draft", args, ctx);
}
