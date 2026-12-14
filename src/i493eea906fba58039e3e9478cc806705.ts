import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Ends the current effort's iteration: compacts its iteration branch onto the effort's branch with a plain fast-forward push, creates the next iteration branch and moves the checkout onto it
 *
 * Runs katy's iterate command (lib/katy/team.ts, lib/katy/iterate.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `iterate [--dry-run]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i493eea906fba58039e3e9478cc806705(args: Args, ctx: Ctx): Promise<void> {
	return cli("iterate", args, ctx);
}
