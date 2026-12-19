import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i92b5288526875e8daaa4db4fff7a10f5 as delegate } from "./i92b5288526875e8daaa4db4fff7a10f5.ts";

const FEAT = "01a29030-0000-7000-8000-0000000000f1";

// Through the CLI only its refusals: they come before any harness is asked or started (lib/katy/delegate.test.ts runs
// the rest with every spawn injected).
test("delegate <feat> [--harness <harness>] [--model <id>] [--tree <path>] [--thread <id>] [--seat <name>]", async () => {
	const hero = makeHero();
	const shell = { KATY_SESSION: undefined, KATY_TOKEN: undefined, NOSEDIVE_HERO: "" };
	// A feat, never free text.
	const free = await runImpl(delegate, hero, { feat: "01a29030-0000-7000-8000-00000000dead", harness: "codex" }, shell);
	assert.deepEqual([free.failed, free.json.code], [true, "no-feat"]);
	writeFileSync(join(hero, "kb", `${FEAT}.md`), `---\nkind: feat\nid: ${FEAT}\nname: tiny\ngist: "A feat"\n---\n\n# Tiny\n`);
	// Never the hero's main checkout.
	const main = await runImpl(delegate, hero, { feat: FEAT, harness: "codex", tree: hero }, shell);
	assert.deepEqual([main.failed, main.json.code], [true, "main-checkout"]);
	// An unknown harness.
	const unknown = await runImpl(delegate, hero, { feat: FEAT, harness: "claude" }, shell);
	assert.deepEqual([unknown.failed, unknown.json.code], [true, "invalid"]);
});
