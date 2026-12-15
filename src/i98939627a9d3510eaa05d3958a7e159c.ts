import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook agent-brief` (lib/katy/hooks.ts) for a harness (Claude Code's SubagentStart): binds the name
 * agent-start held to the subagent's agent_id and prints the hook's JSON telling the subagent its name and the command
 * rules (the rules alone to a subagent of katy's session that takes no name); nothing otherwise, never failing.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, how it reads stdin and prints.
 * @returns Nothing.
 */
export async function i98939627a9d3510eaa05d3958a7e159c(_args: Args, ctx: Ctx): Promise<void> {
	return hook("agent-brief", ctx);
}
