import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i64b63fd77501565dbca80f7d8dc9b8b1 as migrate } from "./i64b63fd77501565dbca80f7d8dc9b8b1.ts";

const ROOT = "kb/01a25325-0000-7000-8000-000000000001.md";
const Z = "00000000-0000-7400-8000-000000000004";
const KB = "00000000-0000-7003-8000-000000000009";

test("zerostars --migrate [--feats] [--dry-run]", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, ROOT), `---\nkind: hero\nid: 01a25325-0000-7000-8000-000000000001\nname: testhero\ngist: "A hero"\nlinks:\n  - kb/${Z}.md:\n      rel: zerostar\n  - kb/${KB}.md:\n      rel: zerostar.feat\n---\n\n# testhero\n`);
	const shell = { KATY_SESSION: undefined, KATY_TOKEN: undefined, NOSEDIVE_HERO: "" };
	const dry = (await runImpl(migrate, hero, { migrate: true, dryRun: true }, shell)).json;
	assert.deepEqual([dry.dryRun, dry.migrated[0].scoped], [true, [Z]]);
	assert.ok(readFileSync(join(hero, ROOT), "utf8").includes("rel: zerostar\n"), "nothing written");
	const done = (await runImpl(migrate, hero, { migrate: true }, shell)).json;
	assert.deepEqual([done.migrated[0].scoped, done.migrated[0].kept.map((k: { id: string }) => k.id)], [[Z], [KB]]);
	assert.equal(readFileSync(join(hero, ROOT), "utf8"), `---\nkind: hero\nid: 01a25325-0000-7000-8000-000000000001\nname: testhero\ngist: "A hero"\nscopes:\n  - ${Z}: {}\nlinks:\n  - kb/${KB}.md:\n      rel: zerostar.feat\n---\n\n# testhero\n`);
	// --feats: the standing feat too, on the pilot's word.
	await runImpl(migrate, hero, { migrate: true, feats: true }, shell);
	assert.ok(readFileSync(join(hero, ROOT), "utf8").includes(`scopes:\n  - ${Z}: {}\n  - ${KB}: {}\n---`));
});
