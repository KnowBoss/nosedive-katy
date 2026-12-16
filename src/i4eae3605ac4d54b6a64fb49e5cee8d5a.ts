import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The current effort's PR through gh or az: shows it, ensures it exists and is described by its effort's root doc, lists open PRs, records one on an effort, uploads an image for it, or asks the pilot about new reviews on their open PRs
 *
 * Runs katy's pr command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `pr --attach <number> [--effort <name>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i4eae3605ac4d54b6a64fb49e5cee8d5a(args: Args, ctx: Ctx): Promise<void> {
	return cli("pr", args, ctx);
}
