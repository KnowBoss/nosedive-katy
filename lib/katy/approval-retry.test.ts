import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type ApprovalCard, pendingApprovals } from "./approvals.ts";
import { decideText, expiredMessage, keepExpiredAsk, pendingRetries, RETRY_AGAIN_MS, replyCommand, STANDING_TITLE } from "./approval-retry.ts";
import type { KatyEvent } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { permission, sessionStart } from "./hooks.ts";
import { inboxItem } from "./inbox.ts";
import { rotateLog } from "./rotate.ts";
import { setApprovalReview } from "./roster.ts";
import { cardApp, makeHero } from "./test-hero.ts";

type Item = Record<string, unknown>;
type Question = Extract<KatyEvent, { kind: "question" }>;

/**
 * A hero with katy connected in hook mode and brij qualified to show cards, approval review off (its items are
 * lib/katy/approval-review.test.ts's); `expire` runs the permission hook on a call on a clock that runs on as the hook
 * sleeps, so a 5 s card runs out at once, unanswered.
 */
async function setup() {
	const dir = makeHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	const channel = heroChannel(hero);
	const app = cardApp(dir, "brij");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: dir });
	setApprovalReview(hero, false);
	const expire = async (command: string, extra: { agentId?: string; agentType?: string; cwd?: string } = {}) => {
		let t = Date.now();
		return permission(hero, channel, { ...process.env, CLAUDE_CONFIG_DIR: dir }, { event: "PermissionRequest", session: "s1", tool: "Bash", input: { command }, cwd: extra.cwd ?? dir, agentId: extra.agentId ?? null, agentType: extra.agentType ?? null, mode: null }, {
			app: { app: "brij", pub: app.publicKey }, config: { waitMs: 5_000, grade: false, grader: null }, now: () => t, sleep: async (ms) => { t += ms; },
		});
	};
	const questions = async () => (await channel.events()).filter((e): e is Question => e.kind === "question" && Boolean(e.approval));
	const wait = async (now?: number, timeout = 0) => (await runCommand("wait", { session: "s1", timeout }, { cwd: dir, ...(now ? { now: () => now } : {}) })) as { inbound: Item[]; hint: string };
	const pick = async (q: Question, label: "Allow" | "Deny") => runCommand("answer", { question: q.id, option: q.options.find((o) => o.label === label)!.id, pilot: "test-pilot", via: "brij" }, { cwd: dir, writer: { rpc: { app: "brij" } } });
	return { dir, hero, channel, app, expire, questions, wait, pick };
}

test("a card that runs out of time denies with a message, never the terminal, and its ask becomes a Decide in a standing thread", async () => {
	const { dir, channel, expire, questions } = await setup();
	const out = await expire("git push origin HEAD:refs/heads/feature");
	assert.equal(out.decision, "deny");
	assert.equal(out.why, "timeout");
	const said = JSON.parse(out.printed!).hookSpecificOutput;
	assert.deepEqual([said.hookEventName, said.decision.behavior], ["PermissionRequest", "deny"]);
	assert.equal(said.decision.message, expiredMessage("brij", 5_000, true));
	assert.match(said.decision.message, /^The pilot hasn't answered this yet \(its approval card waited 5 s in brij\)\. Don't retry it .*stop at a safe point and report.*Katy has kept your ask/);
	// The card ended as a timeout; nothing waits in brij any more.
	assert.equal(JSON.parse(readFileSync(join(channel.dir, "approvals", `${out.approval}.json`), "utf8")).by, "timeout");
	assert.deepEqual(pendingApprovals(channel.dir), []);
	// One Decide, in a new standing thread its head message names, carrying the call.
	const [q] = await questions();
	assert.ok(q);
	assert.equal(out.kept, q.id);
	const head = (await channel.events()).find((e) => e.kind === "message" && e.id === q.thread) as Extract<KatyEvent, { kind: "message"; from: "katy" }>;
	assert.equal(head.title, STANDING_TITLE);
	assert.deepEqual([q.attention, q.options.map((o) => o.label), q.approval!.card, q.approval!.tool, q.approval!.cwd, q.approval!.command, q.approval!.standing], ["decide", ["Allow", "Deny"], out.approval, "Bash", dir, "git push origin HEAD:refs/heads/feature", true]);
	assert.match(q.text, /^KATY wants to run `git push origin HEAD:refs\/heads\/feature`\n/);
	assert.match(q.text, /\*\*Allow\*\*: Katy has KATY re-run exactly this step/);
	assert.equal((await channel.threads()).find((t) => t.id === q.thread)?.title, STANDING_TITLE);
	// A second one goes in the same standing thread, with no new head.
	const second = await expire("npm publish");
	const both = await questions();
	assert.equal(both.length, 2);
	assert.equal(both[1]!.thread, q.thread);
	assert.equal(both[1]!.approval!.standing, undefined);
	assert.equal(second.kept, both[1]!.id);
	// The same card kept again adds nothing.
	const card = JSON.parse(readFileSync(join(channel.dir, "approvals", `${out.approval}.json`), "utf8")) as ApprovalCard;
	assert.deepEqual(await keepExpiredAsk(channel, card), { question: q.id, thread: q.thread, existing: true });
	assert.equal((await questions()).length, 2);
	// The standing thread closed: the next one opens a new standing thread.
	await runCommand("close", { session: "s1", thread: q.thread }, { cwd: dir });
	await expire("npm ci");
	const third = (await questions())[2]!;
	assert.notEqual(third.thread, q.thread);
	assert.equal(third.approval!.standing, true);
});

test("at its deadline the hook denies and keeps the ask from the card it holds, even when the card file is gone; a recommendation made meanwhile reaches the Decide", async () => {
	const { dir, hero, channel, app, questions } = await setup();
	// `during` runs once while the hook waits: at its first sleep, or (atDeadline) as that sleep reaches the card's expiry.
	const run = async (command: string, during: (card: ApprovalCard) => Promise<void>, atDeadline = false) => {
		let t = Date.now();
		let made: ApprovalCard | null = null;
		let once = false;
		return permission(hero, channel, { ...process.env, CLAUDE_CONFIG_DIR: dir }, { event: "PermissionRequest", session: "s1", tool: "Bash", input: { command }, cwd: dir, agentId: null, agentType: null, mode: null }, {
			app: { app: "brij", pub: app.publicKey }, config: { waitMs: 5_000, grade: false, grader: null }, now: () => t,
			onCard: (card) => { made = card; },
			sleep: async (ms) => {
				const card = made as ApprovalCard | null;
				if (!once && card && (!atDeadline || t + ms >= Date.parse(card.expiresAt))) { once = true; await during(card); }
				t += ms;
			},
		});
	};
	// Katy recommends while the hook waits: the Decide carries it, the call stays the hook's own.
	const out = await run("git push --force", async (card) => { await runCommand("approval-recommend", { session: "s1", approval: card.id, recommendation: "deny", reason: "Force-pushes." }, { cwd: dir }); });
	assert.deepEqual([out.decision, out.why], ["deny", "timeout"]);
	const [q] = await questions();
	assert.match(q!.text, / deny.*: Force-pushes\./);
	assert.equal(q!.approval!.command, "git push --force");
	// The card file unreadable as the deadline comes: still a deny with the ask kept, never the terminal.
	const gone = await run("make deploy", async (card) => { rmSync(join(channel.dir, "approvals", `${card.id}.json`), { force: true }); }, true);
	assert.equal(gone.decision, "deny");
	assert.match(JSON.parse(gone.printed!).hookSpecificOutput.decision.message, /Katy has kept your ask/);
	assert.equal((await questions()).length, 2);
});

test("a close that follows up an expired ask's Decide keeps it the pilot's: its call, Allow and Deny, the guards and the pick back to katy", async () => {
	const { dir, channel, expire, questions, wait, pick } = await setup();
	await expire("npm publish");
	const [q] = await questions();
	await channel.closeByKaty("s1", q!.thread!, { finding: "Moving it on.", followUps: [{ from: q!.id, text: "Publish it?", options: ["Yes", "No"] }] });
	const all = await questions();
	assert.equal(all.length, 2, "the follow-up is an approval Decide too");
	const carried = all[1]!;
	assert.notEqual(carried.thread, q!.thread);
	assert.deepEqual([carried.options.map((o) => o.label), carried.text, carried.approval!.command, carried.approval!.standing], [["Allow", "Deny"], q!.text, "npm publish", undefined]);
	const allowId = carried.options.find((o) => o.label === "Allow")!.id;
	await assert.rejects(runCommand("answer", { question: carried.id, option: allowId, pilot: "test-pilot" }, { cwd: dir, writer: { session: "s1" } }), (e: { code?: string }) => e.code === "not-pilot");
	// A late click on the spent original is refused: one card, one pick.
	await assert.rejects(pick(q!, "Deny"), (e: { code?: string }) => e.code === "expired");
	await pick(carried, "Allow");
	const back = (await wait()).inbound.filter((i) => i.kind === "approval-retry");
	assert.deepEqual(back.map((i) => [i.decision, i.question]), [["allow", carried.id]]);
});

test("two expired asks with the same title each keep their own follow-up Decide when their thread closes", async () => {
	const { channel, expire, questions } = await setup();
	await expire("npm publish");
	await expire("npm publish");
	const [a, b] = await questions();
	assert.equal(a!.thread, b!.thread);
	assert.notEqual(a!.approval!.card, b!.approval!.card);
	await channel.closeByKaty("s1", a!.thread!, { finding: "Moving them on.", followUps: [{ from: a!.id, title: "Publish" }, { from: b!.id, title: "Publish" }] });
	const carried = (await questions()).slice(2);
	assert.deepEqual(carried.map((q) => [q.approval!.card, q.options.map((o) => o.label).join("/")]), [[a!.approval!.card, "Allow/Deny"], [b!.approval!.card, "Allow/Deny"]]);
});

test("a --no-ack look keeps a pick's minute too: it isn't handed back on every poll", async () => {
	const { dir, expire, questions, pick } = await setup();
	await expire("npm publish");
	const [q] = await questions();
	await pick(q!, "Allow");
	const look = async (now: number) => ((await runCommand("wait", { session: "s1", timeout: 0, "no-ack": true }, { cwd: dir, now: () => now })) as { inbound: Item[] }).inbound.filter((i) => i.kind === "approval-retry");
	const t = Date.now();
	assert.equal((await look(t)).length, 1);
	assert.equal((await look(t + 1_000)).length, 0, "not again within its minute");
	assert.equal((await look(t + RETRY_AGAIN_MS + 1_000)).length, 1, "back once its minute is up");
});

test("rotation keeps a closed thread whose pick katy hasn't replied to, and moves it once katy has", async () => {
	const { dir, channel, expire, questions, wait, pick } = await setup();
	await expire("npm publish");
	const [q] = await questions();
	await pick(q!, "Allow");
	const [item] = (await wait()).inbound.filter((i) => i.kind === "approval-retry");
	await channel.closeByKaty("s1", q!.thread!, { finding: "Asked the agent to re-run it." });
	const later = Date.now() + 30 * 24 * 3_600_000;
	assert.equal((await rotateLog(channel, { now: later, days: 1 })).threads, 0, "a pick still pending holds its thread");
	assert.equal(pendingRetries(await channel.events(), "s1").length, 1);
	await runCommand("say", { session: "s1", text: "Re-ran it.", "reply-to": item!.id }, { cwd: dir });
	assert.equal((await rotateLog(channel, { now: later, days: 1 })).threads, 1, "handled: it rotates as any quiet thread");
});

test("an expired ask goes in the open thread on its feat", async () => {
	const { dir, channel, questions } = await setup();
	const feat = "01a28b1b-2bcf-7da2-a9d3-58898915d3ff";
	mkdirSync(join(dir, "kb"), { recursive: true });
	writeFileSync(join(dir, "kb", `${feat}.md`), `---\nkind: goal\nid: ${feat}\nname: the-feat\n---\n\n# The feat\n`);
	const made = await runCommand("say", { session: "s1", text: "Working on the feat.", title: "The feat", feat }, { cwd: dir }) as { thread: string };
	const card: ApprovalCard = {
		id: "0f0e0d0c-0b0a-4908-8706-050403020100", at: new Date().toISOString(), expiresAt: new Date().toISOString(), event: "PermissionRequest", tool: "Bash", command: "make deploy", summary: "run `make deploy`", label: "Bash", hint: "",
		grade: null, askRule: null, asker: "ada-stone, a subagent of KATY", askerShort: "ada-stone", askerKind: "agent", agent: "ada-stone", cwd: "/work", session: "s1", agentId: "a1", agentType: "general-purpose",
		feat: { id: feat, name: "the-feat", path: null }, dive: null, state: "expired", decidedAt: new Date().toISOString(), by: "timeout", via: "hook", appKey: null, digest: "d", decision: null,
	};
	const kept = await keepExpiredAsk(channel, card);
	assert.equal(kept.thread, made.thread);
	const [q] = await questions();
	assert.equal(q!.approval!.standing, undefined);
	assert.match(decideText(card), /^ada-stone wants to run `make deploy`\n/);
	assert.doesNotMatch(decideText(card), /Katy recommended/);
	// Katy itself asking in ada-stone's worktree: the card's agent is the worktree's, but the asker is Katy.
	const byKaty = { ...card, askerKind: "katy" as const, askerShort: "KATY", asker: "KATY" };
	assert.match(decideText(byKaty), /^KATY wants to run `make deploy`\n/);
	assert.doesNotMatch(decideText(byKaty), /ada-stone/);
	// A cwd that holds a credential is scrubbed in the Decide.
	assert.doesNotMatch(decideText({ ...card, cwd: "/w/https://bob:hunter2hunter2@example.com/repo" }), /hunter2/);
	// Two open threads on the feat: which is the agent's is a guess, so the next one goes in the standing thread.
	await runCommand("say", { session: "s1", text: "Another part of it.", title: "The feat, part two", feat }, { cwd: dir });
	const next = await keepExpiredAsk(channel, { ...card, id: "0f0e0d0c-0b0a-4908-8706-050403020101" });
	assert.notEqual(next.thread, made.thread);
	assert.equal((await questions()).find((x) => x.id === next.question)!.approval!.standing, true);
	// The Decide shows the whole command (a card holds at most 8000 characters), and Katy's recommendation on the card.
	const long = `echo ${"a".repeat(7_000)} && rm -rf /`;
	const text = decideText({ ...card, command: long, recommendation: "deny", reason: "Deletes the root.", rule: "no rm -rf", recommendedBy: "katy" });
	assert.ok(text.includes(long), "nothing cut");
	assert.match(text, /Katy recommended deny on the card: Deletes the root\. \(no rm -rf\)/);
	// One katy's session didn't make is never called Katy's.
	const other = decideText({ ...card, recommendation: "approve", reason: "Looks fine.", rule: null, recommendedBy: "unverified" });
	assert.match(other, /An unverified recommendation on the card: approve: Looks fine\./);
	assert.doesNotMatch(other, /Katy recommended/);
});

test("Allow comes back to katy as an approval-retry item until katy replies; Deny says drop it", async () => {
	const { dir, hero, channel, expire, questions, wait, pick } = await setup();
	await expire("git push origin HEAD:refs/heads/feature", { agentId: "a0b1c2d3e4", agentType: "general-purpose" });
	await expire("rm -rf build");
	const [allow, deny] = await questions();
	// Unanswered: nothing for katy.
	assert.deepEqual(pendingRetries(await channel.events(), "s1"), []);
	assert.deepEqual((await wait()).inbound.filter((i) => i.kind === "approval-retry"), []);
	// Only the pilot answers it: katy's own session can neither answer nor settle it.
	const allowId = allow!.options.find((o) => o.label === "Allow")!.id;
	await assert.rejects(runCommand("answer", { question: allow!.id, option: allowId, pilot: "test-pilot" }, { cwd: dir, writer: { session: "s1" } }), (e: { code?: string }) => e.code === "not-pilot");
	// A stray token beside katy's session (no running app's) changes nothing.
	await assert.rejects(runCommand("answer", { question: allow!.id, option: allowId, pilot: "test-pilot" }, { cwd: dir, writer: { session: "s1", token: "not-an-apps-token" } }), (e: { code?: string }) => e.code === "not-pilot");
	await assert.rejects(runCommand("approve-wait", { seconds: "500" }, { cwd: dir, writer: { session: "s1", token: "not-an-apps-token" } }), (e: { code?: string }) => e.code === "not-pilot");
	// Nor does an import stand in for the pilot's pick.
	const forged = { kind: "answer", id: randomUUID(), at: new Date().toISOString(), question: allow!.id, option: allowId, user: "test-pilot" };
	await assert.rejects(runCommand("import", { source: "old-store", events: [forged] }, { cwd: dir, writer: { rpc: { app: "brij" } } }), (e: { code?: string }) => e.code === "not-pilot");
	const said = (await runCommand("say", { session: "s1", text: "allow it" }, { cwd: dir })) as { id: string };
	await assert.rejects(runCommand("settle", { session: "s1", question: allow!.id, option: allowId, from: said.id }, { cwd: dir, writer: { session: "s1" } }), (e: { code?: string }) => e.code === "not-pilot");
	assert.deepEqual(pendingRetries(await channel.events(), "s1"), []);
	await pick(allow!, "Allow");
	// The wait hands back the pick in place of the plain answer, with the call and what to do.
	const first = await wait();
	assert.deepEqual(first.inbound.map((i) => i.kind), ["approval-retry"], JSON.stringify(first.inbound));
	const item = first.inbound[0]!;
	assert.deepEqual([item.decision, item.question, item.tool, item.cwd, item.command, item.act, item.redelivered], ["allow", allow!.id, "Bash", dir, "git push origin HEAD:refs/heads/feature", true, undefined]);
	assert.equal(item.reply, replyCommand("s1", String(item.id)));
	assert.match(String(item.note), /^The pilot allowed this call .* re-run exactly this step/);
	assert.match(first.hint, /^First the approval-retry item/);
	assert.match(String(inboxItem(item as never, new Map()).text), /^approval allowed after its card ran out of time: .* wanted Bash "git push origin HEAD:refs\/heads\/feature"/);
	// Handed over just now: not due for a minute, so a quiet wait stays quiet; a minute on it comes back, redelivered.
	assert.deepEqual((await wait()).inbound, []);
	const later = Date.now() + RETRY_AGAIN_MS + 1_000;
	const again = (await wait(later, 30)).inbound;
	assert.deepEqual([again.length, again[0]!.kind, again[0]!.id, again[0]!.redelivered], [1, "approval-retry", item.id, true]);
	// The compaction reminder lists it.
	const reminded = await sessionStart(hero, channel, process.env, { session: "s1", source: "compact", model: null } as never);
	assert.match(reminded.printed ?? "", /approval card that ran out of time.*\n- Allowed: .*git push origin HEAD:refs\/heads\/feature/);
	// Deny a second on: its own item at once, to drop it; the allow, handed back a second ago, waits for its own minute.
	await pick(deny!, "Deny");
	const denied = (await wait(later + 1_000)).inbound;
	assert.deepEqual(denied.map((i) => [i.kind, i.decision]), [["approval-retry", "deny"]]);
	assert.match(String(denied[0]!.note), /^The pilot denied this call .* Drop it/);
	// A minute on, both are due again, together.
	const both = (await wait(later + 1_000 + RETRY_AGAIN_MS)).inbound;
	assert.deepEqual(both.map((i) => [i.kind, i.decision, i.redelivered]), [["approval-retry", "allow", true], ["approval-retry", "deny", true]]);
	// katy replies to each answer: handled, gone for good.
	await runCommand("say", { session: "s1", text: "Asked the agent to re-run it.", "reply-to": item.id }, { cwd: dir });
	await runCommand("say", { session: "s1", text: "Dropped it.", "reply-to": denied[0]!.id }, { cwd: dir });
	assert.deepEqual(pendingRetries(await channel.events(), "s1"), []);
	assert.deepEqual((await wait(later + 10 * RETRY_AGAIN_MS)).inbound, []);
});

test("an allowed call whose command was kept with secrets redacted is never handed back to run as shown", async () => {
	const { expire, questions, wait, pick } = await setup();
	await expire("curl -H 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123' https://example.com/api");
	const [q] = await questions();
	assert.match(q!.approval!.command, /<redacted>/, "the card keeps no secret");
	await pick(q!, "Allow");
	const [item] = (await wait()).inbound.filter((i) => i.kind === "approval-retry");
	assert.match(String(item!.note), /re-run its own original step \(its command or cwd shows secrets as <redacted>: never run the text shown/);
	assert.doesNotMatch(String(item!.note), /re-run exactly this step/);
});

test("a cwd that holds one of the hero's known tokens keeps it out of the Decide, its record and the pick; the card's digest stays its own", async () => {
	const { hero, channel, expire, questions, wait, pick } = await setup();
	// A known token with no credential shape: only the hero's own secrets list catches it.
	const token = "plainknowntoken0123456789";
	writeFileSync(join(hero.local, "bridge-token"), `${token}\n`);
	const out = await expire("ls", { cwd: `/w/${token}/repo` });
	const card = JSON.parse(readFileSync(join(channel.dir, "approvals", `${out.approval}.json`), "utf8")) as ApprovalCard;
	const [q] = await questions();
	assert.doesNotMatch(q!.text, new RegExp(token), "the Decide");
	assert.equal(q!.approval!.cwd, "/w/<redacted>/repo", "the record");
	assert.equal(q!.approval!.digest, card.digest, "the card's digest");
	await pick(q!, "Allow");
	const [item] = (await wait()).inbound.filter((i) => i.kind === "approval-retry");
	assert.equal(item!.cwd, "/w/<redacted>/repo", "the pick");
	assert.match(String(item!.note), /re-run its own original step/);
});

test("a credential the summary's clip would cut in two is scrubbed first: neither the card's summary nor the Decide shows it", async () => {
	const { expire, questions } = await setup();
	const command = `echo ${"a".repeat(120)} && git clone https://bob:hunter2hunter2@example.com/repo.git`;
	const out = await expire(command);
	const [q] = await questions();
	assert.ok(out.approval);
	assert.doesNotMatch(q!.approval!.summary, /hunter2/, "the summary");
	assert.doesNotMatch(q!.text, /hunter2/, "the Decide");
	assert.doesNotMatch(q!.approval!.command, /hunter2/, "the kept command");
	// The agent's own description, clipped to 200, is scrubbed first too.
	const { dir } = await setup();
	const description = `${"a".repeat(180)} https://bob:hunter2hunter2@example.com/repo.git`;
	const made = (await runCommand("approval-request", { tool: "Bash", cwd: dir, input: JSON.stringify({ command: "ls", description }) }, { cwd: dir })) as { approval: ApprovalCard };
	assert.match(made.approval.hint, /The agent says: /);
	assert.doesNotMatch(made.approval.hint, /hunter2/, "the hint");
});

test("a deleted thread drops its picks; the inbox hands the pick back in place of its answer and acks it", async () => {
	const { dir, channel, expire, questions, pick } = await setup();
	await expire("make release");
	const [q] = await questions();
	await pick(q!, "Allow");
	const inbox = (await runCommand("inbox", { session: "s1", timeout: 0 }, { cwd: dir })) as { items: Item[]; acked: string[]; hint: string };
	inbox.items = inbox.items.filter((i) => i.kind !== "approval-request");
	assert.deepEqual(inbox.items.map((i) => i.kind), ["approval-retry"]);
	assert.equal(inbox.items[0]!.from, "pilot");
	assert.ok(inbox.acked.includes(String(inbox.items[0]!.id)), "the answer under it is marked heard");
	assert.match(inbox.hint, /^First the approval-retry item/);
	await runCommand("close", { thread: q!.thread, pilot: "test-pilot", via: "brij" }, { cwd: dir, writer: { rpc: { app: "brij" } } });
	await runCommand("delete", { thread: q!.thread, pilot: "test-pilot", via: "brij" }, { cwd: dir, writer: { rpc: { app: "brij" } } });
	assert.deepEqual(pendingRetries(await channel.events(), "s1"), []);
});
