import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { i7c9097d21a475ad0a07ff678f9977ba5 as install } from "./i7c9097d21a475ad0a07ff678f9977ba5.ts";

test("hook install --automode [--dry-run]: the hero's autoMode into the user's settings, through CLAUDE_CONFIG_DIR", async () => {
	const hero = makeHero();
	const source = { environment: ["$defaults"], allow: ["$defaults", "Read"], soft_deny: ["$defaults"], hard_deny: ["Delete"] };
	mkdirSync(join(hero, ".claude"), { recursive: true });
	writeFileSync(join(hero, ".claude", "automode.json"), JSON.stringify(source));
	const config = tempDir("katy-automode-impl-");
	const file = join(config, "settings.json");
	writeFileSync(file, '{"model":"opus"}');
	const env = { CLAUDE_CONFIG_DIR: config };

	const dry = (await runImpl(install, hero, { automode: true, dryRun: true }, env)).json;
	assert.deepEqual([dry.ok, dry.changed, dry.dryRun, dry.backup], [true, true, true, null]);
	assert.equal(readFileSync(file, "utf8"), '{"model":"opus"}');

	const first = (await runImpl(install, hero, { automode: true }, env)).json;
	assert.deepEqual([first.ok, first.changed, first.restart, first.file], [true, true, true, file]);
	assert.deepEqual(first.keys.added, ["environment", "allow", "soft_deny", "hard_deny"]);
	assert.match(first.backup, /settings\.json\.bak-\d{8}T\d{6}Z$/);
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { model: "opus", autoMode: source });

	const second = (await runImpl(install, hero, { automode: true }, env)).json;
	assert.deepEqual([second.ok, second.changed, second.backup], [true, false, null]);

	writeFileSync(file, "{ nope");
	const bad = await runImpl(install, hero, { automode: true }, env);
	assert.deepEqual([bad.failed, bad.json.ok, bad.json.code], [true, false, "invalid-settings"]);
	assert.equal(readFileSync(file, "utf8"), "{ nope");
});
