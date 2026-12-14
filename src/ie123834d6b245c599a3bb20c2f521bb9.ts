import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy moves a thread to an effort (or the hero, no effort), or to its feat's effort once the feat is clear; idempotent
 *
 * Runs katy's retag command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,...}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `retag <session> <thread> <effort>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ie123834d6b245c599a3bb20c2f521bb9(args: Args, ctx: Ctx): Promise<void> {
	return cli("retag", args, ctx);
}
