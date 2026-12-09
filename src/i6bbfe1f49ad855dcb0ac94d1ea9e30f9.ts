import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Closes a build once the pilot has merged or dropped its work; `build list` no longer shows it. Prints
 * `{"ok":true,"build"}`.
 *
 * @param args What the usage matched: id, reason.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i6bbfe1f49ad855dcb0ac94d1ea9e30f9(args: Args, ctx: Ctx): Promise<void> {
	return cli("build", { ...args, step: "close" }, ctx);
}
