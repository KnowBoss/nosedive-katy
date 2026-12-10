import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * A read-only preflight of the pilot's local setup for katy: each item ok, missing or unknown, with the exact fix; it changes nothing
 *
 * Runs katy's doctor command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `doctor [--harness <name>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ic362d20718265326b9c19190e92f3c7c(args: Args, ctx: Ctx): Promise<void> {
	return cli("doctor", args, ctx);
}
