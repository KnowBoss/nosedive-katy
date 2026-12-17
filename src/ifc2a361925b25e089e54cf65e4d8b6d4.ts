import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * One thread's history by id, from the live log or else katy's log archive, read only
 *
 * Runs katy's log command with --thread (lib/katy/rotate.ts, `threadHistory`) and prints its answer as one line of JSON: {"ok":true,"thread","items","archived"}, `archived` the segment it was read from (null when live), or {"ok":false,"error","code","status"} with exit code 1 (`missing` for a thread in neither).
 *
 * @param args What `log --thread <thread>` matched: <thread>.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ifc2a361925b25e089e54cf65e4d8b6d4(args: Args, ctx: Ctx): Promise<void> {
	return cli("log", args, ctx);
}
