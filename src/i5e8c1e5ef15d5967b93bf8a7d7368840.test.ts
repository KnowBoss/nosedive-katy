import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { appToken, makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { i5e8c1e5ef15d5967b93bf8a7d7368840 as setPresence } from "./i5e8c1e5ef15d5967b93bf8a7d7368840.ts";
import { if50428cf5e2c5ff08279b08e26911fd6 as presence } from "./if50428cf5e2c5ff08279b08e26911fd6.ts";
import { i14d7ae35d046571697591d22792d6779 as hireImpl } from "./i14d7ae35d046571697591d22792d6779.ts";
import { ic6fc094a8e065e48a7e268c799df0465 as fireImpl } from "./ic6fc094a8e065e48a7e268c799df0465.ts";

test("presence <presence> [--pilot <user>] [--device <id>] [--via <app>]", async () => {
	const hero = makeHero();
	await runImpl(connect, hero, { session: "s1" });
	// Katy's own session never sets it: only the pilot leaves stop.
	const bySession = await runImpl(setPresence, hero, { presence: "stop", pilot: "test-pilot" });
	assert.equal(bySession.failed, true);
	assert.equal(bySession.json.code, "not-pilot");
	// A stray process (neither katy nor a running app) is refused by the one-writer guard.
	const stray = await runImpl(setPresence, hero, { presence: "away", pilot: "test-pilot" }, { KATY_SESSION: undefined, KATY_TOKEN: undefined });
	assert.equal(stray.json.code, "not-katy");
	const app = { KATY_SESSION: undefined, KATY_TOKEN: appToken(hero, "brij") };
	const away = (await runImpl(setPresence, hero, { presence: "afk", pilot: "test-pilot", via: "brij" }, app)).json;
	assert.equal(away.presence.presence, "away", "afk is away");
	assert.equal(away.presence.from, "here");
	assert.equal(away.presence.by, "test-pilot");
	assert.equal(away.changed, true);
	assert.equal((await runImpl(setPresence, hero, { presence: "away", pilot: "test-pilot" }, app)).json.changed, false, "the same presence again writes nothing");
	const bad = await runImpl(setPresence, hero, { presence: "gone", pilot: "test-pilot" }, app);
	assert.equal(bad.json.code, "invalid");
	await runImpl(setPresence, hero, { presence: "stop", pilot: "test-pilot" }, app);
	assert.equal((await runImpl(presence, hero)).json.presence.presence, "stop");
	// While stopped, katy's publishing commands refuse, mid-turn, before any work; reads and dry runs stay allowed.
	for (const [name, params] of [["push", {}], ["pr", { ensure: true }], ["effort", { new: "side" }], ["effort", { retire: "side" }], ["state", { step: "compact" }], ["agent", { name: "ada-stone", worktree: hero }]] as const) {
		await assert.rejects(runCommand(name, params, { cwd: hero }), (error: { code?: string }) => error.code === "stopped", `${name} ${JSON.stringify(params)} refuses while stopped`);
	}
	// Hire and fire: katy's own session is refused; the pilot's word from an app still goes through.
	for (const name of ["hire", "fire"]) {
		await assert.rejects(runCommand(name, { pilot: "test-pilot", name: "ada-stone" }, { cwd: hero, writer: { session: "s1" } }), (error: { code?: string }) => error.code === "stopped", `katy's ${name} refuses while stopped`);
	}
	const pilotHire = await runImpl(hireImpl, hero, { pilot: "test-pilot", name: "kit-lane" }, app);
	assert.equal(pilotHire.json.code === "stopped", false, "the pilot's hire from an app goes through while stopped");
	const pilotFire = await runImpl(fireImpl, hero, { name: "kit-lane", pilot: "test-pilot" }, app);
	assert.equal(pilotFire.json.code === "stopped", false, "the pilot's fire from an app goes through while stopped");
	// state save persists the stop: allowed (it fails here only for want of a remote, never with stopped).
	const saved = await runCommand("state", { step: "save" }, { cwd: hero, env: { ...process.env, KATY_STATE_PILOT: "test-pilot" } }).catch((error: { code?: string }) => error);
	assert.notEqual((saved as { code?: string }).code, "stopped");
	const dry = await runCommand("push", { dryRun: true }, { cwd: hero }).catch((error: { code?: string }) => error);
	assert.notEqual((dry as { code?: string }).code, "stopped", "a dry run is no publish");
	await runCommand("status", {}, { cwd: hero });
	// Back to here: publishing is no longer refused for presence.
	await runImpl(setPresence, hero, { presence: "here", pilot: "test-pilot" }, app);
	const hired = await runCommand("hire", { pilot: "test-pilot" }, { cwd: hero, writer: { session: "s1" } }).catch((error: { code?: string }) => error);
	assert.notEqual((hired as { code?: string }).code, "stopped");
});

test("presence fails closed: a log with no presence signal takes the stop the state ref last saved", async () => {
	const hero = makeHero();
	const env = { ...process.env, KATY_STATE_PILOT: "test-pilot" };
	const sh = (...args: string[]) => spawnSync("git", ["-C", hero, ...args], { encoding: "utf8" }).stdout.trim();
	const write = (text: string) => spawnSync("git", ["-C", hero, "hash-object", "-w", "--stdin"], { encoding: "utf8", input: text }).stdout.trim();
	const mktree = (lines: string) => spawnSync("git", ["-C", hero, "mktree"], { encoding: "utf8", input: lines }).stdout.trim();
	const stop = { kind: "signal", id: "00000000-0000-4000-8000-000000000001", at: "2026-12-09T23:00:00.000Z", type: "presence", data: { presence: "stop", from: "here" }, user: "test-pilot" };
	const katy = mktree(`100644 blob ${write(JSON.stringify(stop) + "\n")}\tlog.jsonl\n`);
	const root = mktree(`040000 tree ${katy}\tkaty\n`);
	const commit = spawnSync("git", ["-C", hero, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit-tree", root, "-m", "state"], { encoding: "utf8" }).stdout.trim();
	sh("update-ref", "refs/nosedive/pilot/test-pilot/state", commit);
	const read = await runCommand("presence", {}, { cwd: hero, env }) as { presence: { presence: string } };
	assert.equal(read.presence.presence, "stop", "the ref's stop stands while the local log has none");
	await assert.rejects(runCommand("push", {}, { cwd: hero, env }), (error: { code?: string }) => error.code === "stopped");
	// The ref's stop carries no wind-down, so no Safe to switch: an effort switch fails closed too.
	await assert.rejects(runCommand("effort", { name: "alpha" }, { cwd: hero, env }), (error: { code?: string; message?: string }) => error.code === "stopped" && /hasn't posted Safe to switch/.test(error.message ?? ""));
	// A presence in the local log wins over the ref's.
	await runCommand("presence", { presence: "here", pilot: "test-pilot" }, { cwd: hero, env });
	assert.equal((await runCommand("presence", {}, { cwd: hero, env }) as { presence: { presence: string } }).presence.presence, "here");
});
