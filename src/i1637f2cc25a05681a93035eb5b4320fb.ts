import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook katy-only` (lib/katy/hooks.ts) for a harness (Claude Code's PreToolUse on Bash, each entry's `if`
 * limiting it to the calls naming `approval-recommend`, `katy:wait` or `katy:inbox`): a subagent's call (its input
 * carries `agent_id`) to recommend on an approval card is denied, and one to wait on or read katy's inbox in katy's own
 * session; katy's own calls, and anything else, print nothing. Never fails.
 *
 * @param _args `for`, the command the entry is for: informational, and what tells the entries apart.
 * @param ctx Where it runs, how it reads stdin and prints.
 * @returns Nothing.
 */
export async function i1637f2cc25a05681a93035eb5b4320fb(_args: Args, ctx: Ctx): Promise<void> {
	return hook("katy-only", ctx);
}
