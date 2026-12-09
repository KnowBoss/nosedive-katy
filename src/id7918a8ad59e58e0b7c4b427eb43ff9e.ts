import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Lists the open build records, newest activity first (`--all`: closed ones too): each with its thing, status, feat
 * and how many PRs and friction items it holds. Prints `{"ok":true,"builds"}`.
 *
 * @param args What the usage matched: all.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function id7918a8ad59e58e0b7c4b427eb43ff9e(args: Args, ctx: Ctx): Promise<void> {
	return cli("build", { ...args, step: "list" }, ctx);
}
