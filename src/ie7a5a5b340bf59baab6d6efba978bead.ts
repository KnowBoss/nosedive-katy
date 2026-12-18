import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Drops one katy thread from one of katy's PR watches
 *
 * Runs katy's watch-pr command with --drop and --katy-thread (lib/katy/pr-watch.ts, `dropWatch`): a follower leaves; the home passes to the oldest follower; a reply watch left with no thread goes, a mine watch stays. Prints {"ok":true,"dropped":{...},"katyThread":"<id>","watch":{...}|null}, or {"ok":false,"error","code","status"} with exit code 1 (`missing`, `invalid`, `not-katy`).
 *
 * @param args What `watch-pr --drop <watch> --katy-thread <id>` matched: drop, the watch's id, and katyThread, the thread to drop from it.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function ie7a5a5b340bf59baab6d6efba978bead(args: Args, ctx: Ctx): Promise<void> {
	return cli("watch-pr", args, ctx);
}
