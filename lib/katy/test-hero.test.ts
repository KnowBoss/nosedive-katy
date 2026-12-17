import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { makeHero, tempDir } from "./test-hero.ts";

// Test heroes and temp dirs are removed after the test that made them, so runs leave nothing in the OS temp dir.
let hero = "";
let dir = "";

test("a test's hero and temp dirs are there while it runs", () => {
	hero = makeHero();
	dir = tempDir("katy-temp-");
	assert.ok(existsSync(hero) && existsSync(dir));
});

test("and gone after it", () => {
	assert.ok(hero && dir);
	assert.equal(existsSync(hero), false);
	assert.equal(existsSync(dir), false);
});

test("a dir re-created after its test (a late write) is still gone when the process exits", () => {
	// A test process of its own: one test makes a dir, the next re-creates it after the first's cleanup, as a late async write would.
	const helper = pathToFileURL(join(import.meta.dirname, "test-hero.ts")).href;
	const code = `import { mkdirSync, writeFileSync } from "node:fs"; import { join } from "node:path"; import { test } from "node:test"; import { tempDir } from ${JSON.stringify(helper)};
let dir = ""; test("make", () => { dir = tempDir("katy-temp-"); }); test("late write", () => { mkdirSync(dir); writeFileSync(join(dir, "late"), "x"); console.log("DIR=" + dir); });`;
	const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8" });
	assert.equal(run.status, 0, run.stdout + run.stderr);
	const dir = /DIR=(\S+)/.exec(run.stdout)?.[1];
	assert.ok(dir, run.stdout);
	assert.equal(existsSync(dir), false);
	assert.equal(existsSync(dirname(dir)), false, "the process's private temp dir is gone too");
	assert.match(basename(dirname(dir)), /^katy-test-/);
});
