import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Katy's subagent roster: each name idle or busy in a worktree, with its feat, dive and last activity
 *
 * The roster is `katy: { subagents: [...] }` in the hero's `.nosedive/local/config.yaml` (a missing one is made: 4 names; an `orchestrator: { subagents: [...] }` one is moved there on first read). A name is busy in the worktree whose own git config names it (`nosedive.agent`), with that worktree's branch, `nosedive.feat`, `nosedive.dive` and last activity; busy names first. Runs katy's agents command (lib/katy/commands.ts) and prints `{"ok":true,"roster","generated","migrated","config","worktreeConfig","limit"}`.
 *
 * @param args What `agents` matched: nothing to bind.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i22334122e9fa57a5a0c2900c9b26fd93(args: Args, ctx: Ctx): Promise<void> {
	return cli("agents", args, ctx);
}
