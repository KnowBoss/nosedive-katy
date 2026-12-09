import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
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
