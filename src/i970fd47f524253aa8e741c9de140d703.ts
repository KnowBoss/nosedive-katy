import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Adds one event to a build: `status`, `feat`, `dive`, `pr` (with `--state`, `--proof`, `--check`), `decision` (`--by`
 * who made it), `question` (open until `--state answered`), `friction` (`--owner` the cape, `--fix` its PR, or `--state
 * wontfix --why`), `look`, `difit` or `log`. A decision, question or friction item is updated by its key (`d1`, `q1`,
 * `f1`) as the text. Prints `{"ok":true,"build","key"}`.
 *
 * @param args What the usage matched: id, what, text, by, ref, state, proof, check, owner, fix, why.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i970fd47f524253aa8e741c9de140d703(args: Args, ctx: Ctx): Promise<void> {
	return cli("build", { ...args, step: "note" }, ctx);
}
