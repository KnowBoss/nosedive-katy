import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { presenceOf, type KatyEvent } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { isPilotAction } from "./takeover.ts";
import { KATY_PILOT_SCOPE, makeHero } from "./test-hero.ts";
import { latestTimeZone, machineTimeZone, midnightAfter, pilotTimeZone, timeZoneView, validTimeZone, wallClock, withPilotZone } from "./timezone.ts";
import { pilotDocLookup, pilotDocTimeZone } from "./pilots.ts";

// Issue #194: katy's wall-clock times and midnight are the pilot's, not the machine's. These use zones other than the
// machine's whatever it is (a UTC box in CI), so each expectation is in absolute time.

test("a timezone is valid when Intl.DateTimeFormat takes it; a pilot doc's meta.timezone is read as written", () => {
	assert.equal(validTimeZone("America/Toronto"), "America/Toronto");
	assert.equal(validTimeZone(" UTC "), "UTC");
	assert.equal(validTimeZone("Mars/Olympus"), undefined);
	assert.equal(validTimeZone(""), undefined);
	assert.equal(validTimeZone(42), undefined);
	const doc = (meta: string) => `---\nkind: pilot\n${KATY_PILOT_SCOPE}name: ada\nmeta:\n  git-email: ada@example.com\n${meta}---\n\n# Ada\n`;
	assert.equal(pilotDocTimeZone(doc("  timezone: America/New_York\n")), "America/New_York", "underscores kept");
	assert.equal(pilotDocTimeZone(doc("  timezone: \"Europe/Paris\"\n")), "Europe/Paris", "quotes dropped");
	assert.equal(pilotDocTimeZone(doc("  timezone: Nowhere/Land\n")), "Nowhere/Land", "as written: the caller checks it");
	assert.equal(pilotDocTimeZone(doc("")), null, "none given");
	assert.equal(pilotDocTimeZone("# Ada\n\ntimezone: Europe/Paris\n"), null, "only the doc's meta counts, never its body");
});

test("the pilot's zone, in order: their pilot doc's, else the app's, else the machine's; an invalid pilot doc zone is ignored", () => {
	const app: KatyEvent = { kind: "signal", id: "01a2899f-0000-7000-8000-000000000001", at: "2026-12-10T14:00:00.000Z", type: "timezone", data: { timeZone: "Europe/Paris" } };
	assert.equal(pilotTimeZone([app], "Asia/Kolkata"), "Asia/Kolkata", "1. the pilot doc's");
	assert.equal(pilotTimeZone([app], null), "Europe/Paris", "2. the app's");
	assert.equal(pilotTimeZone([], null), undefined, "3. none: the machine's");
	assert.equal(pilotTimeZone([app], "Nowhere/Land"), "Europe/Paris", "an invalid pilot doc zone is ignored");
	assert.deepEqual(timeZoneView([app], "Asia/Kolkata"), { zone: "Asia/Kolkata", source: "pilot-doc" });
	assert.deepEqual(timeZoneView([app], null), { zone: "Europe/Paris", source: "app" });
	assert.deepEqual(timeZoneView([], null), { zone: machineTimeZone(), source: "machine" });
	const ignored = timeZoneView([app], "Nowhere/Land") as { zone: string; source: string; ignored?: { value: string; why: string } };
	assert.deepEqual([ignored.zone, ignored.source, ignored.ignored?.value], ["Europe/Paris", "app", "Nowhere/Land"]);
	assert.match(ignored.ignored!.why, /isn't an IANA zone/);
	assert.deepEqual(withPilotZone<{ afterMs: number; warnMs: number; timeZone?: string }>({ afterMs: 1, warnMs: 1 }, "Asia/Kolkata"), { afterMs: 1, warnMs: 1, timeZone: "Asia/Kolkata" });
	assert.equal(withPilotZone(null, "Asia/Kolkata"), null, "an off clock stays off");
});

test("the clock finds the pilot's doc again while it has none, and every minute once it has one", async () => {
	let t = 0;
	let calls = 0;
	let doc: string | null = null;
	const lookup = pilotDocLookup(async () => (calls++, doc), () => t, 60_000);
	assert.equal(await lookup(), null);
	t += 15_000;
	doc = "kb/ada.md";
	assert.equal(await lookup(), "kb/ada.md", "a doc made while katy runs counts on the next tick");
	t += 15_000;
	doc = "kb/bo.md";
	assert.equal(await lookup(), "kb/ada.md", "found: not looked up again within the minute");
	assert.equal(calls, 2);
	t += 45_000;
	assert.equal(await lookup(), "kb/bo.md", "another pilot's doc counts within a minute");
	const failing = pilotDocLookup(async () => { throw new Error("git failed"); }, () => t);
	assert.equal(await failing(), null, "a failed lookup is none");
});

test("katy:status shows the zone in use and its source, from the pilot doc katy resolves by git email; an invalid one is named as ignored", async () => {
	const hero = makeHero();
	spawnSync("git", ["-C", hero, "config", "user.email", "ada@example.com"]);
	const pilotDoc = (zone: string) => writeFileSync(join(hero, "kb", "01a2899f-0000-7000-8000-0000000000a1.md"), `---\nkind: pilot\n${KATY_PILOT_SCOPE}id: 01a2899f-0000-7000-8000-0000000000a1\nname: ada\nmeta:\n  git-email: ada@example.com\n  timezone: ${zone}\n---\n\n# Ada\n`);
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" };
	const status = async () => ((await runCommand("status", {}, { cwd: hero, env })) as { timeZone: { zone: string; source: string; ignored?: { value: string } } }).timeZone;
	assert.deepEqual(await status(), { zone: machineTimeZone(), source: "machine" }, "no pilot doc, no app: the machine's");
	await runCommand("presence", { presence: "here", pilot: "ada", via: "brij", timeZone: "Europe/Paris" }, { cwd: hero, env });
	assert.deepEqual(await status(), { zone: "Europe/Paris", source: "app" });
	pilotDoc("Asia/Kolkata");
	assert.deepEqual(await status(), { zone: "Asia/Kolkata", source: "pilot-doc" }, "the pilot doc wins");
	pilotDoc("Nowhere/Land");
	const ignored = await status();
	assert.deepEqual([ignored.zone, ignored.source, ignored.ignored?.value], ["Europe/Paris", "app", "Nowhere/Land"], "an invalid one is ignored, and status says so");
});

test("a request that switches nothing still keeps a new zone, as a timezone signal that is no action and no switch", async () => {
	const hero = makeHero();
	let t = Date.parse("2026-12-10T14:00:00Z");
	const channel = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }), () => t);
	const run = (params: Record<string, unknown>) => runCommand("presence", { pilot: "test-pilot", via: "brij", ...params }, { cwd: hero, now: () => t });
	await run({ presence: "here", timeZone: "America/Toronto" });
	t += 1_000;
	const same = (await run({ presence: "here", timeZone: "Asia/Kolkata" })) as { changed: boolean };
	assert.equal(same.changed, false, "no switch");
	let events = await channel.events();
	const last = events.at(-1) as KatyEvent;
	assert.deepEqual(last.kind === "signal" ? [last.type, last.data.timeZone, last.user] : [], ["timezone", "Asia/Kolkata", undefined]);
	assert.equal(isPilotAction(last), false, "the idle clock doesn't count it");
	assert.equal(presenceOf(events).presence, "here");
	assert.equal(latestTimeZone(events), "Asia/Kolkata");
	const count = events.length;
	t += 1_000;
	await run({ presence: "here", timeZone: "Asia/Kolkata" });
	await run({ presence: "here", auto: true, timeZone: "Asia/Kolkata" });
	assert.equal((await channel.events()).length, count, "the same zone again writes nothing");
	t += 1_000;
	await run({ presence: "here", auto: true, timeZone: "Europe/Paris" });
	events = await channel.events();
	assert.equal(latestTimeZone(events), "Europe/Paris", "an auto return that moves nothing keeps it too");
	assert.equal((await channel.items()).some((item) => (item as { type?: string }).type === "timezone"), false, "nothing for katy to hear");
});

test("the pilot's clock: HH:MM and the next midnight in their zone, DST included; the machine's with none", () => {
	const at = Date.parse("2026-12-10T14:28:00Z");
	assert.equal(wallClock(at, "America/Toronto"), "09:28", "UTC-5 in December");
	assert.equal(wallClock(at, "Asia/Kolkata"), "19:58");
	assert.equal(wallClock(Date.parse("2026-12-10T05:00:00Z"), "America/Toronto"), "00:00", "midnight is 00, never 24");
	assert.equal(midnightAfter(at, "America/Toronto"), Date.parse("2026-12-11T05:00:00Z"));
	assert.equal(midnightAfter(Date.parse("2026-12-11T04:30:00Z"), "America/Toronto"), Date.parse("2026-12-11T05:00:00Z"), "23:30 their time: in half an hour");
	assert.equal(midnightAfter(Date.parse("2026-12-11T05:00:00Z"), "America/Toronto"), Date.parse("2026-12-12T05:00:00Z"), "at midnight: the next one");
	assert.equal(midnightAfter(at, "Asia/Kolkata"), Date.parse("2026-12-10T18:30:00Z"));
	// Toronto springs forward on 2026-03-08 and falls back on 2026-11-01.
	assert.equal(midnightAfter(Date.parse("2026-03-07T17:00:00Z"), "America/Toronto"), Date.parse("2026-03-08T05:00:00Z"));
	assert.equal(midnightAfter(Date.parse("2026-03-08T17:00:00Z"), "America/Toronto"), Date.parse("2026-03-09T04:00:00Z"));
	assert.equal(midnightAfter(Date.parse("2026-11-01T17:00:00Z"), "America/Toronto"), Date.parse("2026-11-02T05:00:00Z"));
	const local = new Date(at);
	local.setHours(24, 0, 0, 0);
	assert.equal(midnightAfter(at), local.getTime(), "no zone: the machine's, as before");
	assert.equal(wallClock(at), `${String(new Date(at).getHours()).padStart(2, "0")}:${String(new Date(at).getMinutes()).padStart(2, "0")}`);
});

test("an app's zone rides on its presence and typing pings: the latest valid one counts, the pilot doc's overrides, an invalid one is ignored", async () => {
	const hero = makeHero();
	let t = Date.parse("2026-12-10T14:00:00Z");
	const channel = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }), () => t);
	const run = (params: Record<string, unknown>) => runCommand("presence", { pilot: "test-pilot", via: "brij", ...params }, { cwd: hero, now: () => t });
	assert.equal(latestTimeZone(await channel.events()), undefined, "none sent: the machine's");
	await run({ presence: "away", timeZone: "America/Toronto" });
	assert.equal(latestTimeZone(await channel.events()), "America/Toronto");
	t += 1_000;
	// A typing ping with a new zone is logged even within the 5 s; one with the same zone is dropped as before.
	assert.equal(((await run({ active: true, timeZone: "Europe/Paris" })) as { logged: boolean }).logged, true);
	t += 1_000;
	assert.equal(((await run({ active: true, timeZone: "Europe/Paris" })) as { logged: boolean }).logged, false);
	assert.equal(latestTimeZone(await channel.events()), "Europe/Paris");
	t += 10_000;
	const bad = (await run({ active: true, timeZone: "Mars/Olympus" })) as { logged: boolean };
	assert.equal(bad.logged, true, "an invalid zone is never refused");
	const events = await channel.events();
	const last = events.at(-1) as { type?: string; data?: Record<string, string> };
	assert.deepEqual([last.type, last.data?.timeZone], ["activity", undefined], "nor kept");
	assert.equal(latestTimeZone(events), "Europe/Paris", "the latest valid one still counts");
	assert.equal(pilotTimeZone(events, "Asia/Kolkata"), "Asia/Kolkata", "the pilot doc's overrides it");
	assert.equal(pilotTimeZone(events, "Nowhere/Land"), "Europe/Paris", "an invalid pilot doc zone is ignored");
});
