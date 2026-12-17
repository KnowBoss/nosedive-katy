import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy tells the pilot something, optionally inside a thread
 *
 * Runs katy's say command (lib/katy/commands.ts) with its text read from `--text-file <path>` (`-` for stdin), so a long text stays one plain command line; the path reaches neither the command nor the thread. Prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `say <session> --text-file <path> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]` matched.
 * @param ctx Where it runs, how it reads stdin, and how it prints.
 * @returns Nothing.
 */
export async function i5e894f4e92615c7180768c08cba59f27(args: Args, ctx: Ctx): Promise<void> {
	return cli("say", args, ctx, "text");
}
