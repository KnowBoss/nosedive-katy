import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { wallClock, withPilotZone } from "./timezone.ts";
import { BREAK_HINTS, BREAK_OPTIONS, BREAK_TITLE, breakConfig, breakTick, BY_WRAP_UP, DEFAULT_BREAK_MS, DEFAULT_REMIND_MS, parseBreak, workingDay } from "./breaktime.ts";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { makeHero } from "./test-hero.ts";

// goal katy-break-reminder: when any pilot has been active for more than 8 hours, remind them once every half hour in
// an end of day thread, and help them wrap up.

const MIN = 60_000;
const H = 60 * MIN;

async function clockHero(katyMd: string | null, pilotZone?: string) {
	const hero = makeHero();
	const local = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }).local;
	mkdirSync(local, { recursive: true });
	if (katyMd !== null) writeFileSync(join(local, "KATY.md"), katyMd);
	let t = Date.parse("2026-12-10T09:00:00.000Z");
	const now = () => t;
	const channel = heroChannel(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }), now);
	// The pilot doc's meta.timezone, as the rpc's clock puts it on the config.
	const config = withPilotZone(breakConfig(local), pilotZone);
	const tick = () => breakTick(channel, config, "s1", () => ["ada-voss on feat login (feat-a)"]);
	const questions = async () => (await channel.items()).filter((item) => item.kind === "question") as { id: string; thread?: string; options: { id: string; label: string }[]; attention?: string }[];
	const pick = async (label: string) => {
		const q = (await questions()).pop()!;
		await channel.answer(q.id, q.options.find((o) => o.label === label)!.id, { user: "test-pilot" });
	};
	return { hero, channel, config, tick, at: (ms: number) => (t = ms), now, questions, pick };
}

test("KATY.md: Break after and Remind every, defaults for any pilot, off turns it off", () => {
	assert.deepEqual(parseBreak(""), { afterMs: DEFAULT_BREAK_MS, everyMs: DEFAULT_REMIND_MS }, "no line: 8 h and 30 min");
	assert.deepEqual(parseBreak("- **Break after**: 6h\n- **Remind every**: 15m\n"), { afterMs: 6 * H, everyMs: 15 * MIN });
	assert.deepEqual(parseBreak("Break after = 7 hours 30 min"), { afterMs: 7.5 * H, everyMs: DEFAULT_REMIND_MS });
	assert.equal(parseBreak("- **Break after**: off"), null);
	assert.deepEqual(parseBreak("- **Break after**: soon"), { afterMs: DEFAULT_BREAK_MS, everyMs: DEFAULT_REMIND_MS }, "unreadable: the default");
});

test("the working day starts after a 4 h gap and spans to the latest action; away and stop don't count", () => {
	const at = (h: number) => new Date(Date.parse("2026-12-10T00:00:00Z") + h * H).toISOString();
	const msg = (h: number) => ({ kind: "message" as const, id: `m${h}`, at: at(h), from: "pilot" as const, text: "x", user: "test-pilot" });
	const sig = (h: number, presence: string) => ({ kind: "signal" as const, id: `s${h}`, at: at(h), type: "presence" as const, data: { presence }, user: "test-pilot" });
	const day = workingDay([msg(1), msg(2), msg(8), msg(9), msg(12)] as never, Date.parse(at(14)))!;
	assert.deepEqual([day.start, day.latest, day.active], [Date.parse(at(8)), Date.parse(at(12)), 4 * H], "1 and 2 were before a 6 h gap");
	assert.equal(workingDay([msg(8), msg(12)] as never, Date.parse(at(13)))!.start, Date.parse(at(12)), "a 4 h gap starts a new day");
	const away = workingDay([msg(8), sig(10, "away"), sig(11, "here"), sig(12, "stop"), msg(14)] as never, Date.parse(at(15)))!;
	assert.equal(away.active, 6 * H - 1 * H - 2 * H, "away 10 to 11, stopped 12 to 14 (still stopped at the latest action)");
	assert.equal(workingDay([], Date.now()), null);
});

test("past Break after while active: one End of day thread, an FYI question with the four options and what's in flight", async () => {
	const c = await clockHero("- **Break after**: 8h\n");
	assert.equal((await c.tick()).step, "idle", "no action: no day");
	const start = c.now();
	await c.channel.tell("start my day", { user: "test-pilot" });
	c.at(start + 3 * H);
	await c.channel.tell("still going", { user: "test-pilot" });
	c.at(start + 6 * H);
	await c.channel.tell("still going", { user: "test-pilot" });
	c.at(start + 7 * H);
	await c.channel.tell("still going", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "idle", "7 h: not yet");
	c.at(start + 8 * H + MIN);
	await c.channel.tell("one more thing", { user: "test-pilot" });
	const opened = await c.tick();
	assert.equal(opened.step, "opened");
	const items = await c.channel.items();
	const head = items.find((i) => i.kind === "message" && (i as { title?: string }).title === BREAK_TITLE) as { id: string; text: string; attention?: string };
	assert.ok(head && head.attention === "fyi", "an FYI titled End of day");
	assert.match(head.text, /You've been at it 8 h 1 min today, since \d\d:00\./);
	assert.match(head.text, /- ada-voss on feat login \(feat-a\)/);
	const q = (await c.questions()).pop()!;
	assert.deepEqual([q.thread, q.attention, q.options.map((o) => o.label)], [head.id, "fyi", [...BREAK_OPTIONS]]);
	assert.equal((await c.tick()).step, "idle", "one thread: nothing more yet");
	assert.equal((await c.channel.threads()).filter((t) => t.title === BREAK_TITLE).length, 1);
});

test("every Remind every while active, one more reminder in the same thread; never if they stopped acting", async () => {
	const c = await clockHero("- **Break after**: 1h\n- **Remind every**: 30m\n");
	const start = c.now();
	await c.channel.tell("go", { user: "test-pilot" });
	c.at(start + 61 * MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	const thread = (await c.tick()).thread;
	c.at(start + 80 * MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "idle", "under 30 min since the last reminder");
	c.at(start + 92 * MIN);
	const r = await c.tick();
	assert.deepEqual([r.step, r.thread], ["reminded", thread], "the same thread");
	assert.equal((await c.questions()).length, 2);
	const [older, newer] = (await c.questions()) as { expired?: boolean; answer?: string }[];
	assert.deepEqual([older!.expired, newer!.expired], [true, undefined], "a reminder spends the older question");
	c.at(start + 130 * MIN);
	assert.equal((await c.tick()).step, "idle", "no action since the last reminder: no nagging");
	assert.equal((await c.channel.threads()).filter((t) => t.title === BREAK_TITLE).length, 1, "never a new thread");
});

test("Snooze 1 h waits an hour; Not today and I'm done end it for the day; Wrap up marks them away by wrap-up", async () => {
	const c = await clockHero("- **Break after**: 1h\n- **Remind every**: 10m\n");
	const start = c.now();
	await c.channel.tell("go", { user: "test-pilot" });
	c.at(start + 61 * MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	await c.tick();
	await c.pick("Snooze 1 h");
	assert.equal((await c.tick()).step, "snoozed");
	c.at(start + 100 * MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "idle", "snoozed for an hour from the pick");
	c.at(start + 125 * MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "reminded");
	await c.pick("I'm done");
	assert.equal((await c.tick()).step, "done");
	c.at(start + 200 * MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "idle", "done for the day");
	// The next working day (after a 4 h gap) starts over: Not today, then Wrap up the day after.
	c.at(start + 24 * H);
	await c.channel.tell("morning", { user: "test-pilot" });
	c.at(start + 25 * H + MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "opened", "a new day, a new End of day thread");
	await c.pick("Not today");
	assert.equal((await c.tick()).step, "done");
	c.at(start + 48 * H);
	await c.channel.tell("morning", { user: "test-pilot" });
	c.at(start + 49 * H + MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	await c.tick();
	await c.pick("Wrap up for me");
	assert.equal((await c.tick()).step, "wrap-up");
	const p = await c.channel.pilotPresence();
	assert.deepEqual([p.presence, p.by], ["away", BY_WRAP_UP]);
	const st = (await runCommand("status", {}, { cwd: c.hero, env: { ...process.env, NOSEDIVE_HERO: "" }, now: c.now })) as { presence: { rules: string } };
	assert.match(st.presence.rules, /wind down and start nothing new/, "away by wrap-up is no cue to carry on");
	assert.match(st.presence.rules, /First, say in the End of day thread what's left/);
	assert.match(st.presence.rules, /Tell each running subagent to stop at a safe point/);
	assert.match(st.presence.rules, /In the hero mode, or with no pilot-branch convention, push nothing/);
	assert.match(st.presence.rules, /katy:state save --reason wrap-up/);
	assert.equal((await c.tick()).step, "idle", "away: no more reminders");
});

test("away or stop: no reminder; off: no clock; status shows breaktime", async () => {
	const c = await clockHero("- **Break after**: 1h\n");
	const start = c.now();
	await c.channel.tell("go", { user: "test-pilot" });
	c.at(start + 2 * H);
	await c.channel.tell("busy", { user: "test-pilot" });
	await c.channel.setPresence("away", { user: "test-pilot" });
	assert.equal((await c.tick()).step, "idle");
	const off = await clockHero("- **Break after**: off\n");
	assert.equal((await off.tick()).step, "off");
	const status = await runCommand("status", {}, { cwd: c.hero, env: { ...process.env, NOSEDIVE_HERO: "" }, now: c.now });
	assert.equal((status as { breaktime: { on: boolean } }).breaktime.on, true);
	assert.equal((status as { breaktime: { afterMs: number } }).breaktime.afterMs, H);
});

test("after Wrap up, the pilot's next action leaves away by wrap-up as it is, and the idle takeover stays quiet that working day (no carrying on overnight)", async () => {
	const c = await clockHero("- **Break after**: 1h\n- **Take over after**: 5m\n");
	const { takeoverConfig, takeoverTick } = await import("./takeover.ts");
	const takeover = () => takeoverTick(c.channel, takeoverConfig(join(findHero(c.hero, { ...process.env, NOSEDIVE_HERO: "" }).local)), "s1");
	const env = { cwd: c.hero, env: { ...process.env, NOSEDIVE_HERO: "" }, now: c.now };
	const start = c.now();
	await c.channel.tell("go", { user: "test-pilot" });
	for (const m of [20, 40, 61]) {
		c.at(start + m * MIN);
		await c.channel.tell("busy", { user: "test-pilot" });
	}
	await c.tick();
	await c.pick("Wrap up for me");
	await c.tick();
	c.at(start + 70 * MIN);
	// brij's auto-return (an action in the page while away) and a typing ping: both leave the wrap-up's away.
	await runCommand("presence", { presence: "here", auto: true, via: "brij" }, { ...env, writer: { rpc: { app: "brij" } } as never }).catch(() => undefined);
	await runCommand("presence", { active: true, pilot: "test-pilot", via: "brij" }, { ...env, writer: { rpc: { app: "brij" } } as never }).catch(() => undefined);
	assert.deepEqual([(await c.channel.pilotPresence()).presence, (await c.channel.pilotPresence()).by], ["away", BY_WRAP_UP]);
	// The pilot's own Here: then no takeover for the rest of the day, however long they leave it.
	await c.channel.setPresence("here", { user: "test-pilot" });
	c.at(start + 120 * MIN);
	assert.equal((await takeover()).step, "idle", "no warning");
	c.at(start + 180 * MIN);
	assert.equal((await takeover()).step, "idle", "never away by timeout that night");
	assert.equal((await c.channel.pilotPresence()).presence, "here");
	// The next working day (after a 4 h gap): the takeover runs again.
	c.at(start + 24 * H);
	await c.channel.tell("morning", { user: "test-pilot" });
	c.at(start + 24 * H + 3 * MIN);
	assert.equal((await takeover()).step, "warned", "a new day: the idle timer is back (it warns at half a 5 min timer)");
});

test("Wrap up while away by the idle timer moves them to away by wrap-up; never out of stop", async () => {
	const c = await clockHero("- **Break after**: 1h\n");
	const start = c.now();
	await c.channel.tell("go", { user: "test-pilot" });
	c.at(start + 61 * MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	await c.tick();
	await c.channel.setPresence("away", { user: "timeout" });
	await c.pick("Wrap up for me");
	await c.tick();
	assert.deepEqual([(await c.channel.pilotPresence()).presence, (await c.channel.pilotPresence()).by], ["away", BY_WRAP_UP]);
	const st = await clockHero("- **Break after**: 1h\n");
	const s0 = st.now();
	await st.channel.tell("go", { user: "test-pilot" });
	st.at(s0 + 61 * MIN);
	await st.channel.tell("busy", { user: "test-pilot" });
	await st.tick();
	await st.pick("Wrap up for me");
	await st.channel.setPresence("stop", { user: "test-pilot" });
	await st.tick();
	assert.equal((await st.channel.pilotPresence()).presence, "stop", "stop stays stop");
});

test("katy's own session can't answer the End of day question (only the pilot, through an app; katy settles); an earlier day's pick says so", async () => {
	const c = await clockHero("- **Break after**: 1h\n");
	const start = c.now();
	await c.channel.tell("go", { user: "test-pilot" });
	c.at(start + 61 * MIN);
	await c.channel.tell("busy", { user: "test-pilot" });
	await c.tick();
	const q = (await c.questions()).pop()!;
	const env = { cwd: c.hero, env: { ...process.env, NOSEDIVE_HERO: "" }, now: c.now, writer: { session: "s1" } as never };
	await assert.rejects(runCommand("answer", { question: q.id, option: q.options[0]!.id, pilot: "test-pilot" }, env), (e: { code?: string }) => e.code === "not-pilot");
	// The next day, the pilot picks on yesterday's question: it was yesterday's.
	c.at(start + 24 * H);
	await c.channel.tell("morning", { user: "test-pilot" });
	await c.channel.answer(q.id, q.options[3]!.id, { user: "test-pilot" });
	assert.equal((await c.tick()).step, "idle");
	const said = (await c.channel.items()).filter((i) => i.kind === "message" && /earlier day's End of day/.test((i as { text: string }).text));
	assert.equal(said.length, 1);
	await c.tick();
	assert.equal((await c.channel.items()).filter((i) => i.kind === "message" && /earlier day's End of day/.test((i as { text: string }).text)).length, 1, "once");
});

test("I'm done quiets the idle takeover all night, not for 4 h; the next morning's action starts a normal day", async () => {
	const c = await clockHero("- **Break after**: 1h\n- **Take over after**: 5m\n");
	const { takeoverConfig, takeoverTick } = await import("./takeover.ts");
	const takeover = () => takeoverTick(c.channel, takeoverConfig(join(findHero(c.hero, { ...process.env, NOSEDIVE_HERO: "" }).local)), "s1");
	const start = c.now();
	await c.channel.tell("go", { user: "test-pilot" });
	for (const m of [20, 40, 61]) {
		c.at(start + m * MIN);
		await c.channel.tell("busy", { user: "test-pilot" });
	}
	await c.tick();
	await c.pick("I'm done");
	await c.tick();
	for (const h of [1, 4, 4.1, 6, 8]) {
		c.at(start + 61 * MIN + h * H);
		assert.equal((await takeover()).step, "idle", `no takeover ${h} h later`);
	}
	assert.equal((await c.channel.pilotPresence()).presence, "here", "never away by timeout overnight");
	c.at(start + 61 * MIN + 14 * H);
	await c.channel.tell("morning", { user: "test-pilot" });
	c.at(start + 61 * MIN + 14 * H + 3 * MIN);
	assert.equal((await takeover()).step, "warned", "the next morning: the idle timer as usual");
});

test("the End of day's times are on the pilot's clock (their pilot doc's zone, else the one their app sends), and each button has a hint", async () => {
	// The pilot is at UTC-5 (Toronto in December) and starts at 09:28 their time: "since 09:28", whatever the machine's zone.
	const day = async (pilotZone: string | undefined, ...zones: string[]) => {
		const c = await clockHero("- **Break after**: 1h\n", pilotZone);
		const start = Date.parse("2026-12-10T14:28:00Z");
		c.at(start);
		await c.channel.tell("start my day", { user: "test-pilot" });
		for (const timeZone of zones) await c.channel.activity({ user: "test-pilot" }, { timeZone });
		c.at(start + 61 * MIN);
		await c.channel.tell("still going", { user: "test-pilot" });
		assert.equal((await c.tick()).step, "opened");
		const head = (await c.channel.items()).find((i) => i.kind === "message" && (i as { title?: string }).title === BREAK_TITLE) as { text: string };
		return { c, head };
	};
	const toronto = await day(undefined, "America/Toronto");
	assert.match(toronto.head.text, /since 09:28\./);
	const q = (await toronto.c.questions()).pop()! as { options: { label: string; hint?: string }[] };
	assert.deepEqual(q.options.map((o) => [o.label, o.hint]), BREAK_OPTIONS.map((label) => [label, BREAK_HINTS[label]]));
	assert.ok(q.options.every((o) => o.hint), "every button carries a hint");
	assert.match(BREAK_HINTS["I'm done"], /no carrying on while you're idle/);
	assert.doesNotMatch(BREAK_HINTS["Not today"], /no carrying on/, "Not today and I'm done differ");
	// Snooze 1 h answers on the pilot's clock too.
	await toronto.c.pick("Snooze 1 h");
	await toronto.c.tick();
	const snoozed = (await toronto.c.channel.items()).filter((i) => i.kind === "message" && i.from === "katy").pop() as { text: string };
	assert.match(snoozed.text, /after 11:29 /, "an hour after the 10:29 pick, Toronto time");
	assert.match((await day("Asia/Kolkata", "America/Toronto")).head.text, /since 19:58\./, "the pilot doc's zone wins over the app's");
	assert.match((await day("Nowhere/Land", "America/Toronto")).head.text, /since 09:28\./, "an invalid pilot doc zone is ignored: the app's counts");
	assert.match((await day(undefined, "America/Toronto", "Mars/Olympus")).head.text, /since 09:28\./, "an invalid zone is ignored: the latest valid one counts");
	assert.match((await day("Nowhere/Land")).head.text, new RegExp(`since ${wallClock(Date.parse("2026-12-10T14:28:00Z"))}\\.`), "neither: the machine's, as before");
	assert.equal(parseBreak("- **Timezone**: America/Toronto")?.timeZone, undefined, "KATY.md sets no zone");
});
