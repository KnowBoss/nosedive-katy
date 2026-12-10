import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy settles its open question from the pilot's typed answer: the pilot's pick, via text, linked to their message; the pilot can undo it
 *
 * Runs katy's settle command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `settle <session> <question> <option> --from <message>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function idd4578286aa75a52bd131013473d29fe(args: Args, ctx: Ctx): Promise<void> {
	return cli("settle", args, ctx);
}
