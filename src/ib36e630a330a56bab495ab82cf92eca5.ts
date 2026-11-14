import type { Args, Ctx } from "nosedive-core";
import { searchIndex, type SearchResult } from "./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts";

export function searchLines(results: SearchResult[]): string[] {
	return results.flatMap((result, index) => [
		...(index > 0 ? [""] : []),
		`repo ${result.repo} (${result.repoQuid})`,
		`quid ${result.quid}`,
		`path ${result.path}`,
		`gist ${result.gist}`,
		`excerpt ${result.excerpt}`,
	]);
}

/**
 * Searches Katy's full-text document index
 *
 * Treats the remaining command line as plain query words, safely searches the existing index (building it first when absent), and prints one stable block per ranked document.
 *
 * @param args What the usage matched: <words>.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 */
export async function ib36e630a330a56bab495ab82cf92eca5(args: Args, ctx: Ctx): Promise<void> {
	const words = args.words;
	const query = Array.isArray(words) ? words.join(" ") : String(words ?? "");
	for (const line of searchLines(await searchIndex(ctx, query))) ctx.out(line);
}
