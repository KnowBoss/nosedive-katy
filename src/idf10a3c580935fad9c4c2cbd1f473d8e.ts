import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy asks the pilot a question with buttons, each option a minted id
 *
 * Runs katy's ask command (lib/katy/commands.ts) with its question read from `--text-file <path>` (`-` for stdin), so a long question stays one plain command line; its options stay arguments, and the path reaches neither the command nor the thread. Prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `ask <session> --text-file <path> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>]` matched.
 * @param ctx Where it runs, how it reads stdin, and how it prints.
 * @returns Nothing.
 */
export async function idf10a3c580935fad9c4c2cbd1f473d8e(args: Args, ctx: Ctx): Promise<void> {
	return cli("ask", args, ctx, "question");
}
