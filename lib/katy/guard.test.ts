import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BY_NAME, COMMANDS, runCommand, type Command, type Env } from "./commands.ts";
import { GUARDED, SESSION_FORM } from "./guard.ts";
import { RPC_VERSION, serveRpc } from "./rpc.ts";
import { makeHero, startApp } from "./test-hero.ts";

/**
 * Decision refuse-writes: while a session holds katy's claim, katy's conversation takes writes
 * only from that session and the apps connected through katy:rpc.
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PILOT = { pilot: "test-pilot", via: "brij" };
const log = (hero: string) => readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8");

/** `nosedive katy:<method>` as a separate process run in `hero`, with KATY_SESSION / KATY_TOKEN as given (and no others). */
function cli(hero: string, method: string, params: Record<string, unknown>, as: { KATY_SESSION?: string; KATY_TOKEN?: string } = {}) {
	const { KATY_SESSION: _s, KATY_TOKEN: _t, ...env } = process.env;
	const res = spawnSync(process.execPath, [join(repo, "lib", "katy", "cli-main.ts"), method, JSON.stringify(params)], { cwd: hero, encoding: "utf8", env: { ...env, NOSEDIVE_HERO: "", ...as } });
	const json = JSON.parse(res.stdout.trim().split("\n").at(-1) ?? "{}");
	assert.equal(res.status, json.ok ? 0 : 1, "a failure exits 1");
	return json as Record<string, any>;
}

/** A hero whose katy is session s1, connected in chat mode at `at` (default: now). */
async function claimed(at?: number) {
	const hero = makeHero();
	const env: Env = { cwd: hero, ...(at !== undefined ? { now: () => at } : {}) };
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5" }, env);
	return hero;
}

/** A named katy:rpc for `app` in `hero`: its ready event, a call, and close. */
async function rpcFor(hero: string, app?: string) {
	const input = new PassThrough();
	const output = new PassThrough();
	const lines: Record<string, any>[] = [];
	const waiters: (() => void)[] = [];
	let buffer = "";
	output.on("data", (chunk: Buffer) => {
		buffer += chunk.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part) lines.push(JSON.parse(part));
		for (const wake of waiters.splice(0)) wake();
	});
	const hold = setInterval(() => undefined, 1_000);
	const done = serveRpc(input, output, { cwd: hero }, app ? { app } : {});
	const next = async (match: (line: Record<string, any>) => boolean) => {
		for (;;) {
			const found = lines.find(match);
			if (found) return found;
			await new Promise<void>((resolve) => waiters.push(resolve));
		}
	};
	const ready = await next((line) => line.event === "ready");
	let id = 0;
	return {
		ready,
		call: async (method: string, params: Record<string, unknown>) => {
			const mine = ++id;
			input.write(JSON.stringify({ id: mine, method, params }) + "\n");
			return next((line) => line.id === mine);
		},
		close: async () => {
			input.end();
			await done;
			clearInterval(hold);
		},
	};
}

test("no claim: anyone writes, as before", async () => {
	const hero = makeHero();
	const told = cli(hero, "tell", { text: "hello", ...PILOT });
	assert.equal(told.ok, true, told.error);
	assert.match(log(hero), /"text":"hello"/);
});

test("katy's own session writes, by KATY_SESSION; the write never refreshes the claim", async () => {
	const hero = await claimed(Date.parse("2026-12-09T10:00:00Z"));
	const told = cli(hero, "tell", { text: "braindump please", ...PILOT }, { KATY_SESSION: "s1" });
	assert.equal(told.ok, true, told.error);
	const status = cli(hero, "status", {});
	assert.equal(status.katy.seenAt, "2026-12-09T10:00:00.000Z", "a guarded write leaves seenAt alone");
	assert.equal(cli(hero, "hire", { pilot: "test-pilot", name: "ada-moss" }, { KATY_SESSION: "s1" }).ok, true);
});

test("an app connected through katy:rpc writes: in band, and by the token its ready event carries", async () => {
	const hero = await claimed();
	startApp(hero);
	const app = await rpcFor(hero, "brij");
	try {
		assert.equal(typeof app.ready.token, "string");
		assert.equal(app.ready.version, RPC_VERSION);
		const rpcRecord = readFileSync(join(hero, ".nosedive", "local", "katy", "rpc", "brij.json"), "utf8");
		assert.doesNotMatch(rpcRecord, new RegExp(app.ready.token), "only the token's hash is written down");
		const inBand = await app.call("tell", { text: "from brij", ...PILOT });
		assert.equal(inBand.ok, true, inBand.error);
		const answered = cli(hero, "approval", { approval: "a1", outcome: "deny", command: "git push origin main" }, { KATY_TOKEN: app.ready.token });
		assert.equal(answered.ok, true, answered.error);
	} finally {
		await app.close();
	}
	// The token dies with its rpc.
	const after = cli(hero, "approval", { approval: "a2", outcome: "deny", command: "git push origin main" }, { KATY_TOKEN: app.ready.token });
	assert.equal(after.code, "not-katy");
	assert.match(after.error, /neither katy's session nor a running app/);
});

test("an unnamed katy:rpc is no app: it reads, gets no token, and its writes are refused while katy is claimed", async () => {
	const hero = await claimed();
	startApp(hero);
	const before = log(hero);
	const app = await rpcFor(hero);
	try {
		assert.equal(app.ready.token, undefined);
		assert.equal((await app.call("status", {})).ok, true, "reads stay open");
		const told = await app.call("tell", { text: "from an rpc", ...PILOT });
		assert.equal(told.code, "not-katy");
		assert.match(told.error, /an unnamed katy:rpc is no app/);
	} finally {
		await app.close();
	}
	assert.equal(log(hero), before, "nothing was written");
});

test("a named katy:rpc writes only while its app runs", async () => {
	const hero = await claimed();
	const before = log(hero);
	// No app named so is running (no serve.json): refused, even named.
	const ghost = await rpcFor(hero, "ghost");
	try {
		const told = await ghost.call("tell", { text: "from a ghost", ...PILOT });
		assert.equal(told.code, "not-katy");
		assert.match(told.error, /ghost is not a running app holding its katy:rpc/);
		assert.equal((await ghost.call("thread", {})).ok, true, "reads stay open");
	} finally {
		await ghost.close();
	}
	assert.equal(log(hero), before, "nothing was written");
	// brij up: its named rpc writes.
	startApp(hero);
	const brij = await rpcFor(hero, "brij");
	try {
		assert.equal((await brij.call("tell", { text: "from brij", ...PILOT })).ok, true);
	} finally {
		await brij.close();
	}
});

test("anyone else is refused, loudly, and nothing is written", async () => {
	const hero = await claimed();
	const before = log(hero);
	const stray = cli(hero, "tell", { text: "test message", ...PILOT });
	assert.equal(stray.ok, false);
	assert.equal(stray.code, "not-katy");
	assert.equal(stray.status, 403);
	assert.match(stray.error, /whose katy is a claude-code session on .*, in chat mode \(busy\)/);
	// It names no session id, and never invites KATY_SESSION: a stray agent gets nothing to copy.
	assert.doesNotMatch(stray.error, /\bs1\b/);
	assert.doesNotMatch(stray.error, /KATY_SESSION|KATY_TOKEN/);
	assert.match(stray.error, /You probably meant a different hero/);
	assert.match(stray.error, new RegExp(`hero testhero \\(${hero.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`));
	assert.match(stray.error, /One orchestrator session works best/);
	assert.match(stray.error, /NOSEDIVE_HERO/);
	assert.equal(cli(hero, "tell", { text: "x", ...PILOT }, { KATY_SESSION: "s2" }).code, "not-katy");
	assert.doesNotMatch(cli(hero, "tell", { text: "x", ...PILOT }, { KATY_SESSION: "s2" }).error, /\bs[12]\b/);
	assert.equal(cli(hero, "tell", { text: "x", ...PILOT }, { KATY_TOKEN: "forged" }).code, "not-katy");
	// Every pilot-side write, not only tell: an answer could read as an approval.
	assert.equal(cli(hero, "answer", { question: "q", option: "o", pilot: "test-pilot" }).code, "not-katy");
	assert.equal(cli(hero, "braindump", {}).code, "not-katy");
	assert.equal(cli(hero, "close", { thread: "00000000-0000-4000-8000-000000000001", pilot: "test-pilot" }).code, "not-katy");
	// A rename as the pilot is the pilot's write too (katy-rpc 1.27.6): no stray process retitles as them.
	assert.equal(cli(hero, "thread-title", { thread: "00000000-0000-4000-8000-000000000001", title: "Mine now", pilot: "test-pilot" }).code, "not-katy");
	assert.equal(log(hero), before, "nothing was written");
	// Reads stay open to all; katy's own close names its session, which the claim checks as before.
	assert.equal(cli(hero, "status", {}).ok, true);
	assert.equal(cli(hero, "thread", {}).ok, true);
	assert.equal(cli(hero, "close", { session: "s2", thread: "00000000-0000-4000-8000-000000000001" }).code, "taken-over");
	assert.equal(cli(hero, "thread-title", { session: "s2", thread: "00000000-0000-4000-8000-000000000001", title: "x" }).code, "taken-over");
});

test("park and unpark as the pilot are guarded writes; katy's own <session> form is held by the claim, not the guard", async () => {
	const hero = await claimed();
	const thread = ((await runCommand("tell", { text: "an idea for later", ...PILOT }, { cwd: hero })) as { thread: string }).thread;
	const before = log(hero);
	// A stray process parks or unparks as the pilot: refused, nothing written.
	for (const name of ["park", "unpark"]) {
		const stray = cli(hero, name, { thread, ...PILOT });
		assert.equal(stray.code, "not-katy", `${name} --pilot from a stray process`);
		assert.equal(stray.status, 403);
		assert.equal(cli(hero, name, { thread, ...PILOT }, { KATY_SESSION: "s2" }).code, "not-katy", `${name} --pilot from another session`);
	}
	assert.equal(log(hero), before, "nothing was written");
	// Katy's session gives the pilot's form.
	assert.equal(cli(hero, "park", { thread, ...PILOT }, { KATY_SESSION: "s1" }).changed, true);
	// A running app holding its named katy:rpc gives it too: in band, and by its token.
	startApp(hero);
	const app = await rpcFor(hero, "brij");
	try {
		const unparked = await app.call("unpark", { thread, ...PILOT });
		assert.equal(unparked.ok, true, unparked.error);
		const parked = cli(hero, "park", { thread, ...PILOT }, { KATY_TOKEN: app.ready.token });
		assert.equal(parked.ok, true, parked.error);
		assert.equal(parked.changed, true);
	} finally {
		await app.close();
	}
	// Katy's own form passes the guard with no KATY_SESSION: the claim holds it to its session.
	const own = cli(hero, "unpark", { session: "s1", thread });
	assert.equal(own.ok, true, own.error);
	assert.equal(own.changed, true);
	assert.equal(cli(hero, "park", { session: "s2", thread }).code, "taken-over");
	assert.equal(cli(hero, "unpark", { session: "s2", thread }).code, "taken-over");
});

test("SESSION_FORM is exactly the guarded commands with both katy's <session> form and the pilot's --pilot form", () => {
	const forms = (command: Command) => command.usage.split(" | ");
	// Any <session> argument and any --pilot flag, whatever else the usage says, so a reworded usage can't slip past.
	const sessionForm = (usage: string) => /(^| )\[?<session>\]?( |$)/.test(usage);
	const pilotForm = (usage: string) => /(^| )\[?--pilot( |$)/.test(usage);
	for (const name of SESSION_FORM) {
		assert.ok(GUARDED.has(name), `${name} is guarded`);
		const command = BY_NAME.get(name);
		assert.ok(command, `katy has a command ${name}`);
		assert.ok(forms(command).some((usage) => sessionForm(usage) && !pilotForm(usage)), `${name} has katy's <session> form`);
		assert.ok(forms(command).some((usage) => pilotForm(usage) && !sessionForm(usage)), `${name} has the pilot's --pilot form`);
	}
	// A new dual-form command can't skip the set (and so be refused in katy's own form) or the guard (and so let a stray --pilot write).
	const dual = COMMANDS.filter((command) => forms(command).some(sessionForm) && forms(command).some(pilotForm)).map((command) => command.name);
	assert.deepEqual(dual.sort(), [...SESSION_FORM].sort(), "the dual-form commands are SESSION_FORM");
});

test("every SESSION_FORM command's <session> form, from a session that doesn't hold the claim, is refused taken-over and writes nothing", async () => {
	const hero = await claimed();
	const thread = ((await runCommand("tell", { text: "a thread to act on", ...PILOT }, { cwd: hero })) as { thread: string }).thread;
	// The <session> form's params past session and thread, per command: a new SESSION_FORM entry fails here until it has its own.
	const extra: Record<string, Record<string, unknown>> = { close: {}, "thread-title": { title: "Not yours" }, park: {}, unpark: {} };
	const before = log(hero);
	for (const name of SESSION_FORM) {
		assert.ok(extra[name], `${name} has its <session> form's params in this test`);
		// The guard lets it through (no --pilot); the claim refuses it, with no KATY_SESSION and with the wrong one.
		assert.equal(cli(hero, name, { session: "s2", thread, ...extra[name] }).code, "taken-over", `${name} <session> from a stray process`);
		assert.equal(cli(hero, name, { session: "s2", thread, ...extra[name] }, { KATY_SESSION: "s2" }).code, "taken-over", `${name} <session> as another session`);
	}
	assert.equal(log(hero), before, "nothing was written");
});

test("park checks katy's claim under the log's lock: a session taken over while it waited writes nothing", async () => {
	const hero = await claimed();
	const thread = ((await runCommand("tell", { text: "park me", ...PILOT }, { cwd: hero })) as { thread: string }).thread;
	// s1 parks as katy, but s2 takes the claim over while the park waits for the log's lock.
	const lock = join(hero, ".nosedive", "local", "katy", "log.lock");
	const { mkdirSync, rmdirSync, writeFileSync } = await import("node:fs");
	mkdirSync(lock);
	const park = runCommand("park", { session: "s1", thread }, { cwd: hero, writer: { session: "s1" } }).then(() => "ok", (error: { code?: string }) => error.code);
	await new Promise((resolve) => setTimeout(resolve, 100));
	const claimFile = join(hero, ".nosedive", "local", "katy", "claim.json");
	writeFileSync(claimFile, JSON.stringify({ ...JSON.parse(readFileSync(claimFile, "utf8")), session: "s2" }));
	rmdirSync(lock);
	assert.equal(await park, "taken-over");
	assert.doesNotMatch(log(hero), /"kind":"park"/);
});

test("in-process callers (katy's own code) are not the process boundary: no writer, no guard", async () => {
	const hero = await claimed();
	assert.equal((await runCommand("tell", { text: "in process", ...PILOT }, { cwd: hero })).ok, true);
	await assert.rejects(runCommand("tell", { text: "stated", ...PILOT }, { cwd: hero, writer: {} }), { code: "not-katy" });
});

test("a stale claim still guards; a new session takes it over without --take-over, a live one only with it", async () => {
	const start = Date.parse("2026-12-09T09:00:00Z");
	const hero = await claimed(start);
	const later = (minutes: number): Env => ({ cwd: hero, now: () => start + minutes * 60_000 });
	// 10 minutes on, s1 is live: s2 is refused without the pilot's yes.
	await assert.rejects(runCommand("connect", { session: "s2", harness: "codex" }, later(10)), { code: "taken" });
	// 31 minutes on, s1 is stale (gone, as an ended session that never disconnected): the guard still stands...
	await assert.rejects(runCommand("tell", { text: "stray", ...PILOT }, { ...later(31), writer: {} }), { code: "not-katy" });
	// ...and the pilot's new session takes over at once, no --take-over needed.
	const took = await runCommand("connect", { session: "s2", harness: "codex" }, later(31));
	assert.equal(took.tookOver, "s1");
	assert.equal((await runCommand("tell", { text: "now s2", ...PILOT }, { ...later(32), writer: { session: "s2" } })).ok, true);
	await assert.rejects(runCommand("tell", { text: "old s1", ...PILOT }, { ...later(32), writer: { session: "s1" } }), { code: "not-katy" });
	// Disconnecting drops the claim, and the guard with it.
	await runCommand("disconnect", { session: "s2" }, later(33));
	assert.equal((await runCommand("tell", { text: "anyone", ...PILOT }, { ...later(34), writer: {} })).ok, true);
});

test("a write by katy's session id never revives a stale claim: a new session still takes it over plainly", async () => {
	const start = Date.parse("2026-12-09T09:00:00Z");
	const hero = await claimed(start);
	const later = (minutes: number): Env => ({ cwd: hero, now: () => start + minutes * 60_000 });
	// 40 minutes on, s1 is stale. A write naming s1 (say, a process that copied its id) lands, but leaves the claim stale.
	assert.equal((await runCommand("tell", { text: "named s1", ...PILOT }, { ...later(40), writer: { session: "s1" } })).ok, true);
	assert.equal(((await runCommand("status", {}, later(40))).katy as { state: string }).state, "stale");
	const took = await runCommand("connect", { session: "s2", harness: "codex" }, later(41));
	assert.equal(took.tookOver, "s1", "no --take-over needed: the claim stayed stale");
});

test("the guard checks the claim under the log's lock: a write that waited on a takeover is refused", async () => {
	const hero = await claimed();
	// s1 writes as katy, but s2 takes the claim over while that write waits for the log's lock.
	const lock = join(hero, ".nosedive", "local", "katy", "log.lock");
	const { mkdirSync, rmdirSync } = await import("node:fs");
	mkdirSync(lock);
	const write = runCommand("tell", { text: "across a takeover", ...PILOT }, { cwd: hero, writer: { session: "s1" } }).then(() => "ok", (error: { code?: string }) => error.code);
	await new Promise((resolve) => setTimeout(resolve, 100));
	const claimFile = join(hero, ".nosedive", "local", "katy", "claim.json");
	const { writeFileSync } = await import("node:fs");
	writeFileSync(claimFile, JSON.stringify({ ...JSON.parse(readFileSync(claimFile, "utf8")), session: "s2" }));
	rmdirSync(lock);
	assert.equal(await write, "not-katy");
	assert.doesNotMatch(log(hero), /across a takeover/);
});

test("a token counts only while its app runs too: a named rpc for an app that isn't running hands out no working token", async () => {
	const hero = await claimed();
	const before = log(hero);
	const ghost = await rpcFor(hero, "ghost");
	try {
		assert.equal(typeof ghost.ready.token, "string");
		const told = cli(hero, "tell", { text: "via a ghost's token", ...PILOT }, { KATY_TOKEN: ghost.ready.token });
		assert.equal(told.code, "not-katy");
	} finally {
		await ghost.close();
	}
	assert.equal(log(hero), before, "nothing was written");
});
