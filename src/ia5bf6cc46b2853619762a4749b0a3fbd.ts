import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Rotates katy's conversation log: closed threads quiet for more than `--days` (3) move into a dated archive beside it
 *
 * Runs katy's log command with --rotate (lib/katy/rotate.ts, `rotateLog`) and prints its answer as one line of JSON: {"ok":true,"rotated":{"threads","events","archive","before","after","days"}}, the segment's path relative to the hero (null when nothing was due), or {"ok":false,"error","code","status"} with exit code 1 (`broken` for a log with a line that isn't JSON, `invalid` for a bad --days).
 *
 * @param args What `log --rotate [--days <n>]` matched: <n>.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing.
 */
export async function ia5bf6cc46b2853619762a4749b0a3fbd(args: Args, ctx: Ctx): Promise<void> {
	return cli("log", args, ctx);
}
