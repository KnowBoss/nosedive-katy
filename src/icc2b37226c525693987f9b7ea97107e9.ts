import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Records the pilot's word on their own rules for this katy session, and their sign-off once every rule is resolved
 *
 * `--confirm` takes rule ids from onboard's `katyRules.conflicts`: each holds for the session holding katy, and no longer
 * (a new session asks again; a compaction's reconnect of the same one keeps them). Once nothing is unresolved, katy
 * records the pilot's sign-off: pilot, session, time, the resolved core, hero and pilot rules and their digest, with the
 * claim and in the conversation. Prints `{"ok":true,"confirmed","unknown","open","signoff"}`.
 *
 * @param args What the usage matched: `session`, `confirm`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function icc2b37226c525693987f9b7ea97107e9(args: Args, ctx: Ctx): Promise<void> {
	return cli("rules", args, ctx);
}
