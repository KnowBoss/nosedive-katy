import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Runs katy's `state compact` (lib/katy/commands.ts): compacts the pilot's state ref, on their word. Prints one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What the usage matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ib312e601412758b4a4c8de1af34f3df7(args: Args, ctx: Ctx): Promise<void> {
	return cli("state", { ...args, step: "compact" }, ctx);
}
