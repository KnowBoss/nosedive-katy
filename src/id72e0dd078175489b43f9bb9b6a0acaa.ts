import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Another session in the hero hands katy its notes
 *
 * Runs katy's handoff command (lib/katy/commands.ts): queues the notes for katy as a `handoff`, never as the pilot's word, and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1. A `<text>` of `-` reads the notes from stdin, so notes full of quotes and backticks never pass through a shell's quoting.
 *
 * @param args What `handoff <text> --from <label>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function id72e0dd078175489b43f9bb9b6a0acaa(args: Args, ctx: Ctx): Promise<void> {
	return cli("handoff", args.text === "-" ? { ...args, text: await ctx.stdin().catch(() => "") } : args, ctx);
}
