import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * The same read-only audit, over the named directories too: each a work tree, or a folder of clones (a scratch directory)
 *
 * Runs katy's worktrees command (lib/katy/commands.ts, lib/katy/worktrees.ts) over its usual places (`~/.nosedive/worktrees`,
 * the hero's feats and other worktrees) and each of `dirs`: one that is a git work tree is one row, any other directory is a
 * folder whose directories and loose files are each a row, named `<folder>/<name>`. A directory that doesn't exist is
 * refused (`invalid`). Each row says whether its work is merged, superseded or merely pushed. It prints the totals, the
 * table and the removal commands in order; with `--json`, one line of JSON with the same rows. It fetches, pushes,
 * deletes and configures nothing.
 *
 * @param args What `worktrees <dirs>... --audit [--json]` matched: `dirs`, `audit`, and `json` for the JSON line.
 * @param ctx Where it runs (relative `dirs` are read from its cwd), and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i1f2ac156ec9259b0bb68e5bebe9f56b2(args: Args, ctx: Ctx): Promise<void> {
	return cli("worktrees", args, ctx, undefined, { table: true });
}
