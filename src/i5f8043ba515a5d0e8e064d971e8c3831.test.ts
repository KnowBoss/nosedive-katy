import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i5f8043ba515a5d0e8e064d971e8c3831 as impl } from "./i5f8043ba515a5d0e8e064d971e8c3831.ts";
import { if0848aecb3b359cfa4a3940d4682a273 as say } from "./if0848aecb3b359cfa4a3940d4682a273.ts";
import { id6625cbaafb3517d9dc616ba01ef9a25 as ask } from "./id6625cbaafb3517d9dc616ba01ef9a25.ts";

const FEAT = "01a25000-0000-7000-8000-0000000f0001";
const OTHER = "01a25000-0000-7000-8000-0000000f0002";
const KIND = "01a25000-0000-7000-8000-0000000f0003";
const UNKNOWN = "01a25000-0000-7000-8000-00000000dead";

/** A doc in the hero, as crud writes one: front matter with its id and name. */
const doc = (hero: string, dir: string, id: string, name: string) => {
	mkdirSync(join(hero, dir), { recursive: true });
	writeFileSync(join(hero, dir, `${id}.md`), `---\nkind: feat\nid: ${id}\nname: ${name}\ngist: "a feat"\n---\n\n# ${name}\n`);
};

type Listed = { id: string; feat: { id: string; name: string | null } | null };

test("thread-feat <session> <thread> <feat>", async () => {
	const { hero, tell } = await hookedHero();
	doc(hero, "kb", FEAT, "threads-carry-a-feat");
	doc(hero, "kb", OTHER, "an-expanded-thread-shows-its-feat");
	doc(hero, ".nosedive/kinds", KIND, "a-kind");
	const featOf = async (id: string) => ((await runCommand("thread", {}, { cwd: hero })).threads as Listed[]).find((one) => one.id === id)!.feat;
	const thread = await tell("tidy the kb");
	assert.equal(await featOf(thread), null, "no feat: null");

	const set = await runImpl(impl, hero, { session: "s1", thread, feat: FEAT });
	assert.deepEqual([set.json.ok, set.json.thread, set.json.feat, set.json.changed], [true, thread, { id: FEAT, name: "threads-carry-a-feat" }, true]);
	assert.deepEqual(await featOf(thread), { id: FEAT, name: "threads-carry-a-feat" });
	assert.equal((await runImpl(impl, hero, { session: "s1", thread, feat: FEAT })).json.changed, false, "idempotent");

	// Changed, then cleared. A doc outside kb/ (a kind's) isn't a feat.
	assert.equal((await runImpl(impl, hero, { session: "s1", thread, feat: OTHER })).json.changed, true);
	assert.deepEqual(await featOf(thread), { id: OTHER, name: "an-expanded-thread-shows-its-feat" });
	assert.equal((await runImpl(impl, hero, { session: "s1", thread, feat: KIND })).json.code, "no-feat");
	assert.deepEqual(await featOf(thread), { id: OTHER, name: "an-expanded-thread-shows-its-feat" });
	const cleared = await runImpl(impl, hero, { session: "s1", thread, feat: "none" });
	assert.deepEqual([cleared.json.feat, cleared.json.changed], [null, true]);
	assert.equal(await featOf(thread), null);

	// Refused: an id the hero holds no doc by, a thread that isn't one, and a caller that isn't katy.
	const unknown = await runImpl(impl, hero, { session: "s1", thread, feat: UNKNOWN });
	assert.deepEqual([unknown.failed, unknown.json.code], [true, "no-feat"]);
	assert.deepEqual([(await runImpl(impl, hero, { session: "s1", thread, feat: "not-an-id" })).json.code], ["no-feat"]);
	assert.equal((await runImpl(impl, hero, { session: "s1", thread: "01a25000-0000-7000-8000-00000000beef", feat: FEAT })).json.code, "missing");
	const other = await runImpl(impl, hero, { session: "s2", thread, feat: FEAT }, { KATY_SESSION: "s2", KATY_TOKEN: undefined });
	assert.deepEqual([other.failed, other.json.code], [true, "taken-over"]);
	assert.equal(await featOf(thread), null, "nothing a refusal wrote");

	// A closed thread may still be re-tagged; a deleted one is refused.
	await runCommand("close", { session: "s1", thread }, { cwd: hero });
	assert.equal((await runImpl(impl, hero, { session: "s1", thread, feat: FEAT })).json.changed, true);
	await runCommand("delete", { thread, pilot: "test-pilot", via: "brij" }, { cwd: hero });
	const deleted = await runImpl(impl, hero, { session: "s1", thread, feat: OTHER });
	assert.deepEqual([deleted.failed, deleted.json.code], [true, "invalid"]);
	assert.equal((await runImpl(impl, hero, { session: "s1", thread, feat: "none" })).json.code, "invalid");
});

test("say and ask set a thread's feat with --feat; an unknown id is refused and nothing is said; katy:thread reads the name now, so a rename shows", async () => {
	const { hero, tell } = await hookedHero();
	doc(hero, "kb", FEAT, "threads-carry-a-feat");
	doc(hero, "kb", OTHER, "an-expanded-thread-shows-its-feat");
	const listed = async () => (await runCommand("thread", {}, { cwd: hero })) as { threads: Listed[]; items: { text?: string }[] };
	const featOf = async (id: string) => (await listed()).threads.find((one) => one.id === id)!.feat;

	// say starts a thread with its feat, and answers in another, setting its feat.
	const said = await runImpl(say, hero, { session: "s1", text: "Starting the thread feat work.", title: "Thread feats", feat: FEAT });
	assert.deepEqual([said.json.ok, said.json.feat], [true, { id: FEAT, name: "threads-carry-a-feat" }], said.json.error);
	assert.deepEqual(await featOf(said.json.thread), { id: FEAT, name: "threads-carry-a-feat" });
	const told = await tell("and the brij side?");
	await runImpl(say, hero, { session: "s1", text: "On it.", thread: told, feat: OTHER });
	assert.deepEqual(await featOf(told), { id: OTHER, name: "an-expanded-thread-shows-its-feat" });

	// ask sets it too, and changes it in a thread that has one.
	const asked = await runImpl(ask, hero, { session: "s1", question: "Which first?", options: ["katy", "brij"], thread: said.json.thread, feat: OTHER });
	assert.equal(asked.json.ok, true, asked.json.error);
	assert.deepEqual(await featOf(said.json.thread), { id: OTHER, name: "an-expanded-thread-shows-its-feat" });
	const fresh = await runImpl(ask, hero, { session: "s1", question: "Ready?", options: ["yes"], title: "Ready", feat: FEAT });
	assert.deepEqual(await featOf(fresh.json.thread), { id: FEAT, name: "threads-carry-a-feat" });

	// An unknown id: refused before anything is written.
	const before = (await listed()).items.length;
	const refusedSay = await runImpl(say, hero, { session: "s1", text: "never said", thread: told, feat: UNKNOWN });
	const refusedAsk = await runImpl(ask, hero, { session: "s1", question: "never asked", options: ["a"], thread: told, feat: UNKNOWN });
	assert.deepEqual([refusedSay.json.code, refusedAsk.json.code], ["no-feat", "no-feat"]);
	assert.equal((await listed()).items.length, before, "nothing said or asked");
	assert.deepEqual(await featOf(told), { id: OTHER, name: "an-expanded-thread-shows-its-feat" }, "the feat stays");
	// A caller that isn't katy: refused as any say is.
	assert.equal((await runImpl(say, hero, { session: "s2", text: "x", thread: told, feat: FEAT }, { KATY_SESSION: "s2", KATY_TOKEN: undefined })).json.code, "taken-over");
	assert.deepEqual(await featOf(told), { id: OTHER, name: "an-expanded-thread-shows-its-feat" });

	// The doc renamed: katy:thread shows its new name. Gone from the checkout: the name it had when set.
	doc(hero, "kb", FEAT, "threads-carry-one-feat");
	assert.deepEqual(await featOf(fresh.json.thread), { id: FEAT, name: "threads-carry-one-feat" });
	rmSync(join(hero, "kb", `${FEAT}.md`));
	assert.deepEqual(await featOf(fresh.json.thread), { id: FEAT, name: "threads-carry-a-feat" });
});
