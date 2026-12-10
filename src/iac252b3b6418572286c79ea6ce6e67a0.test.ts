import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { iac252b3b6418572286c79ea6ce6e67a0 as impl } from "./iac252b3b6418572286c79ea6ce6e67a0.ts";
import { iedfdb313c0a35978b30080f8a882c791 as pullImpl } from "./iedfdb313c0a35978b30080f8a882c791.ts";

test("assess --write <file> [--dry-run]", async () => {
	const hero = makeHero();
	const file = join(hero, "findings.md");
	writeFileSync(file, "- Nothing to compare yet.\n");
	assert.equal((await runImpl(impl, hero, { write: file })).json.code, "opt-in", "no Quality assessment section: nothing to write");
	writeFileSync(join(hero, "KATY.md"), "## Quality assessment\n\n- **Adopted**: 2026-11-01\n");
	assert.equal((await runImpl(impl, hero, { write: file })).json.code, "missing", "no pull yet");
	await pullImpl({ baselineUntil: "2026-11-01" } as never, { cwd: hero, out: () => undefined } as never);
	const dry = await runImpl(impl, hero, { write: file, dryRun: true });
	assert.equal(dry.json.ok, true);
	assert.match(dry.json.written.text, /^kind: katy:assessment$/m);
	assert.match(dry.json.written.text, /^ {2}headline:\n {4}merged: \{"period":null,"baseline":null\}$/m);
	writeFileSync(file, "- See https://example.com/leak\n");
	assert.equal((await runImpl(impl, hero, { write: file, dryRun: true })).json.code, "unsafe");
});
