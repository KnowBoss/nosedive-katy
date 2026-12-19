import assert from "node:assert/strict";
import { test } from "node:test";
import { createKatyChannel, MAX_FOLLOW_UPS, MAX_TEXT, type KatyChannel, type KatyItem } from "./channel.ts";
import { tempDir } from "./test-hero.ts";

/**
 * Wrap up opens a thread for each outstanding item that needs the pilot (katy#84): the pilot's Wrap up on a thread, katy's
 * close with follow-ups, one Decide for an item with clear choices and one conversation for an item without, nothing
 * opened twice, and the finding naming the new threads.
 */
const PILOT = { user: "test-pilot", via: "test-app" };

async function setup() {
	const local = tempDir("katy-wrapup-");
	const app = { name: "test-app", pid: process.pid, port: 47123, since: null, url: "http://127.0.0.1:47123/" };
	const channel: KatyChannel = createKatyChannel(local, { apps: () => [app] });
	await channel.connect("s1", "claude-code", false, "hook");
	const told = await channel.tell("Get the 0.4 release ready", PILOT);
	await channel.wait("s1", 0);
	const id = told.thread!;
	const thread = async (each: string) => (await channel.threads()).find((one) => one.id === each)!;
	const item = async (each: string) => (await channel.items()).find((one) => "id" in one && one.id === each) as KatyItem & Record<string, any>;
	const firstIn = async (each: string) => (await channel.items()).find((one) => ("thread" in one && one.thread === each) || ("id" in one && one.id === each && !("thread" in one && one.thread))) as KatyItem & Record<string, any>;
	return { channel, id, thread, item, firstIn };
}

/** The synthetic thread: two open questions, one with clear choices (buttons), one without (a Decide in words). */
async function twoOpenQuestions(channel: KatyChannel, id: string) {
	const sized = await channel.ask("s1", "Which cache size should 0.4 ship with?", ["64 MB", "256 MB"], { thread: id, recommended: "256 MB", hints: ["256 MB=fits the largest test fixture"], attention: "decide" });
	const open = await channel.say("s1", "Who should get the 0.4 beta first? The notes don't say, and I can't pick for you.", { thread: id, attention: "decide" });
	return { sized, open };
}

test("Wrap up on a thread with two open questions opens one Decide and one conversation, and the finding names them", async () => {
	const { channel, id, thread, item, firstIn } = await setup();
	const { sized, open } = await twoOpenQuestions(channel, id);
	const request = await channel.closeRequest(id, PILOT);
	const got = await channel.wait("s1", 0);
	const wrap = got.find((each) => each.kind === "request" && (each as { action?: string }).action === "close") as Record<string, any> | undefined;
	assert.ok(wrap, "katy hears the Wrap up");
	assert.deepEqual(wrap.history.map((line: { id: string; open?: true }) => [line.id, line.open ?? false]), [[id, false], [sized.id, true], [open.id, false]], "each line names its item, so katy can give it as from; the unanswered question is open");

	const closed = await channel.closeByKaty("s1", id, {
		finding: "The release notes and the version bump are done.",
		followUps: [
			{ from: sized.id, title: "Pick the 0.4 cache size" },
			{ from: open.id, title: "Who gets the 0.4 beta first", text: "Who should get the 0.4 beta first? The notes don't say." },
		],
	}) as Record<string, any>;

	assert.equal((await thread(id)).state, "resolved", "the thread still closes, as Wrap up always did");
	assert.equal(closed.opened.length, 2, "one thread per item");
	assert.deepEqual(closed.tracked, []);
	const [decide, talk] = closed.opened;
	assert.equal(decide.kind, "decide");
	assert.equal(decide.title, "Pick the 0.4 cache size");
	assert.equal(decide.from, sized.id);
	assert.equal(talk.kind, "conversation");
	assert.equal(talk.title, "Who gets the 0.4 beta first");

	// The Decide: a question of its own, the open question's buttons, hint and recommendation carried over.
	const question = await firstIn(decide.thread);
	assert.equal(question.kind, "question");
	assert.equal(question.attention, "decide");
	assert.deepEqual(question.options.map((option: { label: string }) => option.label), ["64 MB", "256 MB"]);
	assert.equal(question.options.find((option: { id: string }) => option.id === question.recommended)!.label, "256 MB");
	assert.equal(question.options[1].hint, "fits the largest test fixture");
	assert.deepEqual(question.followUp, { thread: id, from: sized.id });
	assert.equal((await item(sized.id)).expired, true, "the old buttons are spent: the pilot answers it once, in the new thread");

	// The conversation: a titled katy message, no buttons.
	const message = await firstIn(talk.thread);
	assert.equal(message.kind, "message");
	assert.equal(message.from, "katy");
	assert.equal(message.text, "Who should get the 0.4 beta first? The notes don't say.");
	assert.deepEqual(message.followUp, { thread: id, from: open.id });

	for (const each of [decide.thread, talk.thread]) {
		const t = await thread(each);
		assert.equal(t.state, "open");
		assert.ok(t.title, "titled for the item");
	}
	assert.equal((await thread(decide.thread)).new, true, "the Decide is New");

	// The finding: katy's words, then the threads it opened, each a link brij opens, as the reply to the Wrap up.
	const finding = await item(closed.finding);
	assert.equal(finding.thread, id);
	assert.equal(finding.replyTo, request.id);
	assert.equal(finding.text, `The release notes and the version bump are done.\n\nOpened for your input:\n- Decide: [Pick the 0.4 cache size](brij:thread/${decide.thread})\n- [Who gets the 0.4 beta first](brij:thread/${talk.thread})`);
});

test("an item an open thread a close opened already tracks is not opened again: by its item, by its title, or twice in one close", async () => {
	const { channel, id, thread, item } = await setup();
	const { sized, open } = await twoOpenQuestions(channel, id);
	await channel.closeRequest(id, PILOT);

	const first = await channel.closeByKaty("s1", id, {
		finding: "Done.",
		followUps: [
			{ from: sized.id, title: "Pick the 0.4 cache size" },
			{ from: sized.id, title: "Cache size, again" },
			{ from: open.id, title: "Who gets the 0.4 beta first" },
		],
	}) as Record<string, any>;
	assert.deepEqual(first.opened.map((each: { title: string }) => each.title), ["Pick the 0.4 cache size", "Who gets the 0.4 beta first"]);
	assert.deepEqual(first.tracked.map((each: { thread: string; title: string }) => [each.thread, each.title]), [[first.opened[0].thread, "Pick the 0.4 cache size"]], "the same item twice in one close opens once");
	assert.ok((await item(first.finding)).text.endsWith(`Opened for your input:\n- Decide: [Pick the 0.4 cache size](brij:thread/${first.opened[0].thread})\n- [Who gets the 0.4 beta first](brij:thread/${first.opened[1].thread})\n\nAlready open:\n- [Pick the 0.4 cache size](brij:thread/${first.opened[0].thread})`));

	// The pilot reopens it and wraps it up again: the cache size by its item, the beta by its title (case and spaces aside).
	await channel.reopen(id, PILOT);
	await channel.closeRequest(id, PILOT);
	const again = await channel.closeByKaty("s1", id, { finding: "Still done.", followUps: [{ from: sized.id, title: "A new title for the cache size" }, { text: "Same item, new words", title: "who gets the  0.4 BETA first" }] }) as Record<string, any>;
	assert.deepEqual(again.opened, []);
	assert.deepEqual(again.tracked.map((each: { thread: string }) => each.thread), [first.opened[0].thread, first.opened[1].thread]);
	const threads = (await channel.threads()).filter((each) => each.state === "open");
	assert.equal(threads.filter((each) => /cache size/i.test(each.title ?? "")).length, 1, "one open thread for the cache size");

	// Once that thread closes, the item is no longer tracked: a later close may open it again.
	await channel.closeByKaty("s1", first.opened[0].thread, { finding: "Answered." });
	assert.equal((await thread(first.opened[0].thread)).state, "resolved");
	await channel.reopen(id, PILOT);
	await channel.closeRequest(id, PILOT);
	const later = await channel.closeByKaty("s1", id, { finding: "Done at last.", followUps: [{ from: sized.id, title: "Pick the 0.4 cache size" }] }) as Record<string, any>;
	assert.equal(later.opened.length, 1, "the closed tracking thread no longer tracks the item");
	assert.notEqual(later.opened[0].thread, first.opened[0].thread);
	assert.deepEqual(later.tracked, []);
});

test("a thread the pilot or katy started on its own, or one in another effort, never swallows a follow-up with the same title", async () => {
	const { channel, id, thread } = await setup();
	// An unrelated open thread with the very title katy gives the item.
	const unrelated = await channel.say("s1", "Notes on the beta rollout so far.", { title: "Who gets the beta first" });
	// A follow-up thread with that title too, but in another effort.
	const other = await channel.tell("Plan the docs site", PILOT);
	await channel.tag(other.thread!, "docs", { by: "pilot" });
	await channel.closeRequest(other.thread!, PILOT);
	const elsewhere = await channel.closeByKaty("s1", other.thread!, { finding: "Planned.", followUps: [{ text: "Who should get the docs beta first?", title: "Who gets the beta first" }] }) as Record<string, any>;
	assert.equal(elsewhere.opened.length, 1, "the unrelated thread doesn't count");
	assert.equal((await thread(elsewhere.opened[0].thread)).effort, "docs", "the follow-up keeps the closed thread's effort");

	await channel.closeRequest(id, PILOT);
	const closed = await channel.closeByKaty("s1", id, { finding: "Done.", followUps: [{ text: "Who should get the 0.4 beta first?", title: "Who gets the beta first", options: ["Staff", "Everyone"] }] }) as Record<string, any>;
	assert.deepEqual(closed.tracked, [], "neither the unrelated thread nor another effort's follow-up tracks it");
	assert.equal(closed.opened.length, 1);
	assert.equal(closed.opened[0].kind, "decide", "the Decide is opened, not silently dropped");
	assert.notEqual(closed.opened[0].thread, unrelated.thread);
});

test("derived titles that clip the same are told apart by their full text", async () => {
	const { channel, id } = await setup();
	const stem = "Should the 0.4 release ship the new cache layer together with the";
	await channel.closeRequest(id, PILOT);
	const closed = await channel.closeByKaty("s1", id, { finding: "Done.", followUps: [{ text: `${stem} migration script?` }, { text: `${stem} rollback plan?` }] }) as Record<string, any>;
	assert.equal(closed.opened.length, 2, "two items, two threads");
	assert.equal(closed.opened[0].title, closed.opened[1].title, "their derived titles clip the same");
	assert.deepEqual(closed.tracked, []);
});

test("a follow-up from an open question is always a Decide, its buttons spent in the closed thread, even with one option", async () => {
	const { channel, id, item, firstIn } = await setup();
	const only = await channel.ask("s1", "Ready to tag 0.4?", ["Tag it"], { thread: id });
	await channel.closeRequest(id, PILOT);
	const closed = await channel.closeByKaty("s1", id, { finding: "Done.", followUps: [{ from: only.id, title: "Tag 0.4" }] }) as Record<string, any>;
	assert.equal(closed.opened[0].kind, "decide");
	const question = await firstIn(closed.opened[0].thread);
	assert.equal(question.kind, "question");
	assert.deepEqual(question.options.map((option: { label: string }) => option.label), ["Tag it"]);
	assert.equal((await item(only.id)).expired, true, "its button in the closed thread is spent");
});

test("a long finding gives way to the list: the finding stays within MAX_TEXT and still names the new threads", async () => {
	const { channel, id, item } = await setup();
	await channel.closeRequest(id, PILOT);
	const closed = await channel.closeByKaty("s1", id, { finding: "x".repeat(MAX_TEXT), followUps: [{ text: "Who gets the beta?", title: "Who gets the beta" }] }) as Record<string, any>;
	const text = (await item(closed.finding)).text as string;
	assert.ok(text.length <= MAX_TEXT);
	assert.ok(text.endsWith(`Opened for your input:\n- [Who gets the beta](brij:thread/${closed.opened[0].thread})`));
});

test("the finding links each thread it opened, its title escaped and kept on one line, so no title breaks, redirects or nests a link", async () => {
	const { channel, id, item } = await setup();
	await channel.closeRequest(id, PILOT);
	const forged = "Pick [a] cache\\size](brij:thread/x)\nfor 0.4";
	// An autolink or an HTML tag in a link's label renders as a link of its own (marked nests it), unless its `<` is escaped.
	const nested = "See <https://example.org> or <a href=\"https://example.org\">this</a>\r\n\nnow";
	const closed = await channel.closeByKaty("s1", id, { finding: "Done.", followUps: [{ text: "Which cache size?", title: forged }, { text: "Which site?", title: nested }] }) as Record<string, any>;
	assert.deepEqual(closed.opened.map((each: { title: string }) => each.title), [forged, nested], "each thread keeps its title as given");
	assert.equal((await item(closed.finding)).text, [
		"Done.\n\nOpened for your input:",
		`- [Pick \\[a\\] cache\\\\size\\](brij:thread/x) for 0.4](brij:thread/${closed.opened[0].thread})`,
		`- [See \\<https://example.org> or \\<a href="https://example.org">this\\</a> now](brij:thread/${closed.opened[1].thread})`,
	].join("\n"), "brackets, backslashes and every < escaped; a run of line breaks is one space");
});

test("the finding links each thread already open the same way, its title escaped and kept on one line", async () => {
	const { channel, id, item } = await setup();
	const sized = await channel.ask("s1", "Which cache size for 0.4?", ["64 MB", "128 MB"], { thread: id });
	await channel.closeRequest(id, PILOT);
	const forged = "Pick [a] <https://example.org> cache\\size](brij:thread/x)\nfor 0.4";
	const first = await channel.closeByKaty("s1", id, { finding: "Done.", followUps: [{ from: sized.id, title: forged }] }) as Record<string, any>;
	await channel.reopen(id, PILOT);
	await channel.closeRequest(id, PILOT);
	const again = await channel.closeByKaty("s1", id, { finding: "Still done.", followUps: [{ from: sized.id, title: "A new title" }] }) as Record<string, any>;
	assert.deepEqual(again.tracked.map((each: { thread: string; title: string }) => [each.thread, each.title]), [[first.opened[0].thread, forged]], "the answer keeps the title as given");
	assert.equal((await item(again.finding)).text, `Still done.\n\nAlready open:\n- [Pick \\[a\\] \\<https://example.org> cache\\\\size\\](brij:thread/x) for 0.4](brij:thread/${first.opened[0].thread})`);
});

test("more follow-ups than a close opens are refused before any is read", async () => {
	const { channel, id } = await setup();
	await channel.closeRequest(id, PILOT);
	await assert.rejects(channel.closeByKaty("s1", id, { finding: "Done.", followUps: Array.from({ length: MAX_FOLLOW_UPS + 1 }, () => "{not json") }), (error: { code: string; message: string }) => error.code === "invalid" && /at most/.test(error.message));
});

test("follow-ups are checked before anything is written", async () => {
	const { channel, id, thread } = await setup();
	const other = await channel.say("s1", "Elsewhere", { title: "Another thread" });
	await channel.closeRequest(id, PILOT);
	const before = (await channel.items()).length;
	await assert.rejects(channel.closeByKaty("s1", id, { finding: "Done.", followUps: [{ text: "Fine", title: "A" }, { from: other.id }] }), (error: { code: string }) => error.code === "missing");
	await assert.rejects(channel.closeByKaty("s1", id, { finding: "Done.", followUps: [{ text: "One option is no choice", options: ["Only"] }] }), (error: { code: string }) => error.code === "invalid");
	await assert.rejects(channel.closeByKaty("s1", id, { finding: "Done.", followUps: [{ title: "No text, no item" }] }), (error: { code: string }) => error.code === "invalid");
	await assert.rejects(channel.closeByKaty("s1", id, { finding: "Done.", followUps: ["{not json"] }), (error: { code: string }) => error.code === "invalid");
	await assert.rejects(channel.closeByKaty("s1", id, { followUps: [{ text: "Needs the pilot", title: "B" }] }), (error: { code: string }) => error.code === "no-finding", "a Wrap up still needs katy's finding");
	assert.equal((await channel.items()).length, before, "nothing written");
	assert.equal((await thread(id)).state, "open");
});
