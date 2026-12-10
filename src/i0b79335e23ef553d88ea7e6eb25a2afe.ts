import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Starts a build record for what the pilot asked katy to build ("katy, build <thing>"): the thing as they said it, its
 * feat when katy already knows it, and katy's session. Its id is the date and 8 random hex digits, nothing from the
 * thing's text. Prints `{"ok":true,"build"}`.
 *
 * @param args What the usage matched: thing, feat, session.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i0b79335e23ef553d88ea7e6eb25a2afe(args: Args, ctx: Ctx): Promise<void> {
	return cli("build", { ...args, step: "start" }, ctx);
}
