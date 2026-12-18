import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ie7a5a5b340bf59baab6d6efba978bead as impl } from "./ie7a5a5b340bf59baab6d6efba978bead.ts";

test("watch-pr --drop <watch> --katy-thread <id>", async () => {
	const hero = makeHero();
	const none = await runImpl(impl, hero, { drop: "0123abcd", katyThread: "01a28700-0000-7000-8000-000000000001" });
	assert.deepEqual([none.failed, none.json.code], [true, "missing"]);
	const bad = await runImpl(impl, hero, { drop: "0123abcd", katyThread: "not-a-thread" });
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
});
