import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Lists katy's PR watches
 *
 * Runs katy's watch-pr command with --list (lib/katy/pr-watch.ts, `listWatches`): read only, open to all. Prints {"ok":true,"watches":[{"id","pr","host","number","thread","threadUrl","katyThread","katyThreadTitle","asked","createdAt","expiresAt","lastCheckedAt","nextCheckAt","replies","lastError"?,"onClose"?:{"to","title","via"}}],"mine","mineSkipped","standing","interval","maxInterval"}: `onClose`, for a watch with a home, is where it moves if that home closes (its oldest open follower, else the standing PR watches thread, `to` null while there is none).
 *
 * @param args What `watch-pr --list` matched: list.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function i035e1154a3425e5a821320cf3fa24205(args: Args, ctx: Ctx): Promise<void> {
	return cli("watch-pr", args, ctx);
}
