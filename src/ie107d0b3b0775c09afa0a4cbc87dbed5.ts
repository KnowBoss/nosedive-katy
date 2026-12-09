import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Runs katy's `state save` (lib/katy/commands.ts): saves katy's live state to the pilot's state ref. Prints one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What the usage matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ie107d0b3b0775c09afa0a4cbc87dbed5(args: Args, ctx: Ctx): Promise<void> {
	return cli("state", { ...args, step: "save" }, ctx);
}
