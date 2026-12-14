import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The pilot asks katy to switch to another effort, or the hero (no effort; an older app's main still works)
 *
 * Runs katy's effort-switch command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `effort-switch <to> --pilot <user> [--from <name>] [--branch <branch>] [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i6db3d82ce50c535c976f417f422227a8(args: Args, ctx: Ctx): Promise<void> {
	return cli("effort-switch", args, ctx);
}
