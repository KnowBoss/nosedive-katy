import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import { configFile } from "../lib/katy/roster.ts";
import { appToken, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i97ae557167f5581b98566f8945d28d4b as set } from "./i97ae557167f5581b98566f8945d28d4b.ts";

test("approval-review <setting>", async () => {
	const hero = makeHero();
	const config = configFile(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }));
	// No katy connected: the pilot sets it at a shell.
	const off = await runImpl(set, hero, { setting: "off" }, { KATY_SESSION: undefined, KATY_TOKEN: undefined });
	assert.deepEqual([off.json.approvalReview.on, off.json.changed], [false, true]);
	assert.match(readFileSync(config, "utf8"), /^katy:\n {2}approval-review: off\n/);
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	// Katy's own session never sets it: it is the pilot's switch on katy's own work.
	const bySession = await runImpl(set, hero, { setting: "on" });
	assert.deepEqual([bySession.failed, bySession.json.code], [true, "not-pilot"]);
	// While katy is connected, a stray process (neither katy nor a running app) is refused by the one-writer guard.
	const stray = await runImpl(set, hero, { setting: "on" }, { KATY_SESSION: undefined, KATY_TOKEN: undefined });
	assert.deepEqual([stray.failed, stray.json.code], [true, "not-katy"]);
	// brij, through its token or its named rpc, sets it.
	const app = { KATY_SESSION: undefined, KATY_TOKEN: appToken(hero, "brij") };
	const on = await runImpl(set, hero, { setting: "ON" }, app);
	assert.deepEqual([on.json.approvalReview.on, on.json.changed], [true, true]);
	assert.equal((await runImpl(set, hero, { setting: "on" }, app)).json.changed, false, "the same setting again writes nothing");
	assert.match(readFileSync(config, "utf8"), /approval-review: on/);
	const bad = await runImpl(set, hero, { setting: "maybe" }, app);
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
	const viaRpc = await runCommand("approval-review", { setting: "off" }, { cwd: hero, writer: { rpc: { app: "brij" } } });
	assert.deepEqual([(viaRpc.approvalReview as { on: boolean }).on, viaRpc.changed], [false, true]);
});
