import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Runs katy's `hook install` (lib/katy/commands.ts): puts the hero's .claude/automode.json into the user's Claude Code settings. Prints
 * one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What the usage matched: `automode`, `dry-run`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i7c9097d21a475ad0a07ff678f9977ba5(args: Args, ctx: Ctx): Promise<void> {
	return cli("hook", { ...args, step: "install" }, ctx);
}
