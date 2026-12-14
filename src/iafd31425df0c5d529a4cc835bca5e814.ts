import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Records an approval card for a tool call the harness would prompt for, for brij to show: who asks (unverified), what, the ask rule it looks like and its grade
 *
 * Runs katy's approval-request command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `approval-request <tool> --cwd <dir> [--input <json>] [--session <id>] [--agent-id <id>] [--agent-type <type>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function iafd31425df0c5d529a4cc835bca5e814(args: Args, ctx: Ctx): Promise<void> {
	return cli("approval-request", args, ctx);
}
