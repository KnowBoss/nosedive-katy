import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Watches a PR comment thread (or a whole PR) on GitHub or Azure DevOps for replies, into a katy thread
 *
 * Runs katy's watch-pr command (lib/katy/pr-watch.ts, `addWatch`): reads the PR once through gh or az, so what is there is seen and the thread's opener known, and stores the watch for a named app's katy:rpc to poll. Prints {"ok":true,"watch":{...},"existing":false}, or {"ok":false,"error","code","status"} with exit code 1 (`invalid`, `unreachable`, `closed`, `no-thread`, `no-comment-thread`, `too-many`, `not-katy`).
 *
 * @param args What `watch-pr <url> --katy-thread <id> [--thread <comment-thread>] [--asked <user>] [--days <n>]` matched: url, katyThread, thread, asked, days.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i3696c75833f55c1090b3079679426dcc(args: Args, ctx: Ctx): Promise<void> {
	return cli("watch-pr", args, ctx);
}
