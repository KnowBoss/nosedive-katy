import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Retitles a thread, katy's or the pilot's word, when its first message made a poor title; idempotent
 *
 * Katy retitles a thread, open or closed, as its session: idempotent (`changed`), and the thread lists the new `title`, no longer `titleDerived`. Runs katy's thread-title command (lib/katy/commands.ts) and prints its answer as one line of JSON: {"ok":true,"thread","title","at","changed"}, or {"ok":false,"error","code","status"} with exit code 1.
 *
 * @param args What `thread-title <session> <thread> <title>` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i83d6a7beffbe5ea29f593248e6702e8f(args: Args, ctx: Ctx): Promise<void> {
	return cli("thread-title", args, ctx);
}
