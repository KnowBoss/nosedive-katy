import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findHero } from "../lib/katy/hero.ts";
import { rosterView } from "../lib/katy/roster.ts";
import { rosterHero, runImpl } from "../lib/katy/test-hero.ts";
import { if4641c6fc5e3503d8d00b5b5d76a7917 as doneImpl } from "./if4641c6fc5e3503d8d00b5b5d76a7917.ts";
import { i817ab0fd9b5c5f2fb975c565c4967b36 as impl } from "./i817ab0fd9b5c5f2fb975c565c4967b36.ts";
import { i81d21bcc8452521e888ae76f5132e83a as claimImpl } from "./i81d21bcc8452521e888ae76f5132e83a.ts";

test("agent --job <id> --done", async () => {
	const h = rosterHero();
	try {
		writeFileSync(join(h.dir, ".nosedive", "local", "config.yaml"), "katy:\n  subagents: [ada-stone, ben-ash]\n");
		const hero = findHero(h.dir, { ...process.env, NOSEDIVE_HERO: "" });
		const busy = (name: string) => rosterView(hero).roster.find((r) => r.name === name)!.busy;
		assert.deepEqual((await runImpl(impl, h.dir, { job: "none", done: true })).json, { ok: true, job: "none", seat: null }, "a job with no seat frees nothing");
		await runImpl(claimImpl, h.dir, { job: "j1", title: "one", seat: "ada-stone", pid: String(process.pid) });
		await runImpl(claimImpl, h.dir, { job: "j2", title: "two", pid: String(process.pid) });
		assert.deepEqual([busy("ada-stone"), busy("ben-ash")], [true, true]);
		// Only its own job's seat.
		assert.deepEqual((await runImpl(impl, h.dir, { job: "j2", done: true })).json, { ok: true, job: "j2", seat: "ben-ash" });
		assert.deepEqual([busy("ada-stone"), busy("ben-ash")], [true, false]);
		// katy:agent <name> --done frees a job's seat by name too, as it frees any hold.
		assert.equal((await runImpl(doneImpl, h.dir, { name: "ada-stone", done: true })).json.held, true);
		assert.equal(busy("ada-stone"), false);
	} finally {
		h.done();
	}
});
