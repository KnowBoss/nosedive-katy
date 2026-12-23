import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { runCommand } from "../lib/katy/commands.ts";
import { i513049662605565982dcc7f5c371f636 as tell } from "./i513049662605565982dcc7f5c371f636.ts";
import { ieda3643813c35731bce0b1c8e768aaaf as sendDraft } from "./ieda3643813c35731bce0b1c8e768aaaf.ts";

test("send-draft clears draft, keeps the original time, and delivers once", async () => {
	const setup = await hookedHero();
	const made = await runImpl(tell, setup.hero, { text: "original", pilot: "test-pilot", via: "brij", draft: true });
	const sent = await runImpl(sendDraft, setup.hero, { thread: made.json.thread, pilot: "test-pilot", via: "brij" });
	assert.equal(sent.json.changed, true, sent.json.error);
	const [item] = await setup.wait();
	assert.equal(item?.text, "original");
	assert.equal(item?.at, made.json.at);
	const again = await runImpl(sendDraft, setup.hero, { thread: made.json.thread, pilot: "test-pilot", via: "brij" });
	assert.equal(again.json.changed, false);
	assert.deepEqual(await setup.wait(), []);
	const state = await runCommand("thread", {}, { cwd: setup.hero });
	const thread = (state.threads as any[]).find((one) => one.id === made.json.thread);
	assert.equal(thread.draft, undefined);
	assert.equal(thread.sentAt, sent.json.sentAt);
});

test("inbox never hands over a draft; send-draft does, and refuses a thread that does not exist", async () => {
	const setup = await hookedHero();
	const cwd = { cwd: setup.hero };
	const made = await runImpl(tell, setup.hero, { text: "held back", pilot: "test-pilot", via: "brij", draft: true });
	assert.equal(made.json.draft, true);
	assert.equal(typeof made.json.draftAt, "string");
	const before = await runCommand("inbox", { session: "s1", timeout: 0 }, cwd);
	assert.equal(JSON.stringify(before).includes("held back"), false, "inbox hands over no draft");
	await runImpl(sendDraft, setup.hero, { thread: made.json.thread, pilot: "test-pilot", via: "brij" });
	const after = await runCommand("inbox", { session: "s1", timeout: 0 }, cwd);
	assert.equal(JSON.stringify(after).includes("held back"), true, "inbox hands it over once sent");
	const missing = await runImpl(sendDraft, setup.hero, { thread: "01a2a0aa-0000-7000-8000-000000000000", pilot: "test-pilot" });
	assert.equal(missing.json.code, "missing");
	const continued = await runImpl(tell, setup.hero, { text: "x", pilot: "test-pilot", thread: made.json.thread, draft: true });
	assert.equal(continued.json.code, "invalid", "--draft starts a thread; it never continues one");
});
