import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Releases a roster name: katy runs it on that subagent's final report
 *
 * Unsets `nosedive.agent` and `nosedive.agentSince` in the worktree that names it (its feat and dive stay, for the next one). An idle name is a no-op; a name not on the roster fails. Prints `{"ok":true,"agent","released"}` (the worktree, or null).
 *
 * @param args What `agent <name> --done` matched: `name` and `done`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function if4641c6fc5e3503d8d00b5b5d76a7917(args: Args, ctx: Ctx): Promise<void> {
	return cli("agent", args, ctx);
}
