import type { Args, Ctx } from "nosedive-core";

/**
 * Prints which hero katy was run from
 *
 * Prints the directory of the hero that launched the action.
 *
 * @param args What the usage matched: nothing to bind.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 */
export async function i38a68c1859795c86aef80b8539420c3c(args: Args, ctx: Ctx): Promise<void> {
	void args;
	ctx.out(`katy ran from ${ctx.cwd}`);
}
