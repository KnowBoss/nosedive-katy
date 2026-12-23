import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { ia32854a7c418509497aaf742a2e945d9 as impl } from "./ia32854a7c418509497aaf742a2e945d9.ts";

test("close <session> <thread> [--since <id>] [--finding <text>] [--follow-up:<n> <json>]...", async () => {
	const { hero, ...setup } = await hookedHero();
	const told = await setup.tell("done?");
	const { json } = await runImpl(impl, hero, { session: "s1", thread: told });
	assert.deepEqual([json.ok, json.action], [true, "closed"]);
	assert.equal(await setup.state(told), "resolved");
});

test("close --since --finding: a thread unchanged since the proposal closes with its finding; a changed one is skipped", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await hookedHero();
	const cwd = { cwd: hero };
	const quiet = await setup.tell("old idea");
	const busy = await setup.tell("half-done fix");
	const seenOnly = await setup.tell("an FYI");
	await setup.wait();
	const sweep = await setup.tell("Sweep: review these 3 threads");
	const proposal = (await runCommand("say", { session: "s1", text: "✅ 1. old idea: superseded", thread: sweep }, cwd)).id as string;
	// After the proposal: the pilot speaks in one thread, and only looks at another.
	await runCommand("tell", { text: "wait, I still want this", pilot: "pilot", via: "brij", thread: busy }, cwd);
	await runCommand("seen", { thread: seenOnly, pilot: "pilot", via: "brij" }, cwd);

	const closed = (await runImpl(impl, hero, { session: "s1", thread: quiet, since: proposal, finding: "Superseded by the newer plan." })).json;
	assert.deepEqual([closed.ok, closed.action, closed.since], [true, "closed", proposal]);
	assert.equal(await setup.state(quiet), "resolved");
	const { items } = await runCommand("thread", { thread: quiet }, cwd) as { items: Record<string, any>[] };
	const said = items.find((item) => item.id === closed.finding)!;
	assert.deepEqual([said.from, said.text, said.thread], ["katy", "Superseded by the newer plan.", quiet], "the finding is said in the thread, then it closes");

	const skipped = (await runImpl(impl, hero, { session: "s1", thread: busy, since: proposal, finding: "Done." })).json;
	assert.equal(skipped.code, "changed");
	assert.match(skipped.error, /^Skipped: changed since the proposal \(a message from the pilot/);
	assert.equal(await setup.state(busy), "open", "nothing written");
	assert.equal(((await runCommand("thread", { thread: busy }, cwd)) as { items: Record<string, any>[] }).items.filter((item) => item.from === "katy" && item.thread === busy).length, 0, "no finding said either");

	assert.equal((await runImpl(impl, hero, { session: "s1", thread: seenOnly, since: proposal })).json.action, "closed", "the pilot's Seen is no change");
	assert.equal((await runImpl(impl, hero, { session: "s1", thread: sweep, since: "01ffffff-0000-7000-8000-000000000000" })).json.code, "missing");
});

test("close --since: a close, reopen, answer or request after the proposal is a change too", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await hookedHero();
	const cwd = { cwd: hero };
	const reopened = await setup.tell("reopened one");
	const asked = await setup.tell("one with a question");
	const requested = await setup.tell("one the pilot asked about");
	const question = (await runCommand("ask", { session: "s1", question: "Which?", options: ["A", "B"], thread: asked }, cwd)) as { id: string; options: { id: string }[] };
	await setup.wait();
	const sweep = await setup.tell("Sweep");
	const proposal = (await runCommand("say", { session: "s1", text: "the list", thread: sweep }, cwd)).id as string;
	await runCommand("close", { thread: reopened, pilot: "pilot", via: "brij" }, cwd);
	await runCommand("reopen", { thread: reopened, pilot: "pilot", via: "brij" }, cwd);
	await runCommand("answer", { question: question.id, option: question.options[0]!.id, pilot: "pilot", via: "brij" }, cwd);
	await runCommand("thread-request", { thread: requested, kind: "status", pilot: "pilot", via: "brij" }, cwd);
	for (const [thread, what] of [[reopened, /a close/], [asked, /an answer/], [requested, /a request \(status\)/]] as const) {
		const refused = (await runImpl(impl, hero, { session: "s1", thread, since: proposal })).json;
		assert.equal(refused.code, "changed", String(what));
		assert.match(refused.error, what);
	}
});

test("close --finding answers the pilot's close request in one step", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await hookedHero();
	const cwd = { cwd: hero };
	const told = await setup.tell("is it done?");
	await setup.wait();
	await runCommand("close-request", { thread: told, pilot: "pilot", via: "brij" }, cwd);
	const [request] = await setup.wait();
	assert.equal((await runImpl(impl, hero, { session: "s1", thread: told })).json.code, "no-finding");
	const closed = (await runImpl(impl, hero, { session: "s1", thread: told, finding: "Done: CI green." })).json;
	assert.equal(closed.action, "closed");
	const { items } = await runCommand("thread", { thread: told }, cwd) as { items: Record<string, any>[] };
	assert.equal(items.find((item) => item.id === closed.finding)!.replyTo, request!.id);
	assert.equal(items.find((item) => item.id === request!.id)!.status, "heard");
});

test("the playbook's Sweep: rows grouped by action under headers that explain their icons, one thread per line, imperative buttons, close --since, skipped rows, the Sweep thread closed on Apply", async () => {
	const { PLAYBOOK } = await import("../lib/katy/playbook.ts");
	const sweep = PLAYBOOK.slice(PLAYBOOK.indexOf("`command: sweep`"), PLAYBOOK.indexOf("- The pilot's ✓"));
	const flat = sweep.replace(/\s+/g, " ");
	assert.ok(flat.includes("every sweep, from an app's button or asked for in chat"), "the layout applies to chat sweeps too");
	assert.ok(flat.includes("`✅ Close (n)`, `🔁 Keep: work running (n)`, `⏳ Keep: waiting on you (n)`, `💡 Keep: parked idea or spec (n)`"), "the groups, in order, each header saying what its icon means");
	assert.ok(flat.includes("no separate legend"));
	assert.ok(flat.includes("One thread per line, in every group"));
	assert.ok(flat.includes("`N. [<title>](brij:thread/<thread id>): <one-line reason>`, the title a link to its thread, N its number in the list you were given, and the reason, for a close, the finding you'd close it with"));
	assert.ok(flat.includes("End with the line `Close N, keep M.`"));
	assert.ok(sweep.includes("  ✅ Close (1)\n  1. [Retry the flaky upload test](brij:thread/01a28000-0000-7000-8000-000000000001): "), "the example: a header, then its rows, numbers kept, each title linked to its thread");
	assert.ok(sweep.includes("  ⏳ Keep: waiting on you (1)\n  2. [Pick the cache size](brij:thread/01a28000-0000-7000-8000-000000000002): "));
	assert.ok(flat.includes("closed, kept and skipped, each by its title, linked as in the rows"), "the summary links its titles too");
	assert.ok(sweep.includes("  Close 1, keep 1.\n"));
	assert.ok(sweep.includes('"Apply as proposed" (recommended) and "Hold off"'));
	assert.ok(sweep.includes("katy:close <session> <thread> --since <proposal id> --finding <its finding>"));
	assert.ok(sweep.includes('"skipped: changed since the proposal"'));
	assert.ok(sweep.includes("`katy:close` the Sweep thread itself"));
	assert.ok(sweep.includes("leave the Sweep thread open"));
	// Parked threads (katy-rpc 1.26.74): no rows, one line above the last, reviewed only in a sweep of parked threads.
	assert.ok(flat.includes("Parked threads (`parked: true` in `katy:thread`: ideas and specs kept for later) are no rows"));
	assert.ok(flat.includes("`Parked (N): <title>, <title>, …`; write that line just above the last line, its titles in the same order, each linked to its thread as in the rows, and review none of them"));
	assert.ok(!flat.includes("copy it as it is"), "the parked line is linked, never copied plain");
	assert.ok(flat.includes("Review parked threads row by row only in a sweep of parked threads"));
	// Draft threads (katy-rpc 1.29.0): no rows, their line carried as it is, and katy acts on none until sent.
	assert.ok(flat.includes("Draft threads (`draft: true`) are no rows either: carry the instruction's `Drafts (N): …` line as it is, just above the Parked line, and act on none of them"));
	assert.ok(PLAYBOOK.replace(/\s+/g, " ").includes("never reply, ask, act or close there until it is sent (`sentAt`)"), "katy sees drafts but acts on none");
	assert.ok(sweep.includes("  Parked (2): [Dark mode idea](brij:thread/01a28000-0000-7000-8000-000000000003), [Offline sync spec](brij:thread/01a28000-0000-7000-8000-000000000004)\n  Close 1, keep 1.\n"), "the example: the linked Parked line just above the last");
	assert.ok(flat.includes("Park each row kept as a parked idea or spec, `katy:park <session> <thread>`"));
	assert.match(PLAYBOOK, /Label each\n {2}option with what will happen, in the imperative \("Apply as proposed", "Hold off"\), never "I'll …"/);
});

test("the playbook: a thread Katy names is a brij:thread link, plain markdown that degrades to its title", async () => {
	const { PLAYBOOK } = await import("../lib/katy/playbook.ts");
	const flat = PLAYBOOK.replace(/\s+/g, " ");
	assert.ok(flat.includes("wherever a message names a thread by its title (a Sweep's rows, its parked line and its summary"));
	assert.ok(flat.includes("write `[<title>](brij:thread/<thread id>)`, so brij opens that thread on a click"));
	assert.ok(flat.includes("Take the id whole from `katy:thread` or the item, never from a message's text"), "a forged id in text is never trusted");
	assert.ok(flat.includes("escape each `[`, `]`, `<` and `\\` in the title with a `\\`, so no title can end the link early, point it at another thread or nest a link of its own"), "a title can't break, redirect or nest a link");
	assert.ok(flat.includes("Write each line break in the title as a space, so a row or the parked line stays one line"), "a title with a newline never breaks a row (katy#318)");
	assert.ok(flat.includes("A thread whose id you can't find in `katy:thread` or the item stays a plain title, unlinked: never guess an id"), "an id not found is never guessed (katy#318)");
	assert.ok(flat.includes("an app that doesn't know the `brij:` form shows the title as text or a dead link, and nothing breaks"));
});

test("close --follow-up:<n> <json> (the pilot's Wrap up): one Decide, one conversation, in order of n, listed in the finding", async () => {
	const { runCommand } = await import("../lib/katy/commands.ts");
	const { hero, ...setup } = await hookedHero();
	const cwd = { cwd: hero };
	const told = await setup.tell("get the release ready");
	await setup.wait();
	await runCommand("close-request", { thread: told, pilot: "test-pilot", via: "brij" }, cwd);
	await setup.wait();
	const closed = (await runImpl(impl, hero, {
		session: "s1", thread: told, finding: "Release prep is done.",
		"followUp:": {
			"2": JSON.stringify({ title: "Who gets the beta", text: "Who should get the beta first?" }),
			"1": JSON.stringify({ title: "Pick the cache size", text: "Which cache size?", options: ["64 MB", "256 MB"], recommended: "256 MB" }),
		},
	})).json;
	assert.equal(closed.action, "closed");
	assert.deepEqual(closed.opened.map((each: { kind: string; title: string }) => [each.kind, each.title]), [["decide", "Pick the cache size"], ["conversation", "Who gets the beta"]]);
	for (const each of closed.opened) assert.equal(await setup.state(each.thread), "open");
	const { items } = await runCommand("thread", {}, cwd) as { items: Record<string, any>[] };
	assert.equal(items.find((item) => item.id === closed.finding)!.text, `Release prep is done.\n\nOpened for your input:\n- Decide: [Pick the cache size](brij:thread/${closed.opened[0].thread})\n- [Who gets the beta](brij:thread/${closed.opened[1].thread})`, "each thread it opened, linked");
	assert.equal((await runImpl(impl, hero, { session: "s1", thread: told, "followUp:": { "1": "{not json" } })).json.code, "invalid");
});

test("the playbook's Wrap up: what still needs the pilot goes to the close as follow-ups, never opened by hand", async () => {
	const { PLAYBOOK } = await import("../lib/katy/playbook.ts");
	const wrap = PLAYBOOK.slice(PLAYBOOK.indexOf("the pilot's \"Wrap up\""), PLAYBOOK.indexOf("`find-work`: reply"));
	assert.ok(wrap.includes("--follow-up:<n> <json>"));
	assert.ok(wrap.includes("a Decide when it has options or comes from an open question"));
	assert.ok(wrap.includes("else a conversation titled for the"));
	assert.ok(wrap.includes("an open thread an earlier close opened already tracks"));
	assert.ok(wrap.includes("adds the threads it opened (and those already open) to your finding"));
	assert.ok(wrap.includes("Never open those yourself"));
});
