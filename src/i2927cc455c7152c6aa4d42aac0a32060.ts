import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy proposes work in a thread, for the pilot to approve or decline
 *
 * Runs katy's propose command (lib/katy/commands.ts) with its text read from `--text-file <path>` (a file in katy's drafts dir, `-` for stdin), so a long proposal stays one plain command line; the path reaches neither the command nor the thread. Prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `propose <session> --text-file <path> [--thread <id>] [--reply-to <id>]` matched.
 * @param ctx Where it runs, how it reads stdin, and how it prints.
 * @returns Nothing.
 */
export async function i2927cc455c7152c6aa4d42aac0a32060(args: Args, ctx: Ctx): Promise<void> {
	return cli("propose", args, ctx, "text");
}
