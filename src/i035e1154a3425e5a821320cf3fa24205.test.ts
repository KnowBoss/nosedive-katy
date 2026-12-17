import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i035e1154a3425e5a821320cf3fa24205 as impl } from "./i035e1154a3425e5a821320cf3fa24205.ts";

test("watch-pr --list", async () => {
	const { json, failed } = await runImpl(impl, makeHero(), { list: true });
	assert.equal(failed, false);
	assert.deepEqual([json.ok, json.watches, json.interval, json.maxInterval], [true, [], 5, 30]);
});
