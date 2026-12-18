import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { makeHero } from "./test-hero.ts";
import { DEFAULT_WARN_MS, DEFER_HINTS, DEFER_OPTIONS, parseDuration, parseTakeover, takeoverConfig, takeoverTick } from "./takeover.ts";
import { wallClock, withPilotZone } from "./timezone.ts";

const PILOT = "# A pilot's rules for katy\n\n- Always ask before a land.\n\n## Working in my absence\n\n- **Take over after**: 5m\n- **Warn before**: 1m\n";

test("the idle timer's KATY.md syntax: one list item, bold and colon optional, units short or long; off when absent", () => {
	assert.equal(parseDuration("30m"), 30 * 60_000);
	assert.equal(parseDuration("1h 30m"), 90 * 60_000);
	assert.equal(parseDuration("45 min"), 45 * 60_000);
	assert.equal(parseDuration("2 hours"), 2 * 3_600_000);
	assert.equal(parseDuration("90s"), 90_000);
	assert.equal(parseDuration("20"), 20 * 60_000, "a bare number is minutes");
	assert.equal(parseDuration("off"), null);
	assert.equal(parseDuration("soon"), undefined);
	assert.deepEqual(parseTakeover("# Me\n\n- **Take over after**: 30m\n"), { afterMs: 30 * 60_000, warnMs: DEFAULT_WARN_MS });
	assert.deepEqual(parseTakeover("* take-over after = 1h\n- Warn before: 10 minutes"), { afterMs: 3_600_000, warnMs: 600_000 });
	assert.deepEqual(parseTakeover("- **Take over after**: 2m\n- **Warn before**: 5m"), { afterMs: 120_000, warnMs: 60_000 }, "a lead past the timer warns at half of it");
	assert.deepEqual(parseTakeover("- **Take over after**: 2m\n- **Warn before**: 2m"), { afterMs: 120_000, warnMs: 60_000 }, "so does a lead as long as the timer");
	assert.deepEqual(parseTakeover("- **Take over after**: 3m"), { afterMs: 180_000, warnMs: 90_000 }, "the 5 min default too");
	// A pilot's setting in their .nosedive/local/KATY.md, as written.
	assert.deepEqual(parseTakeover(PILOT), { afterMs: 5 * 60_000, warnMs: 60_000 });
	assert.equal(parseTakeover("- **Take over after**: off"), null);
	assert.equal(parseTakeover("- **Take over after**: whenever"), null, "a value katy can't read is off");
	assert.equal(parseTakeover("- Always ask before a land."), null, "no line: off");
});

/** A hero with the pilot's KATY.md, a clock at `t`, and katy connected as s1. */
async function clockHero(katyMd: string, pilotZone?: string) {
	const hero = makeHero();
	const local = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }).local;
	mkdirSync(local, { recursive: true });
	writeFileSync(join(local, "KATY.md"), katyMd);
	let t = Date.parse("2026-12-10T10:00:00.000Z");
	const now = () => t;
	const channel = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }), now);
	// The pilot doc's meta.timezone, as the rpc's clock puts it on the config.
	const config = withPilotZone(takeoverConfig(local), pilotZone);
	const tick = () => takeoverTick(channel, config, "s1");
	return { hero, channel, config, tick, at: (ms: number) => (t = ms), now };
}

const MIN = 60_000;

test("idle timer: warns at the deadline minus the lead, then marks the pilot away (by timeout) and says so in the thread", async () => {
	const c = await clockHero("- **Take over after**: 30m\n");
	assert.equal((await c.tick()).step, "idle", "no action yet: no clock");
	await c.channel.tell("start my day", { user: "test-pilot" });
	const start = c.now();
	c.at(start + 20 * MIN);
	assert.equal((await c.tick()).step, "idle");
	c.at(start + 25 * MIN);
	const warned = await c.tick();
	assert.equal(warned.step, "warned");
	assert.equal(warned.deadline, new Date(start + 30 * MIN).toISOString());
	assert.equal((await c.tick()).step, "warned", "one warning, not one per tick");
	const items = await c.channel.items();
	const head = items.find((item) => item.kind === "message" && item.from === "katy" && item.title);
	assert.match(String((head as { title?: string }).title), /^You look away: in 5 min I'll carry on with the work$/);
	const question = items.find((item) => item.kind === "question");
	assert.deepEqual((question as { options: { label: string }[] }).options.map((o) => o.label), ["+15 min", "+1 h", "Not today"]);
	assert.equal((question as { attention?: string }).attention, "decide");
	c.at(start + 30 * MIN);
	assert.equal((await c.tick()).step, "taken");
	const presence = await c.channel.pilotPresence();
	assert.deepEqual([presence.presence, presence.by], ["away", "timeout"]);
	const said = (await c.channel.items()).filter((item) => item.kind === "message" && item.from === "katy").pop() as { text: string; thread?: string };
	assert.match(said.text, /^You're in Tidy; I'm carrying on with the work, low-risk only/);
	assert.equal(said.thread, warned.thread);
	assert.equal((await c.tick()).step, "idle", "away: no clock");
});

test("idle timer: a pick defers by its chunk; any other action cancels; Not today waits for midnight; stop and away run no clock", async () => {
	const c = await clockHero("- **Take over after**: 30m\n- **Warn before**: 5m\n");
	await c.channel.tell("hi", { user: "test-pilot" });
	const start = c.now();
	c.at(start + 26 * MIN);
	await c.tick();
	const q = (await c.channel.items()).find((item) => item.kind === "question") as { id: string; options: { id: string; label: string }[] };
	await c.channel.answer(q.id, q.options[0]!.id, { user: "test-pilot" });
	const deferred = await c.tick();
	assert.equal(deferred.step, "deferred");
	assert.equal(deferred.deadline, new Date(start + 41 * MIN).toISOString(), "+15 min from the pick");
	c.at(start + 35 * MIN);
	assert.equal((await c.tick()).step, "idle");
	c.at(start + 36 * MIN);
	assert.equal((await c.tick()).step, "warned", "warned again before the deferred deadline");
	// Any other action cancels the warning: the pilot is here.
	await c.channel.tell("still here", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "cancelled");
	assert.equal((await c.channel.pilotPresence()).presence, "here");
	// Not today: no takeover before midnight.
	c.at(start + 36 * MIN + 26 * MIN);
	assert.equal((await c.tick()).step, "warned");
	const q2 = (await c.channel.items()).filter((item) => item.kind === "question").pop() as { id: string; options: { id: string; label: string }[] };
	await c.channel.answer(q2.id, q2.options[2]!.id, { user: "test-pilot" });
	const later = await c.tick();
	assert.equal(later.step, "deferred");
	const midnight = new Date(c.now());
	midnight.setHours(24, 0, 0, 0);
	assert.equal(later.deadline, midnight.toISOString());
	// Stop: the clock never moves the pilot.
	await c.channel.setPresence("stop", { user: "test-pilot" });
	c.at(midnight.getTime() + 60 * MIN);
	assert.equal((await c.tick()).step, "idle");
	assert.equal((await c.channel.pilotPresence()).presence, "stop");
});

test("idle timer: off without the KATY.md line; status shows the clock", async () => {
	const off = await clockHero("- Always ask before a land.\n");
	await off.channel.tell("hi", { user: "test-pilot" });
	off.at(off.now() + 24 * 60 * MIN);
	assert.equal((await off.tick()).step, "off");
	const on = await clockHero("- **Take over after**: 30m\n");
	await on.channel.tell("hi", { user: "test-pilot" });
	const status = await runCommand("status", {}, { cwd: on.hero }) as { takeover: { on: boolean; afterMs: number; deadline: string | null } };
	assert.equal(status.takeover.on, true);
	assert.equal(status.takeover.afterMs, 30 * MIN);
	assert.ok(status.takeover.deadline);
});

test("auto return: an app's --auto brings the pilot from away to here (by auto), never out of stop", async () => {
	const hero = makeHero();
	await runCommand("presence", { presence: "away", pilot: "test-pilot" }, { cwd: hero });
	const back = await runCommand("presence", { presence: "here", auto: true, via: "brij" }, { cwd: hero }) as { presence: { presence: string; by: string }; changed: boolean };
	assert.deepEqual([back.presence.presence, back.presence.by, back.changed], ["here", "auto", true]);
	await runCommand("presence", { presence: "stop", pilot: "test-pilot" }, { cwd: hero });
	const stuck = await runCommand("presence", { presence: "here", auto: true }, { cwd: hero }) as { presence: { presence: string }; changed: boolean };
	assert.deepEqual([stuck.presence.presence, stuck.changed], ["stop", false], "stop never clears automatically");
	await assert.rejects(runCommand("presence", { presence: "away", auto: true }, { cwd: hero }), (error: { code?: string }) => error.code === "invalid");
});

test("a pilot's setting (5m, warn 1m): warned at 4 min idle, away at 5", async () => {
	const c = await clockHero(PILOT);
	await c.channel.tell("start my day", { user: "test-pilot" });
	const start = c.now();
	c.at(start + 3 * MIN + 59_000);
	assert.equal((await c.tick()).step, "idle");
	c.at(start + 4 * MIN);
	const warned = await c.tick();
	assert.equal(warned.step, "warned");
	const head = (await c.channel.items()).find((item) => item.kind === "message" && item.from === "katy" && item.title) as { title: string };
	assert.equal(head.title, "You look away: in 1 min I'll carry on with the work");
	c.at(start + 5 * MIN);
	assert.equal((await c.tick()).step, "taken");
	assert.deepEqual([(await c.channel.pilotPresence()).presence, (await c.channel.pilotPresence()).by], ["away", "timeout"]);
});

test("the warning's buttons are spent once the clock settles it: its question is expired", async () => {
	const c = await clockHero(PILOT);
	await c.channel.tell("hi", { user: "test-pilot" });
	const start = c.now();
	c.at(start + 4 * MIN);
	await c.tick();
	c.at(start + 5 * MIN);
	await c.tick();
	const q = (await c.channel.items()).find((item) => item.kind === "question") as { expired?: boolean; answer?: string };
	assert.equal(q.expired, true);
	assert.equal(q.answer, undefined);
});

test("typing counts: an app's --active pushes the deadline (one signal per 5 s), brings the pilot back from away, never out of stop", async () => {
	const c = await clockHero(PILOT);
	await c.channel.tell("hi", { user: "test-pilot" });
	const start = c.now();
	c.at(start + 3 * MIN);
	const env = { cwd: c.hero, now: c.now };
	const typed = await runCommand("presence", { active: true, pilot: "test-pilot", via: "brij" }, env) as { logged: boolean; presence: { presence: string } };
	assert.deepEqual([typed.logged, typed.presence.presence], [true, "here"]);
	assert.equal((await runCommand("presence", { active: true, pilot: "test-pilot", via: "brij" }, env) as { logged: boolean }).logged, false, "throttled");
	c.at(start + 4 * MIN);
	assert.equal((await c.tick()).step, "idle", "typing at 3 min moved the warning to 7 min");
	c.at(start + 7 * MIN);
	assert.equal((await c.tick()).step, "warned");
	// Typing during the warning cancels it.
	await runCommand("presence", { active: true, pilot: "test-pilot", via: "brij" }, env);
	assert.equal((await c.tick()).step, "cancelled");
	// No item, nothing for katy: the activity is only the clock's.
	assert.equal((await c.channel.items(500)).some((item) => (item as { kind: string }).kind === "activity"), false);
	await c.channel.setPresence("away", { user: "test-pilot" });
	c.at(start + 8 * MIN);
	const back = await runCommand("presence", { active: true, pilot: "test-pilot", via: "brij" }, env) as { presence: { presence: string; by: string } };
	assert.deepEqual([back.presence.presence, back.presence.by], ["here", "auto"]);
	await c.channel.setPresence("stop", { user: "test-pilot" });
	c.at(start + 9 * MIN);
	assert.equal((await runCommand("presence", { active: true, pilot: "test-pilot" }, env) as { presence: { presence: string } }).presence.presence, "stop");
});

test("a chat-mode terminal turn counts as activity; choosing away during a warning says so", async () => {
	const c = await clockHero(PILOT);
	await runCommand("connect", { session: "s1", harness: "claude-code" }, { cwd: c.hero, now: c.now });
	const start = c.now();
	await c.channel.chatMessage("s1", "start my day", "test-pilot", "turn-1");
	c.at(start + 4 * MIN);
	assert.equal((await c.tick()).step, "warned");
	await c.channel.setPresence("away", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "cancelled");
	const note = (await c.channel.items(100)).filter((item) => item.kind === "message" && item.from === "katy").pop() as { text: string };
	assert.equal(note.text, "You chose Tidy: no warning needed.");
	const q = (await c.channel.items(100)).find((item) => item.kind === "question") as { text: string };
	assert.match(q.text, /send a message, answer a question, click any button, or type/);
});

test("the pilot's clock: the warning's times are theirs, Not today lasts to their midnight, their pilot doc's zone wins; each button has a hint", async () => {
	// The pilot is at UTC-5 (Toronto in December): last action 10:00 their time, 15:00 UTC.
	const warned = async (pilotZone: string | undefined, timeZone?: string) => {
		const c = await clockHero("- **Take over after**: 30m\n", pilotZone);
		const start = Date.parse("2026-12-10T15:00:00Z");
		c.at(start);
		await runCommand("presence", { active: true, pilot: "test-pilot", via: "brij", ...(timeZone ? { timeZone } : {}) }, { cwd: c.hero, now: c.now });
		c.at(start + 25 * MIN);
		assert.equal((await c.tick()).step, "warned");
		const items = await c.channel.items();
		const head = items.find((item) => item.kind === "message" && item.from === "katy" && item.title) as { text: string };
		const q = items.find((item) => item.kind === "question") as { id: string; text: string; options: { id: string; label: string; hint?: string }[] };
		return { c, head, q };
	};
	const { c, head, q } = await warned(undefined, "America/Toronto");
	assert.equal(head.text, "Nothing from you since 10:00.");
	assert.match(q.text, /^At 10:30 I'll switch to/);
	assert.deepEqual(q.options.map((o) => [o.label, o.hint]), DEFER_OPTIONS.map((label) => [label, DEFER_HINTS[label]]));
	assert.ok(q.options.every((o) => o.hint), "every button carries a hint");
	await c.channel.answer(q.id, q.options.find((o) => o.label === "Not today")!.id, { user: "test-pilot" });
	const deferred = await c.tick();
	assert.equal(deferred.deadline, "2026-12-11T05:00:00.000Z", "Not today: to midnight in Toronto, not on the machine");
	c.at(Date.parse("2026-12-11T04:50:00Z"));
	assert.equal((await c.tick()).step, "idle", "23:50 their time: still no warning (it comes 5 min before their midnight)");
	assert.equal((await warned("Asia/Kolkata", "America/Toronto")).head.text, "Nothing from you since 20:30.", "the pilot doc's zone wins over the app's");
	assert.equal((await warned("Nowhere/Land", "America/Toronto")).head.text, "Nothing from you since 10:00.", "an invalid pilot doc zone is ignored: the app's counts");
	assert.equal((await warned(undefined, "Mars/Olympus")).head.text, `Nothing from you since ${wallClock(Date.parse("2026-12-10T15:00:00Z"))}.`, "an invalid zone is ignored: the machine's");
	assert.deepEqual(parseTakeover("- **Take over after**: 30m\n- **Timezone**: America/Toronto"), { afterMs: 30 * MIN, warnMs: DEFAULT_WARN_MS }, "KATY.md sets no zone");
});
