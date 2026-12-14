import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Moves the current effort, one with no meta.iteration, to iteration 1: its branch fast-forwards to a commit setting it, and <branch>.1 is created there
 *
 * Runs katy's iterate command (lib/katy/team.ts, lib/katy/iterate.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `iterate --start [--team-ready] [--dry-run]` matched: `--team-ready` is the pilot's word that every teammate on the effort runs katy 1.26.25 or later.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ibcbe40ac12ec5a82bae67aecafe6738f(args: Args, ctx: Ctx): Promise<void> {
	return cli("iterate", args, ctx);
}
