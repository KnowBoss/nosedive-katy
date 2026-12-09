import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Gives a roster name a worktree: katy runs it before starting that subagent
 *
 * Sets the worktree's own git config (`git config --worktree`): `nosedive.agent <name>`, `nosedive.agentSince`, and `nosedive.feat` / `nosedive.dive` when given. The name must be on the roster and idle elsewhere, the worktree one of the hero's (not its main checkout) with no other agent. Needs `extensions.worktreeConfig`; katy never sets repo-level config. Prints `{"ok":true,"agent","worktree","branch","feat","dive","since"}`.
 *
 * @param args What `agent <name> --worktree <path> [--feat <id>] [--dive <id>]` matched: `name`, `worktree`, `feat` and `dive`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i821e0f4b22525ea0866c1d059d7c63f7(args: Args, ctx: Ctx): Promise<void> {
	return cli("agent", args, ctx);
}
