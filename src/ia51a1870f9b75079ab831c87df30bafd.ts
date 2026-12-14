import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot's Allow or Deny on an approval card, from their app's own katy:rpc only; recorded for katy as approval does
 *
 * Runs katy's approval-decide command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approval-decide <approval> <outcome> [--pilot <user>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ia51a1870f9b75079ab831c87df30bafd(args: Args, ctx: Ctx): Promise<void> {
	return cli("approval-decide", args, ctx);
}
