import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia5bf6cc46b2853619762a4749b0a3fbd as impl } from "./ia5bf6cc46b2853619762a4749b0a3fbd.ts";

const DAY = 24 * 3_600_000;
const at = (ago: number) => new Date(Date.now() - ago).toISOString();
const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** A thread katy started and closed `ago` ago. */
const closed = (n: number, ago: number) => [
	{ kind: "message", id: id(n), at: at(ago), from: "katy", text: `thread ${n}`, session: "s1", title: `thread ${n}` },
	{ kind: "thread", id: id(n + 1), at: at(ago - 1_000), thread: id(n), action: "closed", by: "katy", session: "s1" },
];

test("log --rotate [--days <n>]: closed threads quiet for more than the days move to a dated segment; nothing due writes nothing; bad input refused", async () => {
	const hero = makeHero();
	const katy = join(hero, ".nosedive", "local", "katy");
	mkdirSync(katy, { recursive: true });
	const log = join(katy, "log.jsonl");
	writeFileSync(log, [...closed(10, 10 * DAY), ...closed(20, 2 * DAY), { kind: "message", id: id(30), at: at(10 * DAY), from: "katy", text: "open", session: "s1", title: "open" }].map((event) => `${JSON.stringify(event)}\n`).join(""));

	const first = await runImpl(impl, hero, { rotate: true });
	assert.equal(first.failed, false, JSON.stringify(first.json));
	const r = first.json.rotated;
	assert.deepEqual([r.threads, r.events, r.days, r.before.events, r.after.events], [1, 2, 3, 5, 3]);
	assert.match(r.archive, /^\.nosedive\/local\/katy\/archive\/log-\d{4}-\d{2}-\d{2}\.jsonl$/);
	assert.ok(existsSync(join(hero, r.archive)));
	assert.match(readFileSync(join(hero, r.archive), "utf8"), /thread 10/);
	assert.doesNotMatch(readFileSync(log, "utf8"), /thread 10/);

	const none = await runImpl(impl, hero, { rotate: true });
	assert.deepEqual([none.json.rotated.threads, none.json.rotated.archive], [0, null]);

	const sooner = await runImpl(impl, hero, { rotate: true, days: "1" });
	assert.deepEqual([sooner.json.rotated.threads, sooner.json.rotated.days], [1, 1], "--days 1 takes the two-day-old one");
	assert.match(readFileSync(log, "utf8"), /"open"/, "the open thread stays");

	const bad = await runImpl(impl, hero, { rotate: true, days: "soon" });
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
	writeFileSync(log, "{oops\n{\"kind\":\"connect\"}\n");
	const broken = await runImpl(impl, hero, { rotate: true });
	assert.deepEqual([broken.failed, broken.json.code], [true, "broken"]);
});
