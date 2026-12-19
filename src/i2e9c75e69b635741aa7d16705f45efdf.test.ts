import assert from "node:assert/strict";
import { test } from "node:test";
import type { Args, Ctx } from "nosedive-core";
import { makeHero } from "../lib/katy/test-hero.ts";
import { i2e9c75e69b635741aa7d16705f45efdf as print } from "./i2e9c75e69b635741aa7d16705f45efdf.ts";

/** What the impl prints, line by line. */
async function run(cwd: string, args: Args) {
	const out: string[] = [];
	const ctx = { cwd, out: (text: string) => void out.push(text), err: () => undefined, stdin: async () => "", capes: [] } as unknown as Ctx;
	const was = process.env.NOSEDIVE_HERO;
	process.env.NOSEDIVE_HERO = "";
	try {
		await print(args, ctx);
	} finally {
		if (was === undefined) delete process.env.NOSEDIVE_HERO;
		else process.env.NOSEDIVE_HERO = was;
	}
	return out;
}

test("zerostars --print [--feat <feat>]", async () => {
	const hero = makeHero();
	// The block itself, as markdown, for a brief to open with.
	const [text] = await run(hero, { print: true });
	assert.match(String(text), /^## Zerostars\n/);
	assert.match(String(text), /### From zerostar\.io/);
	// --json: the same text in one line of JSON.
	const [json] = await run(hero, { print: true, json: true });
	assert.equal(JSON.parse(String(json)).text, text);
});
