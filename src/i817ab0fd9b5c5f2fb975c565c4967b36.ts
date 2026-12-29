import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Frees the seat a katydid local job holds: katydid runs it as the job ends
 *
 * Drops the `katydid-job` hold whose `agentId` is the job's id (remembered as released, so the name rests before reuse). Prints `{"ok":true,"job","seat"}`: the name it had, or null when it held none (or it was reaped).
 *
 * @param args What `agent --job <id> --done` matched: `job` and `done`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i817ab0fd9b5c5f2fb975c565c4967b36(args: Args, ctx: Ctx): Promise<void> {
	return cli("agent", args, ctx);
}
