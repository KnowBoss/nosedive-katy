import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Lists the pilot's brains, as katy:status does, without the rest of the status
 *
 * Runs katy's brain command with --list (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"brains"}, the live brain first, then the parked ones newest first, each as katy:status lists it; a brain it can't read leaves `brains` empty, with `brainsError`. Or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `brain --list` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ic8ddbc102a5a592aa544be9fc7a651d2(args: Args, ctx: Ctx): Promise<void> {
	return cli("brain", args, ctx);
}
