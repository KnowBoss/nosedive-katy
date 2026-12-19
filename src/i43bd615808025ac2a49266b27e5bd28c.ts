import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Vendors zerostar.io's zerostars into the hero: their full text under .nosedive/zerostars/, with the refresh date and source
 *
 * Runs katy's zerostars command (lib/katy/commands.ts, lib/katy/zerostar-tiers.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `zerostars --refresh` matched: `refresh`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i43bd615808025ac2a49266b27e5bd28c(args: Args, ctx: Ctx): Promise<void> {
	return cli("zerostars", args, ctx);
}
