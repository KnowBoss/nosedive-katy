import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Closes a thread: katy when it is done, or the pilot's Close anyway, which katy hears
 *
 * Runs katy's close command (lib/katy/commands.ts) with katy's finding read from `--text-file <path>` (a file in katy's drafts dir, `-` for stdin), as `--finding <text>` would give it, so a long finding stays one plain command line; the path reaches neither the command nor the thread. Prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `close <session> <thread> --text-file <path> [--since <id>] [--follow-up:<n> <json>]...` matched.
 * @param ctx Where it runs, how it reads stdin, and how it prints.
 * @returns Nothing.
 */
export async function i44943ffbec705961b7c0713a475f8264(args: Args, ctx: Ctx): Promise<void> {
	return cli("close", args, ctx, "finding");
}
