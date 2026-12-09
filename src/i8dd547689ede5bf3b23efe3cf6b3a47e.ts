import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Shows the pilot's sign-off a commit's Nosedive-Katy trailer names: pilot, session, time and the rule set they resolved
 *
 * `<digest>` is the 16 hex digits of a `Nosedive-Katy:` trailer, a digest of the whole sign-off record. Katy finds it in
 * its conversation (this machine's, merged with the pilot's state ref by `katy:restore-state`). Prints
 * `{"ok":true,"signoff":{...}}`, or fails with `missing` (not here) or `invalid` (not a digest).
 *
 * @param args What the usage matched: `digest`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i8dd547689ede5bf3b23efe3cf6b3a47e(args: Args, ctx: Ctx): Promise<void> {
	return cli("signoff", args, ctx);
}
