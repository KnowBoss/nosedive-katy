import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import { configFile } from "../lib/katy/roster.ts";
import { appToken, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ic9987584ab265d94a77cf018b8f68867 as set } from "./ic9987584ab265d94a77cf018b8f68867.ts";

test("approve-wait <seconds>", async () => {
	const hero = makeHero();
	const config = configFile(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }));
	// No katy connected: the pilot sets it at a shell; the rest of the config is kept.
	const first = await runImpl(set, hero, { seconds: "90" }, { KATY_SESSION: undefined, KATY_TOKEN: undefined });
	assert.deepEqual([first.json.approveWait.seconds, first.json.approveWait.source, first.json.changed], [90, "setting", true]);
	assert.match(readFileSync(config, "utf8"), /^katy:\n(?:.*\n)*? {2}approve-wait: 90\n/);
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, { cwd: hero });
	// Katy's own session never sets it: how long the pilot has to answer is theirs.
	const bySession = await runImpl(set, hero, { seconds: "500" });
	assert.deepEqual([bySession.failed, bySession.json.code], [true, "not-pilot"]);
	// While katy is connected, a stray process (neither katy nor a running app) is refused by the one-writer guard.
	const stray = await runImpl(set, hero, { seconds: "60" }, { KATY_SESSION: undefined, KATY_TOKEN: undefined });
	assert.deepEqual([stray.failed, stray.json.code], [true, "not-katy"]);
	// brij, through its token or its named rpc, sets it; the same again writes nothing.
	const app = { KATY_SESSION: undefined, KATY_TOKEN: appToken(hero, "brij") };
	const byApp = await runImpl(set, hero, { seconds: "5" }, app);
	assert.deepEqual([byApp.json.approveWait.waitMs, byApp.json.changed], [5_000, true]);
	assert.equal((await runImpl(set, hero, { seconds: "5" }, app)).json.changed, false);
	// Whole seconds only; outside 5 to 500, the nearest bound, which the answer says.
	for (const bad of ["1.5", "5m", "-10", "soon"]) {
		const out = await runImpl(set, hero, { seconds: bad }, app);
		assert.deepEqual([out.failed, out.json.code], [true, "invalid"], bad);
	}
	const low = await runImpl(set, hero, { seconds: "4" }, app);
	assert.deepEqual([low.failed, low.json.approveWait.seconds, low.json.changed], [false, 5, false]);
	const viaRpc = await runCommand("approve-wait", { seconds: "501" }, { cwd: hero, writer: { rpc: { app: "brij" } } });
	assert.deepEqual([(viaRpc.approveWait as { seconds: number }).seconds, viaRpc.changed], [500, true]);
	// However long the number, the top bound.
	for (const big of ["1000000", "9".repeat(400)]) assert.equal((await runImpl(set, hero, { seconds: big }, app)).json.approveWait.seconds, 500, big.slice(0, 12));
	assert.match(readFileSync(config, "utf8"), /approve-wait: 500\n/);
});
