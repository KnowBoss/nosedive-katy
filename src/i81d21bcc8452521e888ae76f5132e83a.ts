import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Seats a katydid local job on a roster name while it runs: katydid runs it as the job starts
 *
 * Under started.json's lock, as katy's agent hooks take names, it picks and holds a seat in one step: `--seat` when it is on the roster and idle (not placed in a worktree, not held), else the first idle name, rested first; none idle holds nothing (`seat: null`, the job runs unseated). A repeat claim answers the job's own seat (`held: true`). The hold (`type: "katydid-job"`, `agentId` the job's id, `job: { id, title, thread, harness, pid }`) lives while `--pid`'s process runs, or an hour with no pid. Not a publishing command. Prints `{"ok":true,"job","seat","since","held"}`.
 *
 * @param args What `agent --job <id> --title <title> [--seat <name>] [--thread <id>] [--harness <name>] [--pid <pid>]` matched: `job`, `title`, `seat`, `thread`, `harness` and `pid`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i81d21bcc8452521e888ae76f5132e83a(args: Args, ctx: Ctx): Promise<void> {
	return cli("agent", args, ctx);
}
