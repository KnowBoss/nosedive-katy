import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia5bf6cc46b2853619762a4749b0a3fbd as rotate } from "./ia5bf6cc46b2853619762a4749b0a3fbd.ts";
import { ifc2a361925b25e089e54cf65e4d8b6d4 as impl } from "./ifc2a361925b25e089e54cf65e4d8b6d4.ts";

const old = (ms: number) => new Date(Date.now() - 10 * 24 * 3_600_000 + ms).toISOString();
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("log --thread <thread>: a thread's history by id, live or from the archive, read only; one in neither is missing", async () => {
	const hero = makeHero();
	const katy = join(hero, ".nosedive", "local", "katy");
	mkdirSync(katy, { recursive: true });
	writeFileSync(join(katy, "log.jsonl"), [
		{ kind: "message", id: id(1), at: old(0), from: "katy", text: "shipped it", session: "s1", title: "the release" },
		{ kind: "message", id: id(2), at: old(1_000), from: "pilot", text: "thanks", thread: id(1), user: "test-pilot" },
		{ kind: "ack", at: old(2_000), ids: [id(2)], session: "s1" },
		{ kind: "thread", id: id(3), at: old(3_000), thread: id(1), action: "closed", by: "katy", session: "s1" },
		{ kind: "message", id: id(4), at: old(0), from: "katy", text: "still going", session: "s1", title: "open one" },
	].map((event) => `${JSON.stringify(event)}\n`).join(""));

	const live = await runImpl(impl, hero, { thread: id(1) });
	assert.deepEqual([live.failed, live.json.archived, live.json.thread.title, live.json.items.length], [false, null, "the release", 3]);

	await runImpl(rotate, hero, { rotate: true });
	const archived = await runImpl(impl, hero, { thread: id(1) });
	assert.equal(archived.failed, false, JSON.stringify(archived.json));
	assert.match(archived.json.archived, /^\.nosedive\/local\/katy\/archive\/log-\d{4}-\d{2}-\d{2}\.jsonl$/);
	assert.deepEqual([archived.json.thread.state, archived.json.thread.title], ["resolved", "the release"]);
	assert.deepEqual(archived.json.items.map((item: { id: string }) => item.id), [id(1), id(2), id(3)]);
	assert.equal(archived.json.items[1].status, "heard");
	assert.equal((await runImpl(impl, hero, { thread: id(1) })).json.archived, archived.json.archived, "reading brought nothing back");

	const missing = await runImpl(impl, hero, { thread: id(99) });
	assert.deepEqual([missing.failed, missing.json.code], [true, "missing"]);
});
