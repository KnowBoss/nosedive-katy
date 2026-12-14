import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook permission` (lib/katy/hooks.ts) for a harness (Claude Code's PermissionRequest): while the pilot's
 * app holds its katy:rpc, the call the harness is about to prompt for waits on an approval card there, and the hook
 * prints the pilot's Allow or Deny; with no app or no answer in time, nothing, so the harness prompts. Never fails.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, how it reads stdin and prints.
 * @returns Nothing.
 */
export async function id52da67c0f695f6eb9c2b9cf7d231efb(_args: Args, ctx: Ctx): Promise<void> {
	return hook("permission", ctx);
}
