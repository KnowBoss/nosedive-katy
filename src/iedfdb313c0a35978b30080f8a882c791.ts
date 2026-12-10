import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Assesses the hero's implementation repos on the cadence its KATY.md section opts into, against a pre-katy baseline: pulls the numbers through gh or az with no model, then commits katy's report, counts and links only, to the section's target branch
 *
 * The pull (lib/katy/assess.ts): each repo's merged PRs, trunk CI and PR CI through gh or az, the hero's git and katy's
 * log, as counts per 14-day window since katy came and for the baseline; a repo it can't read is listed as unread.
 *
 * @param args What `assess [--repos <names>] [--baseline-until <date>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function iedfdb313c0a35978b30080f8a882c791(args: Args, ctx: Ctx): Promise<void> {
	return cli("assess", args, ctx);
}
