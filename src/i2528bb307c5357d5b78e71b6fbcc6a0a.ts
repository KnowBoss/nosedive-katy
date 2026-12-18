import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Turns on or off watching the pilot's own open PRs for reviews
 *
 * Runs katy's watch-pr command with --mine (lib/katy/pr-watch.ts, `setMine`): on, the poller finds the pilot's open PRs and keeps a mine watch on each; off drops every mine watch. Prints {"ok":true,"mine":true|false,"dropped":<n>}, or {"ok":false,"error","code","status"} with exit code 1 (`invalid`, `not-katy`).
 *
 * @param args What `watch-pr --mine <state>` matched: mine, on or off.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i2528bb307c5357d5b78e71b6fbcc6a0a(args: Args, ctx: Ctx): Promise<void> {
	return cli("watch-pr", args, ctx);
}
