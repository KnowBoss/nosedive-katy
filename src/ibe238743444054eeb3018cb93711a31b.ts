import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Retitles a thread, katy's or the pilot's word, when its first message made a poor title; idempotent
 *
 * The pilot renames any thread through an app, katy's or their own, open or closed: idempotent (`changed`), not handed to katy, and the thread lists the new `title`, no longer `titleDerived`. Runs katy's thread-title command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"thread","title","at","changed"}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `thread-title <thread> <title> --pilot <user> [--device <id>] [--via <app>]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ibe238743444054eeb3018cb93711a31b(args: Args, ctx: Ctx): Promise<void> {
	return cli("thread-title", args, ctx);
}
