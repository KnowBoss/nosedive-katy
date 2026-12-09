import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand, type Env } from "./commands.ts";
import { serveRpc } from "./rpc.ts";
import { makeHero, startApp } from "./test-hero.ts";

/**
 * Decision refuse-writes (Dan Stace, 2026-12-09): while a session holds katy's claim, katy's conversation takes writes
 * only from that session and the apps connected through katy:rpc.
 */
const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PILOT = { pilot: "dan", via: "brij" };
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
	await runCommand("connect", { session: "s1", harness: "claude-code" }, env);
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

test("katy's own session writes, by KATY_SESSION, and that counts as hearing from it", async () => {
	const hero = await claimed(Date.parse("2026-12-09T10:00:00Z"));
	const told = cli(hero, "tell", { text: "braindump please", ...PILOT }, { KATY_SESSION: "s1" });
	assert.equal(told.ok, true, told.error);
	const status = cli(hero, "status", {});
	assert.notEqual(status.katy.seenAt, "2026-12-09T10:00:00.000Z", "the write touched the claim");
	assert.equal(status.katy.state, "busy");
	assert.equal(cli(hero, "hire", { pilot: "dan", name: "ada-moss" }, { KATY_SESSION: "s1" }).ok, true);
});

test("an app connected through katy:rpc writes: in band, and by the token its ready event carries", async () => {
	const hero = await claimed();
	startApp(hero);
	const app = await rpcFor(hero, "brij");
	try {
		assert.equal(typeof app.ready.token, "string");
		assert.equal(app.ready.version, "1.6.0");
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
	assert.match(after.error, /KATY_TOKEN is not a token any running katy:rpc issued/);
});

test("an unnamed katy:rpc writes in band, and gets no token", async () => {
	const hero = await claimed();
	const app = await rpcFor(hero);
	try {
		assert.equal(app.ready.token, undefined);
		assert.equal((await app.call("tell", { text: "from an rpc", ...PILOT })).ok, true);
	} finally {
		await app.close();
	}
});

test("anyone else is refused, loudly, and nothing is written", async () => {
	const hero = await claimed();
	const before = log(hero);
	const stray = cli(hero, "tell", { text: "test message", ...PILOT });
	assert.equal(stray.ok, false);
	assert.equal(stray.code, "not-katy");
	assert.equal(stray.status, 403);
	assert.match(stray.error, /session s1 \(claude-code on .*, chat mode, busy\)/);
	assert.match(stray.error, new RegExp(`hero testhero \\(${hero.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`));
	assert.match(stray.error, /One orchestrator session works best/);
	assert.match(stray.error, /NOSEDIVE_HERO/);
	assert.equal(cli(hero, "tell", { text: "x", ...PILOT }, { KATY_SESSION: "s2" }).code, "not-katy");
	assert.match(cli(hero, "tell", { text: "x", ...PILOT }, { KATY_SESSION: "s2" }).error, /KATY_SESSION names session s2, which is not katy/);
	assert.equal(cli(hero, "tell", { text: "x", ...PILOT }, { KATY_TOKEN: "forged" }).code, "not-katy");
	// Every pilot-side write, not only tell: an answer could read as an approval.
	assert.equal(cli(hero, "answer", { question: "q", option: "o", pilot: "dan" }).code, "not-katy");
	assert.equal(cli(hero, "braindump", {}).code, "not-katy");
	assert.equal(cli(hero, "close", { thread: "00000000-0000-4000-8000-000000000001", pilot: "dan" }).code, "not-katy");
	assert.equal(log(hero), before, "nothing was written");
	// Reads stay open to all; katy's own close names its session, which the claim checks as before.
	assert.equal(cli(hero, "status", {}).ok, true);
	assert.equal(cli(hero, "thread", {}).ok, true);
	assert.equal(cli(hero, "close", { session: "s2", thread: "00000000-0000-4000-8000-000000000001" }).code, "taken-over");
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
