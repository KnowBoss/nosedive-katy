import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { awayTick, span, type Unsafe } from "./away.ts";
import { parseUntil, runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { makeHero } from "./test-hero.ts";
import { awayConfig, DEFAULT_WIND_DOWN_MS, parseAway, takeoverConfig, takeoverTick } from "./takeover.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;

test("away for: the KATY.md lines, and --until's forms", () => {
	assert.deepEqual(parseAway("## Working in my absence\n\n- **Away for**: 2h\n- **Wind down before**: 10m\n"), { awayForMs: 2 * HOUR, windDownMs: 10 * MIN });
	assert.deepEqual(parseAway("- **Take over after**: 5m"), { awayForMs: null, windDownMs: DEFAULT_WIND_DOWN_MS }, "no line: open-ended, 15 min lead");
	assert.deepEqual(parseAway("- Away for: off"), { awayForMs: null, windDownMs: DEFAULT_WIND_DOWN_MS });
	const now = Date.parse("2026-12-10T10:00:00.000Z");
	assert.equal(parseUntil("2h", now), new Date(now + 2 * HOUR).toISOString());
	assert.equal(parseUntil("open", now), null);
	assert.equal(parseUntil("", now), null);
	const at = new Date(now);
	at.setHours(at.getHours() + 3, 15, 0, 0);
	const hhmm = `${String(at.getHours()).padStart(2, "0")}:15`;
	assert.equal(parseUntil(hhmm, now), at.toISOString(), "a local time later today");
	assert.equal(parseUntil("2026-12-10T12:00:00Z", now), "2026-12-10T12:00:00.000Z");
	assert.throws(() => parseUntil("2026-12-09T12:00:00Z", now), /past/);
	assert.throws(() => parseUntil("soonish", now), /--until takes/);
	assert.equal(span(2 * HOUR), "2h");
	assert.equal(span(90 * MIN), "1h 30m");
	assert.equal(span(20_000), "20s");
});

async function awayHero(katyMd = "") {
	const hero = makeHero();
	const found = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	mkdirSync(found.local, { recursive: true });
	if (katyMd) writeFileSync(join(found.local, "KATY.md"), katyMd);
	let t = Date.parse("2026-12-10T10:00:00.000Z");
	const now = () => t;
	const channel = heroChannel(found, now);
	let unsafe: Unsafe[] = [];
	const tick = () => awayTick(channel, awayConfig(found.local), "s1", () => unsafe);
	return { hero, channel, now, at: (ms: number) => (t = ms), tick, setUnsafe: (list: Unsafe[]) => (unsafe = list), env: { cwd: hero, now } };
}

test("a timed away: wind-down inbound before the end (with what is unpushed), then stop by away-ended and the digest", async () => {
	const c = await awayHero();
	const start = c.now();
	const set = await runCommand("presence", { presence: "away", until: "2h", pilot: "test-pilot" }, c.env) as { presence: { presence: string; until: string } };
	assert.equal(set.presence.until, new Date(start + 2 * HOUR).toISOString());
	await runCommand("connect", { session: "s1", harness: "codex" }, c.env);
	await c.channel.say("s1", "PR #51 (tidy the README) is ready for you to approve.", { title: "PR #51 ready", attention: "look" });
	await c.channel.ask("s1", "Rename the flag: --kind or --attention?", ["--kind", "--attention"], { attention: "decide" });
	c.at(start + 2 * HOUR - 16 * MIN);
	assert.equal((await c.tick()).step, "running");
	c.setUnsafe([{ path: "/w/feat-a", branch: "work/feat-a", dirty: true, unpushed: 2 }]);
	c.at(start + 2 * HOUR - 15 * MIN);
	const wound = await c.tick();
	assert.equal(wound.step, "wind-down");
	assert.equal((await c.tick()).step, "running", "one wind-down per away");
	const signal = (await c.channel.events()).find((event) => event.kind === "signal" && event.type === "wind-down");
	assert.deepEqual(JSON.parse((signal as unknown as { data: { unsafe: string } }).data.unsafe), [{ path: "/w/feat-a", branch: "work/feat-a", dirty: true, unpushed: 2 }]);
	const items = await c.channel.items(100);
	assert.ok(items.some((item) => item.kind === "message" && (item as { title?: string }).title?.startsWith("Winding down: your away ends at")));
	// The katy session hears it on a hooked wait: a wind-down inbound.
	assert.ok((await c.channel.take("s1")).some((item) => item.kind === "wind-down"));
	// Packed by the end but one thing: listed as couldn't make safe.
	c.setUnsafe([{ path: "/w/feat-b", branch: null, dirty: false, unpushed: 0 }]);
	c.at(start + 2 * HOUR);
	const ended = await c.tick();
	assert.equal(ended.step, "ended");
	const presence = await c.channel.pilotPresence();
	assert.deepEqual([presence.presence, presence.by], ["stop", "away-ended"]);
	const digest = (await c.channel.items(100)).find((item) => item.kind === "message" && (item as { title?: string }).title?.startsWith("Back from your")) as unknown as { title: string; text: string };
	assert.equal(digest.title, "Back from your 2h: here's what shipped, what's packed, what needs you");
	assert.match(digest.text, /\*\*What shipped\*\*\n- PR #51 ready/);
	assert.match(digest.text, /\*\*What needs you\*\*\n- Rename the flag/);
	assert.match(digest.text, /\*\*Couldn't make safe\*\*\n- `\/w\/feat-b` \(detached\)/);
	// Stopped: publishing refuses, as any stop.
	await assert.rejects(runCommand("push", {}, c.env), (error: { code?: string }) => error.code === "stopped");
	assert.equal((await c.tick()).step, "off");
});

test("+1 h: from the wind-down thread extends; from the digest resumes; --extend and the header do the same; returning early ends the clock", async () => {
	const c = await awayHero("- **Wind down before**: 10m\n");
	const start = c.now();
	await runCommand("presence", { presence: "away", until: "1h", pilot: "test-pilot" }, c.env);
	c.at(start + 50 * MIN);
	await c.tick();
	const windQ = (await c.channel.items(100)).filter((item) => item.kind === "question").pop() as { id: string; options: { id: string; label: string }[]; away?: string };
	assert.equal(windQ.away, "wind-down");
	await c.channel.answer(windQ.id, windQ.options[0]!.id, { user: "test-pilot" });
	const extended = await c.tick();
	assert.deepEqual([extended.step, extended.until], ["extended", new Date(start + 2 * HOUR).toISOString()]);
	const p = await c.channel.pilotPresence();
	assert.equal(p.since, new Date(start).toISOString(), "an extension keeps the away's start");
	assert.equal((await c.tick()).step, "running", "applied once");
	c.at(start + 2 * HOUR);
	assert.equal((await c.tick()).step, "ended", "a tick past the end stops, wound down or not");
	const endQ = (await c.channel.items(100)).filter((item) => item.kind === "question").pop() as { id: string; options: { id: string }[]; away?: string };
	assert.equal(endQ.away, "ended");
	await c.channel.answer(endQ.id, endQ.options[0]!.id, { user: "test-pilot" });
	const resumed = await c.tick();
	assert.equal(resumed.step, "extended");
	assert.deepEqual([(await c.channel.pilotPresence()).presence, (await c.channel.pilotPresence()).until], ["away", new Date(start + 3 * HOUR).toISOString()]);
	// The header's +1 h: --extend.
	const more = await runCommand("presence", { extend: "1h", pilot: "test-pilot" }, c.env) as { presence: { until: string } };
	assert.equal(more.presence.until, new Date(start + 4 * HOUR).toISOString());
	// Returning early ends the clock: here has no until.
	await runCommand("presence", { presence: "here", auto: true }, c.env);
	assert.equal((await c.tick()).step, "off");
	await assert.rejects(runCommand("presence", { extend: "1h", pilot: "test-pilot" }, c.env), (error: { code?: string }) => error.code === "not-timed");
});

test("the idle timeout's away takes the pilot's Away for chunk; without it, open-ended", async () => {
	for (const [md, until] of [["- **Take over after**: 5m\n- **Warn before**: 1m\n- **Away for**: 2h\n", true], ["- **Take over after**: 5m\n- **Warn before**: 1m\n", false]] as const) {
		const c = await awayHero(md);
		await c.channel.tell("hi", { user: "test-pilot" });
		const start = c.now();
		const local = findHero(c.hero, { ...process.env, NOSEDIVE_HERO: "" }).local;
		const run = () => takeoverTick(c.channel, takeoverConfig(local), "s1", awayConfig(local).awayForMs);
		c.at(start + 4 * MIN);
		await run();
		c.at(start + 5 * MIN);
		assert.equal((await run()).step, "taken");
		const presence = await c.channel.pilotPresence();
		assert.equal(presence.until ?? null, until ? new Date(start + 5 * MIN + 2 * HOUR).toISOString() : null);
	}
});

test("what isn't packed safely: a worktree with uncommitted changes or commits no remote has", async () => {
	const { spawnSync } = await import("node:child_process");
	const { unsafeWorktrees } = await import("./away.ts");
	const { tempDir } = await import("./test-hero.ts");
	const hero = makeHero();
	const wt = join(tempDir("katy-wt-"), "feat-a");
	const git = (...args: string[]) => spawnSync("git", ["-C", wt, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
	spawnSync("git", ["-C", hero, "worktree", "add", "-q", "-b", "work/feat-a", wt]);
	git("commit", "-q", "--allow-empty", "-m", "local only");
	writeFileSync(join(wt, "draft.md"), "x");
	const found = unsafeWorktrees(findHero(hero, { ...process.env, NOSEDIVE_HERO: "" }));
	assert.equal(found.length, 1);
	assert.equal(found[0]!.branch, "work/feat-a");
	assert.equal(found[0]!.dirty, true);
	assert.ok(found[0]!.unpushed >= 1);
});

test("an old +1 h never extends a later away: it is spent (expired), and the chosen end still stops", async () => {
	const c = await awayHero("- **Wind down before**: 10m\n");
	const start = c.now();
	await runCommand("presence", { presence: "away", until: "1h", pilot: "test-pilot" }, c.env);
	c.at(start + HOUR);
	assert.equal((await c.tick()).step, "ended");
	const old = (await c.channel.items(100)).filter((item) => item.kind === "question").pop() as { id: string; options: { id: string }[]; expired?: boolean };
	assert.equal(old.expired, undefined, "the end's +1 h is live while the pilot is stopped by it");
	// The pilot picks a new away of 30 min with the switch; the old digest's +1 h is spent now.
	await runCommand("presence", { presence: "away", until: "30m", pilot: "test-pilot" }, c.env);
	const spent = (await c.channel.items(100)).find((item) => item.kind === "question" && item.id === old.id) as { expired?: boolean };
	assert.equal(spent.expired, true);
	await c.channel.answer(old.id, old.options[0]!.id, { user: "test-pilot" });
	assert.notEqual((await c.tick()).step, "extended");
	assert.equal((await c.channel.pilotPresence()).until, new Date(start + HOUR + 30 * MIN).toISOString());
	c.at(start + HOUR + 30 * MIN);
	assert.equal((await c.tick()).step, "ended", "the chosen end stops");
});

test("a timed away past its end counts as stop for the gate, even with no app running its clock", async () => {
	const c = await awayHero();
	const start = c.now();
	await runCommand("presence", { presence: "away", until: "30m", pilot: "test-pilot" }, c.env);
	c.at(start + 31 * MIN);
	await assert.rejects(runCommand("push", {}, c.env), (error: { code?: string }) => error.code === "stopped");
	const read = await runCommand("presence", {}, c.env) as { presence: { presence: string; by: string } };
	assert.deepEqual([read.presence.presence, read.presence.by], ["stop", "away-ended"]);
});

test("what isn't packed safely, deeper: a subject repo under a feat's workspace, a branch nobody has checked out; a clean detached checkout is safe", async () => {
	const { spawnSync } = await import("node:child_process");
	const { unsafeWorktrees } = await import("./away.ts");
	const { tempDir } = await import("./test-hero.ts");
	const hero = makeHero();
	const found = findHero(hero, { ...process.env, NOSEDIVE_HERO: "" });
	const sh = (dir: string, ...args: string[]) => spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
	// A remote for the hero, so pushed work is told apart.
	const remote = tempDir("katy-remote-");
	spawnSync("git", ["init", "-q", "--bare", remote]);
	sh(hero, "remote", "add", "origin", remote);
	sh(hero, "push", "-q", "origin", "main");
	// A branch with a local commit, never checked out anywhere now.
	sh(hero, "branch", "work/side");
	const side = join(tempDir("katy-wt-"), "side");
	sh(hero, "worktree", "add", "-q", side, "work/side");
	sh(side, "commit", "-q", "--allow-empty", "-m", "local");
	sh(hero, "worktree", "remove", side);
	// A clean detached checkout at the pushed main: safe.
	const detached = join(tempDir("katy-wt-"), "detached");
	sh(hero, "worktree", "add", "-q", "--detach", detached, "main");
	// A subject repo in a feat's workspace, dirty.
	const repo = join(found.local, "feats", "feat-x", "workspace", "subject");
	mkdirSync(repo, { recursive: true });
	sh(repo, "init", "-q", "-b", "work/feat-x");
	sh(repo, "commit", "-q", "--allow-empty", "-m", "start");
	writeFileSync(join(repo, "todo.md"), "x");
	const list = unsafeWorktrees(found);
	assert.ok(list.some((each) => each.path === repo && each.dirty), "the subject repo is listed");
	assert.ok(list.some((each) => each.branch === "work/side" && each.checkedOut === false && each.unpushed === 1), "the branch no checkout has");
	assert.equal(list.some((each) => each.path === detached), false, "a clean detached checkout at a pushed commit is safe");
});
