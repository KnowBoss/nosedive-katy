import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Assesses the hero's implementation repos on the cadence its KATY.md section opts into, against a pre-katy baseline: pulls the numbers through gh or az with no model, then commits katy's report, counts and links only, to the section's target branch
 *
 * Writes the report (lib/katy/assess.ts): katy's write-up from `<file>` checked (no secrets, quotes, code or foreign
 * links), the `katy:assessment` doc rendered with the last pull's numbers and committed with its KATY.md link on the section's target branch, never
 * forced; `--dry-run` prints it.
 *
 * @param args What `assess --write <file> [--dry-run]` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function iac252b3b6418572286c79ea6ce6e67a0(args: Args, ctx: Ctx): Promise<void> {
	return cli("assess", args, ctx);
}
