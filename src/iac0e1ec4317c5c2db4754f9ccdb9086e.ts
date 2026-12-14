import type { Args, Ctx } from "nosedive-core";
import { cli } from "../lib/katy/cli.ts";

/**
 * Find work's categories for the current effort, the hero mode or no effort
 *
 * An effort's own `meta.find-work` list, else its stage's defaults (design, implement, verify, evaluate); only tidy in the hero mode (`--effort hero`, or its old name `main`, or the checkout on the trunk); the default six on a branch no effort claims. With `--effort`, that effort as HEAD's or the trunk's roots list it. Prints `{"ok":true,"effort","heroPr","stage","mode","categories":[{"key","label","hint"}]}`.
 *
 * @param args What `find-work-categories [--effort <name>]` matched: `effort`.
 * @param ctx Where it runs, and how it prints.
 * @returns Nothing; it throws to fail.
 */
export async function iac0e1ec4317c5c2db4754f9ccdb9086e(args: Args, ctx: Ctx): Promise<void> {
	return cli("find-work-categories", args, ctx);
}
