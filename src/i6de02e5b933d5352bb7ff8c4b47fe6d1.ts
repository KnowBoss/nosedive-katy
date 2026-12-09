import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Names who asks for an approval, for an app's approve hook: KATY, the roster name of the worktree a command runs in, else a subagent of KATY; with its feat and dive
 *
 * `--cwd` is where the gated command runs (the hook resolves `git -C`, `NOSEDIVE_HERO=` and a plain `cd`); a subject repo
 * under a worktree's `workspace/` counts as that worktree. The claiming session with no agent id is KATY; otherwise the
 * worktree's `nosedive.agent`, else "a subagent of KATY"; a session that is not katy's by its short id. The feat is the
 * worktree's `nosedive.feat`, else the dive's; the dive is `--dive` (as a land or bail names it), else `nosedive.dive`,
 * else the dive branch on deck. Prints `{"ok":true,"name","long","kind","agent","feat","dive","worktree","katy"}`.
 *
 * @param args What the usage matched: `cwd`, `session`, `agentId`, `agentType`, `dive`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i6de02e5b933d5352bb7ff8c4b47fe6d1(args: Args, ctx: Ctx): Promise<void> {
	return cli("asker", args, ctx);
}
