import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Records the pilot's "Confirm all shown" on a review screen of their own rules (katy-rules-reengage)
 *
 * `<screen>` is a screen's id from onboard's `katyRules.review.screens`: it confirms exactly what that screen showed (only
 * what changed since the pilot's last sign-off), and is `unknown` once either KATY.md changed. Once nothing is unresolved, katy records the
 * pilot's sign-off as `rules <session> <ids>...` does. Prints `{"ok":true,"confirmed","unknown","open","signoff"}`.
 *
 * @param args What the usage matched: `session`, `review`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i4bf86392f639559c9b78c081b8fc6dfb(args: Args, ctx: Ctx): Promise<void> {
	return cli("rules", args, ctx);
}
