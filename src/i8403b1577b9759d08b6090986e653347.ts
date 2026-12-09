import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook install` (lib/katy/commands.ts): adds the compaction hooks to the hero's Claude Code settings. Prints
 * one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What the usage matched: `local`, `nosedive`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i8403b1577b9759d08b6090986e653347(args: Args, ctx: Ctx): Promise<void> {
	return cli("hook", { ...args, step: "install" }, ctx);
}
