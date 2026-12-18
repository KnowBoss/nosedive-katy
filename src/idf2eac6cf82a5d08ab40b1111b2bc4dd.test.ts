import assert from "node:assert/strict";
import { readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { findHero } from "../lib/katy/hero.ts";
import { rosterView, startedFile, worktreeAgent } from "../lib/katy/roster.ts";
import { rosterHero, runImpl } from "../lib/katy/test-hero.ts";
import { i43726ee25e35542b973579f2df716ba2 as assignImpl } from "./i43726ee25e35542b973579f2df716ba2.ts";
import { if4641c6fc5e3503d8d00b5b5d76a7917 as doneImpl } from "./if4641c6fc5e3503d8d00b5b5d76a7917.ts";
import { idf2eac6cf82a5d08ab40b1111b2bc4dd as impl } from "./idf2eac6cf82a5d08ab40b1111b2bc4dd.ts";

const later = (ms: number) => new Date(Date.now() + ms);

test("agent <name> --waiting <what>", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-stone, ben-ash]\n");
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		assert.equal((await runImpl(impl, h.dir, { name: "ada-stone", waiting: "CI on 1c4dcf6" })).json.code, "idle", "an idle name has nothing to wait on");
		assert.equal((await runImpl(impl, h.dir, { name: "zed-moss", waiting: "CI" })).json.code, "missing");
		await runImpl(assignImpl, h.dir, { name: "ada-stone", worktree: h.a });
		assert.equal((await runImpl(impl, h.dir, { name: "ada-stone", waiting: true })).json.code, "invalid", "a bare --waiting says nothing");
		assert.equal((await runImpl(impl, h.dir, { name: "ada-stone", waiting: "CI\non two lines" })).json.code, "invalid");
		assert.equal((await runImpl(impl, h.dir, { name: "ada-stone", waiting: "x".repeat(201) })).json.code, "invalid");

		const set = (await runImpl(impl, h.dir, { name: "ada-stone", waiting: ["CI", "on", "1c4dcf6"] })).json;
		assert.equal(set.ok, true);
		assert.deepEqual(set.waiting.what, "CI on 1c4dcf6");
		const entry = () => rosterView(hero).roster.find((r) => r.name === "ada-stone")!;
		assert.deepEqual([entry().busy, entry().waiting], [true, { what: "CI on 1c4dcf6", since: set.waiting.since }], "busy, and waiting on what it said");
		assert.equal(rosterView(hero).roster.find((r) => r.name === "ben-ash")!.waiting, null);
		// find work never offers it.
		await assert.rejects(runCommand("find-work", { agent: "ada-stone", category: "tidy", pilot: "test-pilot" }, { cwd: h.dir }), (error: { code?: string; message?: string }) => error.code === "busy" && /ada-stone is waiting on CI on 1c4dcf6/.test(error.message ?? ""));

		// Its next activity (a file written in its worktree after the grace) ends the wait: busy, not waiting.
		const file = join(h.a, "notes.txt");
		writeFileSync(file, "x\n");
		utimesSync(file, later(60_000), later(60_000));
		assert.deepEqual([entry().busy, entry().waiting], [true, null], "active again: busy");
		// find work judges it as katy:agents does: busy in its worktree, no longer waiting.
		await assert.rejects(runCommand("find-work", { agent: "ada-stone", category: "tidy", pilot: "test-pilot" }, { cwd: h.dir }), (error: { code?: string; message?: string }) => error.code === "busy" && /ada-stone is busy in /.test(error.message ?? ""));

		// --done ends it with the work.
		await runImpl(impl, h.dir, { name: "ada-stone", waiting: "VM booting" });
		assert.equal((await runImpl(doneImpl, h.dir, { name: "ada-stone", done: true })).json.released, h.a);
		assert.deepEqual([entry().busy, entry().waiting], [false, null]);
		assert.ok(!readFileSync(startedFile(hero), "utf8").includes("VM booting"), "the wait is dropped");
	} finally {
		h.done();
	}
});

test("agent <name> --waiting: past the waiting timeout the agent turns idle, with a note that the wait went stale", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-stone]\n");
		writeFileSync(join(h.dir, ".nosedive", "local", "KATY.md"), "# Katy\n\n- **Waiting timeout**: 2m\n");
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		await runImpl(assignImpl, h.dir, { name: "ada-stone", worktree: h.a });
		const since = (await runImpl(impl, h.dir, { name: "ada-stone", waiting: "VM booting" })).json.waiting.since as string;
		const at = Date.parse(since);
		assert.deepEqual(rosterView(hero, at + 60_000).roster[0]!.waiting, { what: "VM booting", since }, "a minute in: waiting");
		// Its worktree stayed quiet: past the 2 minutes, the view itself turns it idle, its worktree released, the note kept.
		const view = rosterView(hero, at + 3 * 60_000).roster[0]!;
		assert.deepEqual([view.busy, view.waiting, view.worktree], [false, null, null]);
		assert.equal(view.staleWait?.what, "VM booting");
		assert.equal(view.staleWait?.since, since);
		assert.equal(worktreeAgent(h.a).agent, null);
	} finally {
		h.done();
	}
});
