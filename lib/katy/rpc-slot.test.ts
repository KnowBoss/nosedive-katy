import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hashToken, holdsRpc, tokenApp } from "./guard.ts";
import { CONVERSATION } from "./state.ts";
import { appPidOf, saveGitTimeout, savesState, serveRpc, slotHolder, writeSlot } from "./rpc.ts";
import { makeHero, tempDir } from "./test-hero.ts";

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

test("appPidOf: the option, else KATY_APP_PID, else none; KATY_APP_PID is taken out of the environment once read", () => {
	assert.equal(appPidOf({ appPid: 42 }, { KATY_APP_PID: "7" }), 42);
	const env: NodeJS.ProcessEnv = { KATY_APP_PID: "7", OTHER: "kept" };
	process.env.KATY_APP_PID = "7";
	assert.equal(appPidOf({}, env), 7);
	assert.deepEqual(env, { OTHER: "kept" }, "a process the rpc starts doesn't inherit its app's pid");
	assert.equal(process.env.KATY_APP_PID, undefined);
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

test("the guard counts a token and a slot only while the rpc's app runs: an orphan whose app is gone stops passing", () => {
	const katyDir = tempDir("katy-guard-");
	mkdirSync(join(katyDir, "rpc"));
	const rpc = sleeper();
	const app = sleeper();
	try {
		const token = "t".repeat(43);
		const write = (appPid: number) => writeFileSync(join(katyDir, "rpc", "brij.json"), JSON.stringify({ pid: rpc.pid, app: "brij", appPid, tokenHash: hashToken(token) }));
		write(app.pid!);
		assert.equal(tokenApp(katyDir, token), "brij");
		assert.equal(holdsRpc(katyDir, "brij", rpc.pid!), true);
		write(deadPid());
		assert.equal(tokenApp(katyDir, token), null, "its app is gone: the token no longer counts");
		assert.equal(holdsRpc(katyDir, "brij", rpc.pid!), false);
	} finally {
		rpc.kill("SIGKILL");
		app.kill("SIGKILL");
	}
});

test("savesState: save-state and state save; not restore, not other commands", () => {
	assert.equal(savesState("save-state", {}), true);
	assert.equal(savesState("state", { step: "save" }), true);
	assert.deepEqual([savesState("state", { step: "restore" }), savesState("restore-state", {}), savesState("tell", {})], [false, false, false]);
});

/**
 * A hero with a bare remote whose pushes take `pushSeconds`, and its katy:rpc started as brij starts it: in a process group
 * of its own, signalled group-wide. Every temp dir goes after the test (tempDir).
 */
async function savingRpc(pushSeconds: number, env: NodeJS.ProcessEnv = {}) {
	const git = (dir: string, ...args: string[]) => {
		const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
		assert.equal(res.status, 0, res.stderr);
		return res.stdout.trim();
	};
	const remote = tempDir("katy-remote-");
	git(remote, "init", "-q", "--bare", "-b", "main");
	const hero = makeHero();
	git(hero, "remote", "add", "origin", remote);
	git(hero, "push", "-q", "origin", "main");
	git(hero, "config", "user.email", "pilot@example.com");
	git(hero, "config", "user.name", "Pilot");
	const slow = join(tempDir("katy-slow-"), "receive-pack.sh");
	writeFileSync(slow, `#!/bin/sh\nsleep ${pushSeconds}\nexec git-receive-pack "$@"\n`);
	chmodSync(slow, 0o755);
	git(hero, "config", "remote.origin.receivepack", slow);
	const proc = spawn(process.execPath, [join(repo, "lib", "katy", "rpc-main.ts")], { cwd: hero, env: { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot", ...env }, stdio: ["pipe", "pipe", "inherit"], detached: true });
	const lines: Record<string, any>[] = [];
	let buffer = "";
	proc.stdout!.on("data", (chunk: Buffer) => {
		buffer += chunk.toString();
		const parts = buffer.split("\n");
		buffer = parts.pop()!;
		for (const part of parts) if (part) lines.push(JSON.parse(part));
	});
	const exited = new Promise<string>((resolve) => proc.on("exit", (code, signal) => resolve(signal ?? String(code))));
	assert.ok(await until(() => lines.some((l) => l.event === "ready"), 15_000), "ready");
	proc.stdin!.write(`${JSON.stringify({ id: 1, method: "tell", params: { text: "kept", pilot: "test-pilot" } })}\n`);
	assert.ok(await until(() => lines.some((l) => l.id === 1), 10_000), "told");
	/** brij stopping: stdin ends, then a SIGTERM to the rpc's whole process group. */
	const stop = () => {
		proc.stdin!.end();
		process.kill(-proc.pid!, "SIGTERM");
	};
	const kill = () => {
		try {
			process.kill(-proc.pid!, "SIGKILL");
		} catch { /* gone */ }
	};
	return { remote, git, proc, lines, exited, stop, kill };
}

test("a group-wide SIGTERM to katy:rpc mid save-state (brij stopping) lets the state push finish, then the rpc exits", { skip: !POSIX }, async () => {
	const rpc = await savingRpc(2);
	try {
		rpc.proc.stdin!.write(`${JSON.stringify({ id: 2, method: "save-state", params: { reason: "stopping" } })}\n`);
		await new Promise((resolve) => setTimeout(resolve, 500));
		rpc.stop();
		const how = await rpc.exited;
		const saved = rpc.lines.find((l) => l.id === 2);
		assert.equal(saved?.ok, true, `the save answered before the rpc exited (${how}): ${JSON.stringify(rpc.lines.filter((l) => !l.event))}`);
		assert.equal(saved.result.pushed, true, JSON.stringify(saved.result));
		assert.match(rpc.git(rpc.remote, "show", `refs/nosedive/pilot/test-pilot/state:${CONVERSATION}`), /kept/, "the state ref on the remote has it");
	} finally {
		rpc.kill();
	}
});

test("a stalled state push never holds a stop past the save's deadline: the rpc exits within it", { skip: !POSIX }, async () => {
	// The push would take 8 s; the save's git deadline (and its shield) is 1.5 s here, 6 s by default.
	const rpc = await savingRpc(8, { KATY_SAVE_GIT_TIMEOUT_MS: "1500" });
	try {
		rpc.proc.stdin!.write(`${JSON.stringify({ id: 2, method: "save-state", params: { reason: "stopping" } })}\n`);
		await new Promise((resolve) => setTimeout(resolve, 300));
		const stopped = Date.now();
		rpc.stop();
		await rpc.exited;
		const took = Date.now() - stopped;
		assert.ok(took < 5000, `the rpc exited ${took} ms after the stop`);
		assert.notEqual(rpc.lines.find((l) => l.id === 2)?.result?.pushed, true, "nothing was pushed");
	} finally {
		rpc.kill();
	}
});

test("saveGitTimeout: 6 s, or KATY_SAVE_GIT_TIMEOUT_MS", () => {
	assert.equal(saveGitTimeout({}), 6000);
	assert.equal(saveGitTimeout({ KATY_SAVE_GIT_TIMEOUT_MS: "1500" }), 1500);
	assert.equal(saveGitTimeout({ KATY_SAVE_GIT_TIMEOUT_MS: "soon" }), 6000);
});

// katy#189: the slot is written whole (a temp file renamed over it), so a reader never sees it empty or half-written.
test("writeSlot retries a rename a Windows antivirus or indexer holds (EPERM, EACCES, EBUSY) through renameBusySync, and leaves no temp file", () => {
	const dir = tempDir("katy-slot-");
	const lock = join(dir, "brij.json");
	writeFileSync(lock, JSON.stringify({ pid: 1 }));
	const busy = (code: string) => Object.assign(new Error(code), { code });
	let clock = 0;
	const waits: number[] = [];
	const time = { now: () => clock, sleep: (ms: number) => { waits.push(ms); clock += ms; }, platform: "win32" as const };
	let tries = 0;
	writeSlot(lock, { pid: 2, approvals: true }, {
		...time,
		rename: (from, to) => {
			tries++;
			if (tries === 1) throw busy("EBUSY");
			if (tries === 2) throw busy("EPERM");
			renameSync(from, to);
		},
	});
	assert.equal(tries, 3, "failed twice, then renamed");
	assert.equal(waits.length, 2);
	assert.deepEqual(JSON.parse(readFileSync(lock, "utf8")), { pid: 2, approvals: true });
	assert.deepEqual(readdirSync(dir), ["brij.json"], "no temp file left");

	// Another error, or one still busy past renameBusySync's window, is thrown, the slot as it was and no temp file left.
	let more = 0;
	assert.throws(() => writeSlot(lock, { pid: 3 }, { ...time, rename: () => { more++; throw busy("ENOSPC"); } }), /ENOSPC/);
	assert.equal(more, 1, "not a busy code: no retry");
	let busyTries = 0;
	assert.throws(() => writeSlot(lock, { pid: 3 }, { ...time, windowMs: 100, rename: () => { busyTries++; throw busy("EACCES"); } }), (e: NodeJS.ErrnoException) => e.code === "EACCES" && /stayed busy/.test(e.message));
	assert.ok(busyTries > 1, "a busy rename was tried again");
	assert.deepEqual(JSON.parse(readFileSync(lock, "utf8")), { pid: 2, approvals: true });
	assert.deepEqual(readdirSync(dir), ["brij.json"]);
});
