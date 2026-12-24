import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Hands a feat to an external harness (opencode or codex) in one command: the brief built mechanically, run detached in the feat's tree on a roster seat, usage limits slept off and resumed, the report in the run's folder
 *
 * Runs katy's delegate command (lib/katy/commands.ts, lib/katy/delegate.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `delegate <feat> ...` matched: `feat`, and `harness`, `model`, `tree`, `thread` and `seat` when given.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i92b5288526875e8daaa4db4fff7a10f5(args: Args, ctx: Ctx): Promise<void> {
	return cli("delegate", args, ctx);
}
