import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { if50428cf5e2c5ff08279b08e26911fd6 as presence } from "./if50428cf5e2c5ff08279b08e26911fd6.ts";
import { i5634fd2ac27a5c3e8732db5c7254f11e as status } from "./i5634fd2ac27a5c3e8732db5c7254f11e.ts";

test("presence", async () => {
	const hero = makeHero();
	const none = (await runImpl(presence, hero)).json;
	assert.equal(none.presence.presence, "here", "no presence set yet: the pilot is here");
	assert.equal(none.presence.since, null);
	assert.match(none.presence.rules, /one at a time/);
	await runImpl(connect, hero, { session: "s1" });
	// Reading stays open to katy's session, and status carries it too.
	assert.equal((await runImpl(presence, hero)).json.presence.presence, "here");
	assert.equal((await runImpl(status, hero)).json.presence.presence, "here");
});
