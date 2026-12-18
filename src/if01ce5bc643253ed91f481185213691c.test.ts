import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { if01ce5bc643253ed91f481185213691c as impl } from "./if01ce5bc643253ed91f481185213691c.ts";

test("watch-pr --unfollow-effort <effort> --katy-thread <id>", async () => {
	const hero = makeHero();
	const none = await runImpl(impl, hero, { unfollowEffort: "alpha", katyThread: "01a28700-0000-7000-8000-000000000001" });
	assert.deepEqual([none.failed, none.json.code], [true, "missing"]);
	const bad = await runImpl(impl, hero, { unfollowEffort: "alpha", katyThread: "not-a-thread" });
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
});
