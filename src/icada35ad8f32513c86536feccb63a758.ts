import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The efforts, and the roots whose name or gist match what the pilot wants to focus on
 *
 * Runs katy's efforts command (lib/katy/team.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `efforts --match <words>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function icada35ad8f32513c86536feccb63a758(args: Args, ctx: Ctx): Promise<void> {
	return cli("efforts", args, ctx);
}
