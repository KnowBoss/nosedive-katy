import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia5bf6cc46b2853619762a4749b0a3fbd as rotate } from "./ia5bf6cc46b2853619762a4749b0a3fbd.ts";
import { ia8cfc4a00f475c30beead63f35cb1bf4 as impl } from "./ia8cfc4a00f475c30beead63f35cb1bf4.ts";

const old = new Date(Date.now() - 10 * 24 * 3_600_000).toISOString();
const thread = "aaaaaaaa-0000-4000-8000-000000000001";

test("log: the live log's size and events, and the archive's segments, threads and last rotation", async () => {
	const hero = makeHero();
	const none = await runImpl(impl, hero);
	assert.deepEqual([none.failed, none.json.ok, none.json.log, none.json.archive], [false, true, { bytes: 0, events: 0 }, { segments: [], threads: 0, rotatedAt: null }]);

	const katy = join(hero, ".nosedive", "local", "katy");
	mkdirSync(katy, { recursive: true });
	const lines = [
		{ kind: "message", id: thread, at: old, from: "katy", text: "done", session: "s1", title: "done" },
		{ kind: "thread", id: "aaaaaaaa-0000-4000-8000-000000000002", at: old, thread, action: "closed", by: "katy", session: "s1" },
		{ kind: "signal", id: "aaaaaaaa-0000-4000-8000-000000000003", at: old, type: "presence", data: { presence: "here" }, user: "test-pilot" },
	].map((event) => `${JSON.stringify(event)}\n`).join("");
	writeFileSync(join(katy, "log.jsonl"), lines);
	assert.deepEqual((await runImpl(impl, hero)).json.log, { bytes: Buffer.byteLength(lines), events: 3 });
	await runImpl(rotate, hero, { rotate: true });
	const after = await runImpl(impl, hero);
	assert.deepEqual([after.json.log.events, after.json.archive.threads, after.json.archive.segments.length], [1, 1, 1]);
	assert.match(after.json.archive.segments[0].archive, /^\.nosedive\/local\/katy\/archive\/log-\d{4}-\d{2}-\d{2}\.jsonl$/);
	assert.equal(typeof after.json.archive.rotatedAt, "string");
});
