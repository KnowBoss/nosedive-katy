import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Prints one build record folded from its events (`build`) and as markdown (`text`): what katy rereads after a
 * compaction. Fails with `missing` for an unknown id.
 *
 * @param args What the usage matched: id.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function iea52d00fff965293b6930a2da929df16(args: Args, ctx: Ctx): Promise<void> {
	return cli("build", { ...args, step: "show" }, ctx);
}
