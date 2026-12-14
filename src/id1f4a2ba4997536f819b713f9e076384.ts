import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The current effort's PR through gh or az: shows it, ensures it exists and is described, lists open PRs, records one on an effort, or uploads an image for it
 *
 * Runs katy's pr command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `pr --attach <number> [--effort <name>] [--as-lead]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function id1f4a2ba4997536f819b713f9e076384(args: Args, ctx: Ctx): Promise<void> {
	return cli("pr", args, ctx);
}
