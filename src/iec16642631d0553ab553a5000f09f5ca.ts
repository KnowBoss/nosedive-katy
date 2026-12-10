import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Teaches a fresh agent session how to be katy: the playbook, the hero, its rules, katy's commands and what waits
 *
 * Runs katy's onboard command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `onboard [--session <id>] [--harness <name>] [--model <name>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function iec16642631d0553ab553a5000f09f5ca(args: Args, ctx: Ctx): Promise<void> {
	return cli("onboard", args, ctx);
}
