import type { Args, Ctx } from "nosedive-core";
import { rpc } from "../lib/katy/cli.ts";

/**
 * Serves every katy command as JSON lines over stdio, with change events, for apps such as helm and the bridge
 *
 * Serves katy's command table as JSON lines over stdio (lib/katy/rpc.ts): one request per line, one answer per line, change events between.
 *
 * @param args What `rpc` matched.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function i7f0e715dfdf0532fb71d205e3c1d5c13(args: Args, ctx: Ctx): Promise<void> {
	return rpc(args, ctx);
}
