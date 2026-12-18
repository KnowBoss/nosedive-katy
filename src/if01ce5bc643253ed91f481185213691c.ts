import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Stops a katy thread following an effort's PRs
 *
 * Runs katy's watch-pr command with --unfollow-effort (lib/katy/pr-watch.ts, `unfollowEffort`): the thread leaves every watch the follow joined it to (were it the home, the home passes on), and a watch the effort alone kept goes. Prints {"ok":true,"effort","katyThread","left":<n>}, or {"ok":false,"error","code","status"} with exit code 1 (`missing`, `invalid`, `not-katy`).
 *
 * @param args What `watch-pr --unfollow-effort <effort> --katy-thread <id>` matched: unfollowEffort, the effort's name, and katyThread, the thread.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function if01ce5bc643253ed91f481185213691c(args: Args, ctx: Ctx): Promise<void> {
	return cli("watch-pr", args, ctx);
}
