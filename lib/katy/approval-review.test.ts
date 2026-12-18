import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { expireApproval } from "./approvals.ts";
import { nextReviewIn, REVIEW_AGAIN_MS, recommendCommand, reviewDue } from "./approval-review.ts";
import { APPROVAL_REQUEST_NOTE } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { sessionStart } from "./hooks.ts";
import { inboxItem } from "./inbox.ts";
import { approvalReview, configFile, parseApprovalReview, setApprovalReview } from "./roster.ts";
import { cardApp, makeHero } from "./test-hero.ts";

type Item = Record<string, unknown>;

/** A hero with katy connected in hook mode and brij qualified to show cards; `ask` makes a card brij shows. */
async function setup() {
	const dir = makeHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	const channel = heroChannel(hero);
	const app = cardApp(dir, "brij");
	await runCommand("connect", { session: "s1", harness: "claude-code", model: "claude-opus-5-5", mode: "hook" }, { cwd: dir });
	const ask = async (command: string) => (await runCommand("approval-request", { tool: "Bash", cwd: dir, input: { command }, session: "s1" }, { cwd: dir })).approval as { id: string; expiresAt: string };
	const wait = async (now?: number, timeout = 0) => (await runCommand("wait", { session: "s1", timeout }, { cwd: dir, ...(now ? { now: () => now } : {}) })) as { inbound: Item[]; hint: string; approvalReview: boolean };
	return { dir, hero, channel, app, ask, wait };
}

test("approval review on: each card is marked to review, and handed back on later waits until katy recommends", async () => {
	const { dir, channel, ask, wait } = await setup();
	assert.equal(approvalReview(findHero(dir, { ...process.env, NOSEDIVE_HERO: "" })).on, true, "on by default");
	const card = await ask("git push origin main");
	const first = await wait();
	assert.equal(first.approvalReview, true);
	assert.equal(first.inbound.length, 1, JSON.stringify(first.inbound));
	const req = first.inbound[0]!;
	assert.deepEqual([req.kind, req.approval, req.review, req.recommend, req.redelivered, req.note], ["approval-request", card.id, true, `katy:approval-recommend s1 ${card.id} <approve|deny|ask> "<reason>"`, undefined, APPROVAL_REQUEST_NOTE]);
	assert.match(first.hint, /^First recommend on each item with review: true \(an approval card with no recommendation of yours\)/);
	// Handed over just now: not due for a minute, so a wait with nothing else runs its course and returns nothing.
	assert.deepEqual(reviewDue(channel.dir).map((one) => one.id), []);
	const quiet = Date.now();
	assert.deepEqual((await wait(undefined, 1)).inbound, []);
	assert.ok(Date.now() - quiet >= 900, "a card handed over within the minute doesn't end the wait");
	// Missed (a compaction): a minute on, it is due, and the next wait hands it back at once, one item for the card, with
	// what katy needs to recommend.
	const later = Date.now() + REVIEW_AGAIN_MS + 1_000;
	assert.deepEqual(reviewDue(channel.dir, later).map((one) => one.id), [card.id]);
	const started = Date.now();
	const again = (await wait(later, 30)).inbound;
	assert.ok(Date.now() - started < 10_000, "a due card ends the wait at once");
	assert.equal(again.length, 1, JSON.stringify(again));
	assert.deepEqual([again[0]!.kind, again[0]!.id, again[0]!.approval, again[0]!.command, again[0]!.askerShort, again[0]!.expiresAt, again[0]!.review, again[0]!.redelivered, again[0]!.recommend], ["approval-request", card.id, card.id, "git push origin main", "an unverified caller", card.expiresAt, true, true, recommendCommand("s1", card.id)]);
	// In the inbox's flat line, the command to fill in comes last.
	assert.ok(String(inboxItem(again[0] as never, new Map()).text).endsWith(` To review: ${recommendCommand("s1", card.id)}`));
	// Handed back at `later`: not again until a minute after that, a --no-ack look's hand-back counted too.
	assert.deepEqual(reviewDue(channel.dir, later + 1_000), []);
	const look = (await runCommand("wait", { session: "s1", timeout: 0, "no-ack": true }, { cwd: dir, now: () => later + REVIEW_AGAIN_MS + 2_000 })) as { inbound: Item[] };
	assert.deepEqual(look.inbound.map((one) => one.approval), [card.id]);
	assert.deepEqual(reviewDue(channel.dir, later + REVIEW_AGAIN_MS + 3_000), [], "a look's hand-back is recorded too");
	// Recommended: it stops coming.
	await runCommand("approval-recommend", { session: "s1", approval: card.id, recommendation: "deny", reason: "Pushes to main." }, { cwd: dir });
	assert.deepEqual((await wait(later + 10 * REVIEW_AGAIN_MS)).inbound, []);
	assert.deepEqual(reviewDue(channel.dir, later + 10 * REVIEW_AGAIN_MS), []);
});

test("approval review on: a long wait ends when a card falls due, and a switch to off meanwhile asks nothing", async () => {
	const { hero, channel, ask, wait } = await setup();
	const card = await ask("git push origin main");
	await wait();
	// Handed over almost a minute ago: due in about a second, so a 30 s wait ends then, with the card.
	const handed = join(channel.dir, "approval-review.json");
	writeFileSync(handed, JSON.stringify({ [card.id]: new Date(Date.now() - REVIEW_AGAIN_MS + 1_000).toISOString() }));
	assert.ok(nextReviewIn(channel.dir) > 0 && nextReviewIn(channel.dir) <= 1_000);
	const started = Date.now();
	assert.deepEqual((await wait(undefined, 30)).inbound.map((one) => one.approval), [card.id]);
	assert.ok(Date.now() - started < 10_000, "the wait ended when the card fell due");
	// Due again in about two seconds, but the pilot turns review off meanwhile: the wait ends then, and asks nothing.
	writeFileSync(handed, JSON.stringify({ [card.id]: new Date(Date.now() - REVIEW_AGAIN_MS + 2_000).toISOString() }));
	const again = Date.now();
	const pending = wait(undefined, 30);
	await new Promise((ok) => setTimeout(ok, 300));
	setApprovalReview(hero, false);
	const off = await pending;
	assert.deepEqual([off.approvalReview, off.inbound], [false, []]);
	assert.ok(Date.now() - again < 10_000, "the wait still ended when the card fell due");
});

test("approval review on: a card the pilot decided, or one that expired, drops out", async () => {
	const { dir, channel, app, ask, wait } = await setup();
	const decided = await ask("git fetch origin");
	const expired = await ask("npm ci");
	assert.deepEqual((await wait()).inbound.map((one) => one.approval).sort(), [decided.id, expired.id].sort());
	assert.deepEqual((await wait(Date.now() + REVIEW_AGAIN_MS + 1_000)).inbound.map((one) => one.approval).sort(), [decided.id, expired.id].sort(), "both handed back");
	await runCommand("approval-decide", { approval: decided.id, outcome: "allow", pilot: "test-pilot", via: "brij" }, { cwd: dir, writer: { rpc: { app: "brij" } }, approvalSigner: app });
	// The pilot's decision comes as an `approval` notice, as before; the decided card is no longer handed back.
	assert.deepEqual((await wait(Date.now() + 2 * (REVIEW_AGAIN_MS + 1_000))).inbound.map((one) => [one.kind, one.approval]), [["approval", decided.id], ["approval-request", expired.id]]);
	expireApproval(channel.dir, expired.id);
	assert.deepEqual((await wait(Date.now() + 3 * (REVIEW_AGAIN_MS + 1_000))).inbound, []);
	// Past its expiry with no hook to end it: dropped too.
	const late = await ask("git status");
	await wait();
	assert.deepEqual((await wait(Date.parse(late.expiresAt) + 1_000)).inbound, []);
});

test("approval review off: cards come through as before, and nothing asks", async () => {
	const { hero, channel, ask, wait } = await setup();
	assert.deepEqual(setApprovalReview(hero, false), { on: false, changed: true });
	const card = await ask("git push origin main");
	const first = await wait();
	assert.equal(first.approvalReview, false);
	assert.equal(first.inbound.length, 1);
	assert.deepEqual([first.inbound[0]!.approval, first.inbound[0]!.review, first.inbound[0]!.recommend], [card.id, undefined, undefined]);
	assert.doesNotMatch(first.hint, /review/);
	assert.deepEqual((await wait()).inbound, [], "handed over once, as before");
	assert.deepEqual((await wait(Date.now() + REVIEW_AGAIN_MS + 1_000)).inbound, []);
	const reminded = await sessionStart(hero, channel, process.env, { session: "s1", source: "compact" });
	assert.equal(reminded.katy, true);
	assert.doesNotMatch(String(reminded.printed), /approval card/i);
	// Back on: the card katy never reviewed is handed back.
	assert.deepEqual(setApprovalReview(hero, true), { on: true, changed: true });
	assert.deepEqual((await wait()).inbound.map((one) => [one.approval, one.review, one.redelivered]), [[card.id, true, true]]);
});

test("the compaction reminder lists the cards waiting with no recommendation, with each command", async () => {
	const { dir, hero, channel, ask } = await setup();
	const none = await sessionStart(hero, channel, process.env, { session: "s1", source: "compact" });
	assert.doesNotMatch(String(none.printed), /approval card/i, "no card, nothing said");
	const one = await ask("git push origin main");
	const two = await ask("rm -rf build");
	await runCommand("approval-recommend", { session: "s1", approval: two.id, recommendation: "ask", reason: "Deletes the build folder." }, { cwd: dir });
	const printed = String((await sessionStart(hero, channel, process.env, { session: "s1", source: "compact" })).printed);
	assert.match(printed, /Approval review is on, and an approval card waits in brij with no recommendation of yours\. Recommend on it now/);
	assert.ok(printed.includes(`- ${one.id} (expires ${one.expiresAt}), asker "an unverified caller", asking agent's own text "run \`git push origin main\`": \`${recommendCommand("s1", one.id)}\``), printed);
	assert.ok(!printed.includes(two.id), "a card katy recommended on isn't listed");
	// It comes before BRAIN.md, right after the onboard line.
	assert.ok(printed.indexOf(one.id) < printed.indexOf("There is no BRAIN.md"), printed);
	// Another session (not katy's) is told nothing.
	assert.equal((await sessionStart(hero, channel, process.env, { session: "s2", source: "compact" })).printed, null);
});

test("the approval review setting: read from the local config, written with the rest kept", () => {
	assert.equal(parseApprovalReview(null), true);
	assert.equal(parseApprovalReview("katy:\n  subagents: [ada-voss]\n"), true);
	assert.equal(parseApprovalReview("katy:\n  approval-review: off # quiet\n"), false);
	assert.equal(parseApprovalReview("katy:\n  approval-review: 'false'\n"), false);
	assert.equal(parseApprovalReview("katy:\n  approval-review: on\n"), true);
	const dir = makeHero();
	const hero = findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
	const before = "# mine\nother: 1\nkaty:\n  subagents: [ada-voss, milo-hart]\n  pr-provider: gh\n";
	writeFileSync(configFile(hero), before);
	assert.deepEqual(setApprovalReview(hero, true), { on: true, changed: false }, "on by default: nothing written");
	assert.equal(readFileSync(configFile(hero), "utf8"), before);
	assert.deepEqual(setApprovalReview(hero, false), { on: false, changed: true });
	assert.equal(readFileSync(configFile(hero), "utf8"), "# mine\nother: 1\nkaty:\n  approval-review: off\n  subagents: [ada-voss, milo-hart]\n  pr-provider: gh\n");
	assert.deepEqual(setApprovalReview(hero, false), { on: false, changed: false });
	assert.deepEqual(setApprovalReview(hero, true), { on: true, changed: true });
	assert.equal(readFileSync(configFile(hero), "utf8"), "# mine\nother: 1\nkaty:\n  approval-review: on\n  subagents: [ada-voss, milo-hart]\n  pr-provider: gh\n");
	// A config katy can't be sure it reads: on (a card is never silently dropped), saying why; a write is refused.
	writeFileSync(configFile(hero), "\"katy\":\n  approval-review: off\n");
	const unread = approvalReview(hero);
	assert.equal(unread.on, true);
	assert.match(unread.error ?? "", /looks like the katy: key/);
	assert.throws(() => setApprovalReview(hero, false), { code: "bad-config" });
	assert.equal(readFileSync(configFile(hero), "utf8"), "\"katy\":\n  approval-review: off\n");
});
