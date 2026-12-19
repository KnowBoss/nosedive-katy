import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i23028add388e539f9618e93963f1a81f as list } from "./i23028add388e539f9618e93963f1a81f.ts";

const Z = "00000000-0000-7400-8000-000000000004";
const ROOT = "kb/01a25325-0000-7000-8000-000000000001.md";

test("zerostars [--feat <feat>]", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ROOT), `---\nkind: hero\nid: 01a25325-0000-7000-8000-000000000001\nname: testhero\ngist: "A hero"\nscopes:\n  - ${Z}: {}\n---\n\n# testhero\n`);
	mkdirSync(join(hero, "kb"), { recursive: true });
	writeFileSync(join(hero, "kb", `${Z}.md`), `---\nkind: memo\nid: ${Z}\nname: hero-one\ngist: "the hero's first"\n---\n\n# Hero one\n`);
	const shell = { KATY_SESSION: undefined, KATY_TOKEN: undefined, NOSEDIVE_HERO: "" };
	// Katy's own: zerostar.io's (katy's list before a refresh), then the hero's, each with tier and source.
	const { json } = await runImpl(list, hero, {}, shell);
	assert.equal(json.ok, true);
	assert.deepEqual(json.zerostars.at(-1), { id: Z, name: "hero-one", gist: "the hero's first", tier: 4, source: "hero", scopedBy: { id: "01a25325-0000-7000-8000-000000000001", name: "testhero" }, link: `kb/${Z}.md`, from: "root" }, "the hero root lives in kb/, its own folder");
	assert.ok(json.zerostars.slice(0, -1).every((z: { tier: number; source: string }) => z.tier === 0 && z.source === "zerostar.io"));
	assert.deepEqual([json.vendored, json.feat, json.effort], [null, null, null]);
	// --feat: an unknown one is refused.
	const unknown = await runImpl(list, hero, { feat: "01a25325-0000-7000-8000-00000000dead" }, shell);
	assert.deepEqual([unknown.failed, unknown.json.code], [true, "no-feat"]);
});
