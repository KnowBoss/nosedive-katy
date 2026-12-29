import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findHero } from "../lib/katy/hero.ts";
import { configFile, JOB_HOLD, rosterView, startedFile, unplaced } from "../lib/katy/roster.ts";
import { rosterHero, runImpl } from "../lib/katy/test-hero.ts";
import { i43726ee25e35542b973579f2df716ba2 as assignImpl } from "./i43726ee25e35542b973579f2df716ba2.ts";
import { i817ab0fd9b5c5f2fb975c565c4967b36 as freeImpl } from "./i817ab0fd9b5c5f2fb975c565c4967b36.ts";
import { i81d21bcc8452521e888ae76f5132e83a as impl } from "./i81d21bcc8452521e888ae76f5132e83a.ts";

test("agent --job <id> --title <title> [--seat <name>] [--thread <id>] [--harness <name>] [--pid <pid>]", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-stone, ben-ash, cy-dale]\n");
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		assert.equal((await runImpl(impl, h.dir, { job: "j1", title: " " })).json.code, "invalid", "a job has a title");
		assert.equal((await runImpl(impl, h.dir, { job: "j1", title: "x", pid: "nope" })).json.code, "invalid");

		// Its named seat when idle.
		const one = (await runImpl(impl, h.dir, { job: "j1", title: "build: seats", seat: "ben-ash", thread: "t-1", harness: "codex", pid: String(process.pid) })).json;
		assert.deepEqual([one.ok, one.job, one.seat, one.held], [true, "j1", "ben-ash", false]);
		const ben = rosterView(hero).roster.find((r) => r.name === "ben-ash")!;
		assert.equal(ben.busy, true);
		assert.equal(ben.started?.type, JOB_HOLD);
		assert.equal(ben.started?.description, "build: seats");
		assert.deepEqual(ben.started?.job, { id: "j1", title: "build: seats", thread: "t-1", harness: "codex", pid: process.pid });
		assert.equal(ben.unplaced, false);
		assert.equal(ben.worktree, null);

		// A repeat claim answers the seat it holds.
		assert.deepEqual((await runImpl(impl, h.dir, { job: "j1", title: "build: seats", seat: "cy-dale" })).json, { ok: true, job: "j1", seat: "ben-ash", since: one.since, held: true });

		// Its named seat busy (held, or placed in a worktree): any idle seat instead.
		await runImpl(assignImpl, h.dir, { name: "ada-stone", worktree: h.a });
		const two = (await runImpl(impl, h.dir, { job: "j2", title: "audit", seat: "ben-ash", pid: String(process.pid) })).json;
		assert.equal(two.seat, "cy-dale", "ben-ash is held and ada-stone placed: the one idle name");
		// None idle: it holds nothing and the job runs unseated.
		assert.deepEqual((await runImpl(impl, h.dir, { job: "j3", title: "third", pid: String(process.pid) })).json, { ok: true, job: "j3", seat: null, since: null, held: false });
		assert.equal(rosterView(hero).full, true);

		// Never flagged unplaced, however long it runs.
		const file = startedFile(hero);
		const aged = JSON.parse(readFileSync(file, "utf8"));
		for (const r of aged.started) r.since = new Date(Date.now() - 50 * 60_000).toISOString();
		writeFileSync(file, JSON.stringify(aged));
		assert.deepEqual(unplaced(hero), []);
		assert.equal(rosterView(hero).roster.find((r) => r.name === "ben-ash")!.busy, true, "its katydid still runs: kept past the idle TTL of a subagent's hold");

		// Freed at its end, by the job's id.
		assert.deepEqual((await runImpl(freeImpl, h.dir, { job: "j1", done: true })).json, { ok: true, job: "j1", seat: "ben-ash" });
		assert.equal(rosterView(hero).roster.find((r) => r.name === "ben-ash")!.busy, false);
		assert.deepEqual((await runImpl(freeImpl, h.dir, { job: "j1", done: true })).json, { ok: true, job: "j1", seat: null }, "freed twice: nothing to free");
	} finally {
		h.done();
	}
});

test("a job seat whose katydid process is gone is reaped; one with no pid lasts an hour", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-stone, ben-ash]\n");
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		// A process that has exited: its pid is free.
		const gone = await new Promise<number>((done) => {
			const p = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
			p.on("exit", () => done(p.pid!));
		});
		assert.equal((await runImpl(impl, h.dir, { job: "dead", title: "killed", seat: "ada-stone", pid: String(gone) })).json.seat, "ada-stone");
		assert.equal(rosterView(hero).roster.find((r) => r.name === "ada-stone")!.busy, false, "its katydid is gone: reaped");
		assert.equal((await runImpl(impl, h.dir, { job: "next", title: "next", seat: "ada-stone", pid: String(process.pid) })).json.seat, "ada-stone", "and the seat is free again");

		assert.equal((await runImpl(impl, h.dir, { job: "nopid", title: "no pid" })).json.seat, "ben-ash");
		const file = startedFile(hero);
		const aged = JSON.parse(readFileSync(file, "utf8"));
		for (const r of aged.started) if (r.agentId === "nopid") r.since = new Date(Date.now() - 61 * 60_000).toISOString();
		writeFileSync(file, JSON.stringify(aged));
		assert.equal(rosterView(hero).roster.find((r) => r.name === "ben-ash")!.busy, false);
	} finally {
		h.done();
	}
});

test("job seats claimed by 4 processes at once never share a name (started.json's lock)", async () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-stone, ben-ash, cy-dale]\n");
		const roster = new URL("../lib/katy/roster.ts", import.meta.url).href;
		const heroUrl = new URL("../lib/katy/hero.ts", import.meta.url).href;
		// Each waits for the same moment, then claims; all four ask for the same seat, and only three names exist.
		const at = Date.now() + 1_500;
		const script = (id: string) => `const { claimSeat } = await import(${JSON.stringify(roster)}); const { findHero } = await import(${JSON.stringify(heroUrl)}); const hero = findHero(${JSON.stringify(h.dir)}, { ...process.env, NOSEDIVE_HERO: "" }); const wait = ${at} - Date.now(); if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait); process.stdout.write(JSON.stringify(claimSeat(hero, { id: ${JSON.stringify(id)}, title: ${JSON.stringify(id)}, thread: null, harness: null, pid: ${process.pid} }, "ada-stone")));`;
		const run = (id: string) => new Promise<{ seat: string | null }>((done, fail) => {
			const p = spawn(process.execPath, ["--input-type=module", "-e", script(id)], { stdio: ["ignore", "pipe", "inherit"] });
			let out = "";
			p.stdout.on("data", (d) => (out += d));
			p.on("exit", (code) => (code === 0 ? done(JSON.parse(out)) : fail(new Error(`a claim exited ${code}`))));
		});
		const seats = (await Promise.all(["j1", "j2", "j3", "j4"].map(run))).map((r) => r.seat);
		const named = seats.filter((s): s is string => s !== null);
		assert.equal(named.length, 3, `three seats, one job unseated: ${JSON.stringify(seats)}`);
		assert.equal(new Set(named).size, 3, "no name taken twice");
		const holds = JSON.parse(readFileSync(startedFile(hero), "utf8")).started as { agent: string }[];
		assert.deepEqual(holds.map((r) => r.agent).toSorted(), ["ada-stone", "ben-ash", "cy-dale"]);
	} finally {
		h.done();
	}
});
