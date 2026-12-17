import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Another session in the hero hands katy its notes
 *
 * Runs katy's handoff command (lib/katy/commands.ts) with its notes read from `--text-file <path>` (a file in katy's drafts dir, `-` for stdin), so long notes stay one plain command line with no heredoc; the path reaches neither the command nor the handoff. Prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `handoff --text-file <path> --from <label>` matched.
 * @param ctx Where it runs, how it reads stdin, and how it prints.
 * @returns Nothing.
 */
export async function ied0b781661d65f7f8313f99a524a68e3(args: Args, ctx: Ctx): Promise<void> {
	return cli("handoff", args, ctx, "text");
}
