import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * A read-only audit of the worktrees and clones agents leave behind: each one's repo and branch, changes, unpushed commits, PR and agent, and whether it is safe to delete, with the command that removes it
 *
 * Runs katy's worktrees command (lib/katy/commands.ts, lib/katy/worktrees.ts) over every directory and loose file under
 * `~/.nosedive/worktrees`, every hero worktree under `.nosedive/local/feats/` and every other hero worktree, and prints
 * the totals, the table (one row each, with its verdict SAFE, KEEP or CHECK and the reason) and the removal commands in
 * order; with `--json`, one line of JSON with the same rows. It fetches, pushes, deletes and configures nothing.
 *
 * @param args What `worktrees --audit [--json]` matched: `audit`, and `json` for the JSON line.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function iee32e77e1b925d0aaf10d262c2441c72(args: Args, ctx: Ctx): Promise<void> {
	return cli("worktrees", args, ctx, undefined, { table: true });
}
