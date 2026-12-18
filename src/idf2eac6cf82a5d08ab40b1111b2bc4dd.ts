import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Marks a roster name waiting on background work of its own: the agent runs it before it ends its turn on a long job
 *
 * The name must be on the roster and busy (held by katy's agent hooks, or placed in a worktree); `what` is one line ("VM booting", "CI on 1c4dcf6"). `katy:agents` shows it `waiting: { what, since }`, never idle, and find work never offers it, until its next activity (for a subagent katy's hooks hold, activity after its stop), its stop with nothing of its own running, its `--done`, or the waiting timeout (KATY.md `Waiting timeout`, 30 minutes by default), which turns it idle with a note. Prints `{"ok":true,"agent","waiting":{"what","since"}}`.
 *
 * @param args What `agent <name> --waiting <what>` matched: `name` and `waiting`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function idf2eac6cf82a5d08ab40b1111b2bc4dd(args: Args, ctx: Ctx): Promise<void> {
	return cli("agent", args, ctx);
}
