import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { appPidOf, serveRpc, slotHolder } from "./rpc.ts";
import { makeHero } from "./test-hero.ts";

// An app's katy:rpc slot (`.nosedive/local/katy/rpc/<app>.json`) when a launcher stands between the app and its rpc
// (`npx -y nosedive@dev katy:rpc` is node, then `sh -c`, then katy's node): the rpc's parent isn't the app and may
// outlive it, so an rpc left running after its app exited held the slot, and the app's next start was refused
// (`rpc-running`). The app names itself (`KATY_APP_PID`); a slot whose app is gone is stale.

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const POSIX = process.platform !== "win32";

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const until = async (check: () => boolean, ms: number) => {
	const deadline = Date.now() + ms;
	while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
	return check();
};
/** A pid no process has: one that ran and exited. */
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;
/** A process that runs until killed. */
const sleeper = () => {
	const p = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	p.unref();
	return p;
};

test("slotHolder: a record holds the slot while its pid and, if it names one, its app's pid are alive", () => {
	const up = new Set([10, 20]);
	const isAlive = (pid: number) => up.has(pid);
	assert.equal(slotHolder({ pid: 10 }, 1, isAlive), 10, "no app pid recorded (an older katy's record): its pid decides");
	assert.equal(slotHolder({ pid: 10, appPid: 20 }, 1, isAlive), 10);
	assert.equal(slotHolder({ pid: 30, appPid: 20 }, 1, isAlive), null, "its pid is dead");
	assert.equal(slotHolder({ pid: 10, appPid: 30 }, 1, isAlive), null, "its app is dead: an orphan, stale");
	assert.equal(slotHolder({ pid: 1, appPid: 20 }, 1, isAlive), null, "this process's own");
	assert.equal(slotHolder({}, 1, isAlive), null, "no record");
	assert.equal(slotHolder({ pid: "10" }, 1, isAlive), null, "not a pid");
});

test("appPidOf: the option, else KATY_APP_PID, else none", () => {
	assert.equal(appPidOf({ appPid: 42 }, { KATY_APP_PID: "7" }), 42);
	assert.equal(appPidOf({}, { KATY_APP_PID: "7" }), 7);
	assert.equal(appPidOf({}, {}), undefined);
	assert.equal(appPidOf({}, { KATY_APP_PID: "seven" }), undefined);
	assert.equal(appPidOf({}, { KATY_APP_PID: "0" }), undefined);
});

/** A named rpc in-process; resolves with what it wrote first (ready or refused) and a way to end it. */
async function start(hero: string, appPid?: number) {
	const input = new PassThrough();
	const output = new PassThrough();
	const first = new Promise<Record<string, any>>((resolve) => output.once("data", (chunk: Buffer) => resolve(JSON.parse(chunk.toString().split("\n")[0]!))));
	const hold = setInterval(() => undefined, 1_000);
	const done = serveRpc(input, output, { cwd: hero, env: {} }, { app: "brij", ...(appPid ? { appPid } : {}) });
	const line = await first;
	return { line, end: async () => { input.end(); await done; clearInterval(hold); } };
}

test("a slot whose rpc is alive but whose app is gone is taken over; while the app runs, it is refused", async () => {
	const hero = makeHero();
	const lock = join(hero, ".nosedive", "local", "katy", "rpc", "brij.json");
	mkdirSync(dirname(lock), { recursive: true });
	const orphan = sleeper();
	const app = sleeper();
	try {
		// The rpc runs and its app does: one per app.
		writeFileSync(lock, JSON.stringify({ pid: orphan.pid, app: "brij", appPid: app.pid }));
		const refused = await start(hero, process.pid);
		assert.deepEqual([refused.line.event, refused.line.code], ["refused", "rpc-running"]);
		assert.match(refused.line.error, new RegExp(`pid ${orphan.pid}`));
		await refused.end();
		// Its app is gone, the rpc still runs (a launcher kept it): the slot is stale, the new rpc takes it.
		writeFileSync(lock, JSON.stringify({ pid: orphan.pid, app: "brij", appPid: deadPid() }));
		const taken = await start(hero, process.pid);
		assert.equal(taken.line.event, "ready", JSON.stringify(taken.line));
		const record = JSON.parse(readFileSync(lock, "utf8"));
		assert.deepEqual([record.pid, record.appPid], [process.pid, process.pid], "the slot is this rpc's now, with its app's pid");
		await taken.end();
		// Its own pid dead (as before): stale too.
		writeFileSync(lock, JSON.stringify({ pid: deadPid(), app: "brij" }));
		const again = await start(hero);
		assert.equal(again.line.event, "ready");
		assert.equal(JSON.parse(readFileSync(lock, "utf8")).appPid, undefined, "no app pid given, none recorded");
		await again.end();
	} finally {
		orphan.kill("SIGKILL");
		app.kill("SIGKILL");
	}
});

test("behind a launcher that outlives its app, the rpc stops once the app is gone, and the app's next rpc gets the slot", { skip: !POSIX }, async () => {
	const hero = makeHero();
	const lock = join(hero, ".nosedive", "local", "katy", "rpc", "brij.json");
	const rpcMain = join(repo, "lib", "katy", "rpc-main.ts");
	// The launcher: pipes its own stdin to the rpc's (so the rpc's stdin stays open while the launcher runs) and keeps
	// running after its app is gone, as a launcher's layer may. The app passes its pid as KATY_APP_PID.
	const launcher = `
		const { spawn } = require("node:child_process");
		const rpc = spawn(process.execPath, [${JSON.stringify(rpcMain)}, "--app", "brij", "--protocol", "1"], { cwd: ${JSON.stringify(hero)}, env: { ...process.env, NOSEDIVE_HERO: "" }, stdio: ["pipe", "inherit", "inherit"] });
		process.stdin.on("error", () => {});
		process.stdout.on("error", () => {});
		process.stdin.on("data", (d) => rpc.stdin.write(d));
		setInterval(() => {}, 1000);
	`;
	const appScript = `
		const { spawn } = require("node:child_process");
		const l = spawn(process.execPath, ["-e", ${JSON.stringify(launcher)}], { env: { ...process.env, KATY_APP_PID: String(process.pid) }, stdio: ["pipe", "inherit", "inherit"], detached: true });
		process.stdout.write(JSON.stringify({ event: "launcher", pid: l.pid }) + "\\n");
		setInterval(() => {}, 1000);
	`;
	const app = spawn(process.execPath, ["-e", appScript], { stdio: ["ignore", "pipe", "inherit"] });
	let launcherPid = 0;
	let rpcPid = 0;
	try {
		const lines: Record<string, any>[] = [];
		app.stdout.on("data", (d: Buffer) => {
			for (const l of d.toString().split("\n")) if (l.trim()) lines.push(JSON.parse(l));
		});
		assert.ok(await until(() => lines.some((l) => l.event === "ready"), 15_000), "the rpc served");
		launcherPid = lines.find((l) => l.event === "launcher")!.pid;
		const record = JSON.parse(readFileSync(lock, "utf8"));
		rpcPid = record.pid;
		assert.equal(record.appPid, app.pid, "the slot names the app, not the launcher");
		assert.notEqual(rpcPid, launcherPid);
		app.kill("SIGKILL");
		assert.ok(await until(() => !alive(rpcPid), 10_000), "the rpc stopped with its app");
		assert.ok(alive(launcherPid), "though its launcher still runs, holding its stdin open");
		// The app's next start gets katy.
		const next = await start(hero, process.pid);
		assert.equal(next.line.event, "ready", JSON.stringify(next.line));
		await next.end();
	} finally {
		app.kill("SIGKILL");
		if (launcherPid && alive(launcherPid)) process.kill(launcherPid, "SIGKILL");
		if (rpcPid && alive(rpcPid)) process.kill(rpcPid, "SIGKILL");
	}
});
