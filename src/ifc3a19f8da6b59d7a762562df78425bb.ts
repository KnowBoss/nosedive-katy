import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Switches to an effort or the hero (no effort; main still works), makes one, hands efforts over by a dash, retires one whose PR merged, or checks a dive against its effort's stage
 *
 * Runs katy's effort command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `effort --new <name> [--branch <branch>] [--lead <lead>] [--pilot <pilot>] [--from <effort>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ifc3a19f8da6b59d7a762562df78425bb(args: Args, ctx: Ctx): Promise<void> {
	return cli("effort", args, ctx);
}
