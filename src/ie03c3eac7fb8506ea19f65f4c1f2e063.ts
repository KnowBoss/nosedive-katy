import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Archives the live brain unchanged, before katy's session compacts it
 *
 * Runs katy's brain command with --archive (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"archive","lines","host"}, the archive's path relative to the hero and the machine it is local to, or {"ok":false,"error","code","status"} with exit code 1 (`no-brain` when there is no live BRAIN.md).
 *
 * @param args What `brain --archive` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ie03c3eac7fb8506ea19f65f4c1f2e063(args: Args, ctx: Ctx): Promise<void> {
	return cli("brain", args, ctx);
}
