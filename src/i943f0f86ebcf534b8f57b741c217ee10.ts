import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The ready report: refuses with `not-ready` (`details.missing`) while a PR lacks Proof or a moot or check, a blocking
 * question is open, a dive is blocked, a friction item has no fix PR or reason, or nothing says what to look at; else
 * marks the build ready and prints `{"ok":true,"build","report"}`, the markdown katy sends the pilot once.
 *
 * @param args What the usage matched: id.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i943f0f86ebcf534b8f57b741c217ee10(args: Args, ctx: Ctx): Promise<void> {
	return cli("build", { ...args, step: "ready" }, ctx);
}
