import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Makes a katy thread follow every PR an effort lists
 *
 * Runs katy's watch-pr command with --follow-effort (lib/katy/pr-watch.ts, `followEffort`): from the poller's next round, the thread follows each PR the effort's root lists (its current iteration's hero PR and work-prs), joining those listed later and leaving those dropped or closed; it gets a pointer per update, never the items. Prints {"ok":true,"effort","katyThread","existing":true|false}, or {"ok":false,"error","code","status"} with exit code 1 (`missing`, `no-thread`, `too-many`, `invalid`, `not-katy`).
 *
 * @param args What `watch-pr --follow-effort <effort> --katy-thread <id>` matched: followEffort, the effort's name, and katyThread, the thread.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i67e3e408fd2d5325a32a0697626eb46e(args: Args, ctx: Ctx): Promise<void> {
	return cli("watch-pr", args, ctx);
}
