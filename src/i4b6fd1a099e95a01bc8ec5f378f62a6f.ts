import type { Args, Ctx } from "nosedive-core";
import { hook } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook session-start` (lib/katy/hooks.ts) for a harness: reads the hook's JSON on stdin and, for the session
 * katy's claim names after a compaction, prints the reminder to onboard and BRAIN.md; nothing otherwise, never failing.
 *
 * @param _args Nothing.
 * @param ctx Where it runs, how it reads stdin and prints.
 * @returns Nothing.
 */
export async function i4b6fd1a099e95a01bc8ec5f378f62a6f(_args: Args, ctx: Ctx): Promise<void> {
	return hook("session-start", ctx);
}
