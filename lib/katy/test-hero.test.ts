import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { test } from "node:test";
import { makeHero, removeDirs, tempDir } from "./test-hero.ts";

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

test("a dir that won't go leaves none of the rest behind, and its failure is reported", () => {
	const dirs = [tempDir("katy-stuck-"), tempDir("katy-next-"), tempDir("katy-last-")];
	const [stuck, ...rest] = dirs;
	const failed = removeDirs([...dirs], (dir, options) => {
		if (dir === stuck) throw Object.assign(new Error(`EBUSY: resource busy or locked, rmdir '${dir}'`), { code: "EBUSY" });
		rmSync(dir, options);
	});
	assert.deepEqual(failed.map((err) => err.message), [`EBUSY: resource busy or locked, rmdir '${stuck}'`]);
	assert.equal(existsSync(stuck), true);
	for (const dir of rest) assert.equal(existsSync(dir), false);
});
