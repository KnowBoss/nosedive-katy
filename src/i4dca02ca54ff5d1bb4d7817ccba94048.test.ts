import assert from "node:assert/strict";
import { test } from "node:test";
import { hookedHero, runImpl } from "../lib/katy/test-hero.ts";
import { i4dca02ca54ff5d1bb4d7817ccba94048 as impl } from "./i4dca02ca54ff5d1bb4d7817ccba94048.ts";

test("close <session> <thread> [--since <id>] [--finding <text>]", async () => {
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

test("the playbook's Sweep: icons and a legend set off by a rule, imperative buttons, close --since, skipped rows, the Sweep thread closed on Apply", async () => {
	const { PLAYBOOK } = await import("../lib/katy/playbook.ts");
	const sweep = PLAYBOOK.slice(PLAYBOOK.indexOf("`command: sweep`"), PLAYBOOK.indexOf("- The pilot's ✓"));
	assert.ok(sweep.includes("✅ close · ⏳ waiting on your answer · 👀 waiting on your look · 🔧 in progress\n\n  ---\n\n  ✅ 1. "));
	assert.ok(sweep.includes("`<icon> N. <title>: <one-line reason>`"));
	assert.ok(sweep.includes('"Apply as proposed" (recommended) and "Hold off"'));
	assert.ok(sweep.includes("katy:close <session> <thread> --since <proposal id> --finding <its finding>"));
	assert.ok(sweep.includes('"skipped: changed since the proposal"'));
	assert.ok(sweep.includes("`katy:close` the Sweep thread itself"));
	assert.ok(sweep.includes("leave the Sweep thread open"));
	assert.match(PLAYBOOK, /Label each\n {2}option with what will happen, in the imperative \("Apply as proposed", "Hold off"\), never "I'll …"/);
});
