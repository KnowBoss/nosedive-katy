import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy files a chat message, and the reply that answers it, into a thread, or starts one with it; the claim's current thread follows
 *
 * Runs katy's thread-assign command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `thread-assign <session> <message> --thread <thread>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i88d05233063151f6884f5be06d543c1f(args: Args, ctx: Ctx): Promise<void> {
	return cli("thread-assign", args, ctx);
}
