import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Gives a roster name a worktree: katy runs it before starting that subagent
 *
 * A hero worktree: sets its own git config (`git config --worktree`): `nosedive.agent <name>`, `nosedive.agentSince`, and `nosedive.feat` / `nosedive.dive` / `nosedive.pr` when given; needs `extensions.worktreeConfig` (katy never sets repo-level config). Any other git work tree (a cape clone, a dock): recorded in the main checkout's `.nosedive/local/katy/agents.json` with its repo (origin URL) and branch. The name must be on the roster and idle elsewhere, the work tree free of any other agent and not the hero's main checkout. Prints `{"ok":true,"agent","worktree","branch","repo","pr","external","feat","dive","since"}`.
 *
 * @param args What `agent <name> --worktree <path> [--feat <id>] [--dive <id>] [--pr <url>]` matched: `name`, `worktree`, `feat`, `dive` and `pr`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i43726ee25e35542b973579f2df716ba2(args: Args, ctx: Ctx): Promise<void> {
	return cli("agent", args, ctx);
}
