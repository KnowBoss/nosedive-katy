import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook pre-compact` (lib/katy/hooks.ts) for a harness: saves katy's state before a compaction, printing one
 * line only when it committed, and never failing.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i99034c43a01259209e90cd0e960d8b62(_args: Args, ctx: Ctx): Promise<void> {
	return hook("pre-compact", ctx);
}
