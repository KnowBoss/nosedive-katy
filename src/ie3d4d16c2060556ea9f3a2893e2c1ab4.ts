import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Drops one of katy's PR watches by its id
 *
 * Runs katy's watch-pr command with --drop (lib/katy/pr-watch.ts, `dropWatch`): by the watch's id, or its first 8 characters. Prints {"ok":true,"dropped":{...}}, or {"ok":false,"error","code","status"} with exit code 1 (`missing`, `invalid`, `not-katy`).
 *
 * @param args What `watch-pr --drop <watch>` matched: drop, the watch's id.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function ie3d4d16c2060556ea9f3a2893e2c1ab4(args: Args, ctx: Ctx): Promise<void> {
	return cli("watch-pr", args, ctx);
}
