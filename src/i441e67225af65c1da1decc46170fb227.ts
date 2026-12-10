import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Records the pilot's word on their own rules, and their sign-off once every rule is resolved; it carries to later sessions while the rules stay as signed
 *
 * The ids (`<ids>...`) are rules from onboard's `katyRules.conflicts`, confirmed: each is kept with the claim of the session holding katy
 * (a compaction's reconnect keeps them); a rule the pilot's last sign-off signed as it is now carries without one. Once nothing is unresolved, katy
 * records the pilot's sign-off: pilot, session, time, the resolved core, hero and pilot rules and their digest, with the
 * claim and in the conversation. Prints `{"ok":true,"confirmed","unknown","open","signoff"}`.
 *
 * @param args What the usage matched: `session`, `ids`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i441e67225af65c1da1decc46170fb227(args: Args, ctx: Ctx): Promise<void> {
	return cli("rules", args, ctx);
}
