import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Gives a roster name its own worktree and agent branch in a repo, made on first use and kept between jobs: katy runs it before starting that subagent
 *
 * A worktree of the repo's checkout (`hero`, or a path in one) at `~/.nosedive/worktrees/agent/<name>.<sig>/<repo>`, on `nosedive/katy/agent/<name>.<sig>` with no upstream, its own git config `nosedive.agent`, `nosedive.agent-branch`, `nosedive.target` (`--target`, else the current effort's branch for the hero), `nosedive.public` (false for the hero and with `--private`) and `push.default=current`, and a brain, `.nosedive/local/CONTEXT.md`, git ignores; then the name gets it, as `--worktree` does, unless it is busy elsewhere. Prints `{"ok":true,"agent","home","assigned","worktree","branch","target","since"}`.
 *
 * @param args What `agent <name> --own <repo> [--target <branch>] [--private] [--feat <id>] [--dive <id>] [--pr <url>]` matched: `name`, `own`, `target`, `private`, `feat`, `dive` and `pr`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i733410b3387f5120b45c7ae2eb5f10d5(args: Args, ctx: Ctx): Promise<void> {
	return cli("agent", args, ctx);
}
