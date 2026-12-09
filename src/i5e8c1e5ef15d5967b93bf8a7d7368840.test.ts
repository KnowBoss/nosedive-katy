import assert from "node:assert/strict";
import { test } from "node:test";
import { appToken, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { ia904664b20c65f73bebe51bc42a7a6b8 as connect } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";
import { i5e8c1e5ef15d5967b93bf8a7d7368840 as setPresence } from "./i5e8c1e5ef15d5967b93bf8a7d7368840.ts";
import { if50428cf5e2c5ff08279b08e26911fd6 as presence } from "./if50428cf5e2c5ff08279b08e26911fd6.ts";

test("presence <presence> [--pilot <user>] [--device <id>] [--via <app>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	// Katy's own session never sets it: only the pilot leaves stop.
	const bySession = await runImpl(setPresence, hero, { presence: "stop", pilot: "dan" });
	assert.equal(bySession.failed, true);
	assert.equal(bySession.json.code, "not-pilot");
	// A stray process (neither katy nor a running app) is refused by the one-writer guard.
	const stray = await runImpl(setPresence, hero, { presence: "away", pilot: "dan" }, { KATY_SESSION: undefined, KATY_TOKEN: undefined });
	assert.equal(stray.json.code, "not-katy");
	const app = { KATY_SESSION: undefined, KATY_TOKEN: appToken(hero, "brij") };
	const away = (await runImpl(setPresence, hero, { presence: "afk", pilot: "dan", via: "brij" }, app)).json;
	assert.equal(away.presence.presence, "away", "afk is away");
	assert.equal(away.presence.from, "here");
	assert.equal(away.presence.by, "dan");
	assert.equal(away.changed, true);
	assert.equal((await runImpl(setPresence, hero, { presence: "away", pilot: "dan" }, app)).json.changed, false, "the same presence again writes nothing");
	const bad = await runImpl(setPresence, hero, { presence: "gone", pilot: "dan" }, app);
	assert.equal(bad.json.code, "invalid");
	await runImpl(setPresence, hero, { presence: "stop", pilot: "dan" }, app);
	assert.equal((await runImpl(presence, hero)).json.presence.presence, "stop");
	// While stopped, katy's publishing commands refuse, mid-turn, before any work; reads and dry runs stay allowed.
	for (const [name, params] of [["push", {}], ["pr", { ensure: true }], ["hire", { pilot: "dan" }], ["agent", { name: "ada-stone", worktree: hero }]] as const) {
		await assert.rejects(runCommand(name, params, { cwd: hero }), (error: { code?: string }) => error.code === "stopped", `${name} refuses while stopped`);
	}
	const dry = await runCommand("push", { dryRun: true }, { cwd: hero }).catch((error: { code?: string }) => error);
	assert.notEqual((dry as { code?: string }).code, "stopped", "a dry run is no publish");
	await runCommand("status", {}, { cwd: hero });
	// Back to here: publishing is no longer refused for presence.
	await runImpl(setPresence, hero, { presence: "here", pilot: "dan" }, app);
	const hired = await runCommand("hire", { pilot: "dan" }, { cwd: hero }).catch((error: { code?: string }) => error);
	assert.notEqual((hired as { code?: string }).code, "stopped");
});
