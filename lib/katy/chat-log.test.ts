import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { UNSORTED_THREAD, UNSORTED_TITLE } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { createEffort, switchEffort } from "./efforts.ts";
import { finalReply, harnessOnly, redactCredentials, transcriptEntries } from "./hooks.ts";
import { PLAYBOOK } from "./playbook.ts";
import { makeHero, startApp } from "./test-hero.ts";
import { commit, sh, team } from "./test-team.ts";

// Goal katy-chat-mode-threads: in chat mode the harness hooks log each turn (the pilot's prompt, katy's final reply) into
// katy's conversation log, and katy files each turn into a thread with its feat and effort.

type Line = Record<string, any>;
const log = (hero: string): Line[] => {
	try {
		return readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
	} catch {
		return [];
	}
};
const messages = (hero: string) => log(hero).filter((event) => event.kind === "message");

/** A Claude Code transcript: lines as the harness writes them. */
function transcript(dir: string, name: string, entries: Line[]): string {
	const path = join(dir, `${name}.jsonl`);
	writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
	return path;
}
const user = (uuid: string, text: string): Line => ({ type: "user", uuid, message: { role: "user", content: text } });
const assistant = (uuid: string, content: Line[]): Line => ({ type: "assistant", uuid, message: { role: "assistant", content } });
const toolResult = (uuid: string): Line => ({ type: "user", uuid, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ls output" }] } });

/** A hero with katy (s1, claude-code) connected in chat mode, and the two hooks run as Claude Code runs them. */
async function chatHero(dir = makeHero()) {
	const env = { cwd: dir, env: { ...process.env, KATY_STATE_PILOT: "test-pilot" } };
	await runCommand("connect", { session: "s1", harness: "claude-code" }, env);
	let turn = 0;
	const entries: Line[] = [];
	const prompt = async (text: string, session = "s1"): Promise<Line> => {
		const path = transcript(dir, "t", entries);
		const result = await runCommand("hook", { step: "user-prompt", input: JSON.stringify({ session_id: session, prompt: text, transcript_path: path, hook_event_name: "UserPromptSubmit" }) }, env);
		entries.push(user(`u${++turn}`, text));
		return result;
	};
	const reply = async (text: string, session = "s1"): Promise<Line> => {
		entries.push(assistant(`a${turn}-tool`, [{ type: "thinking", thinking: "hmm" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]));
		entries.push(toolResult(`r${turn}`));
		entries.push(assistant(`a${turn}-mid`, [{ type: "text", text: "Looking." }]));
		entries.push(assistant(`a${turn}`, [{ type: "text", text }]));
		const path = transcript(dir, "t", entries);
		return runCommand("hook", { step: "stop", input: JSON.stringify({ session_id: session, transcript_path: path, hook_event_name: "Stop", stop_hook_active: false }) }, env);
	};
	return { dir, env, prompt, reply, entries };
}

test("the turn's final reply: only the last assistant text after the turn's prompt, never tool calls, results or thinking", () => {
	const dir = makeHero();
	const path = transcript(dir, "x", [
		user("u1", "first"),
		assistant("a1", [{ type: "text", text: "old answer" }]),
		user("u2", "second"),
		{ type: "user", uuid: "m1", isMeta: true, message: { role: "user", content: "<command-name>/clear</command-name>" } },
		assistant("a2", [{ type: "thinking", thinking: "secret thoughts" }, { type: "tool_use", id: "t", name: "Bash", input: {} }]),
		toolResult("r2"),
		assistant("a3", [{ type: "text", text: "interim" }]),
		assistant("a4", [{ type: "text", text: "final, " }, { type: "tool_use", id: "t2", name: "Read", input: {} }, { type: "text", text: "two blocks" }]),
		toolResult("r3"),
	]);
	assert.deepEqual(finalReply(transcriptEntries(path)), { text: "final, \n\ntwo blocks", uuid: "a4", prompt: "u2" });
	assert.equal(finalReply(transcriptEntries(transcript(dir, "y", [user("u1", "only a prompt")]))), null);
	assert.deepEqual(transcriptEntries(join(dir, "missing.jsonl")), []);
});

test("hook user-prompt and stop log a chat-mode turn: the pilot's message via chat and heard, katy's final reply answering it", async () => {
	const h = await chatHero();
	const p = await h.prompt("what is left on the release?");
	assert.deepEqual([p.recorded, p.printed, p.thread], [true, null, UNSORTED_THREAD]);
	const r = await h.reply("Two dives: the docs and the CI job.");
	assert.deepEqual([r.recorded, r.printed, r.thread], [true, null, UNSORTED_THREAD]);
	const [pilot, katy] = messages(h.dir);
	assert.deepEqual([pilot.from, pilot.text, pilot.via, pilot.user, pilot.thread], ["pilot", "what is left on the release?", "chat", "test-pilot", UNSORTED_THREAD]);
	assert.deepEqual([katy.from, katy.text, katy.via, katy.session, katy.replyTo, katy.thread], ["katy", "Two dives: the docs and the CI job.", "claude-code", "s1", pilot.id, UNSORTED_THREAD]);
	assert.ok(log(h.dir).some((event) => event.kind === "ack" && event.ids.includes(pilot.id)), "stored heard: no wait hands it over");
	const listed = await runCommand("thread", {}, h.env);
	const unsorted = (listed.threads as Line[]).find((thread) => thread.id === UNSORTED_THREAD)!;
	assert.equal(unsorted.title, UNSORTED_TITLE, "served under Chat (unsorted) until katy files it");
	const item = (listed.items as Line[]).find((each) => each.id === pilot.id)!;
	assert.equal(item.status, "answered");
});

test("a replayed hook stores once; another session, hook mode, no claim or malformed input: silent, nothing written", async () => {
	const h = await chatHero();
	await h.prompt("same words");
	h.entries.pop();
	const again = await h.prompt("same words");
	assert.equal(again.recorded, false, "the same prompt at the same point of the transcript: a replay");
	await h.reply("an answer");
	const path = transcript(h.dir, "t", h.entries);
	const replay = await runCommand("hook", { step: "stop", input: JSON.stringify({ session_id: "s1", transcript_path: path }) }, h.env);
	assert.equal(replay.recorded, false);
	assert.equal(messages(h.dir).length, 2);
	// The same words later in the conversation are a new message.
	assert.equal((await h.prompt("same words")).recorded, true);
	const before = log(h.dir).length;
	assert.equal((await h.prompt("from a subagent", "s2")).why, "not-katy");
	assert.equal((await h.reply("subagent text", "s2")).why, "not-katy");
	for (const input of ["{ not json", "", "[]", JSON.stringify({ prompt: "no session" })]) {
		assert.equal((await runCommand("hook", { step: "user-prompt", input }, h.env)).recorded, false, input);
		assert.equal((await runCommand("hook", { step: "stop", input }, h.env)).recorded, false, input);
	}
	assert.equal(log(h.dir).length, before);

	// Hook mode logs through say and ask: the hooks stay out.
	startApp(h.dir);
	await runCommand("mode", { session: "s1", mode: "hook" }, h.env);
	const hooked = log(h.dir).length;
	assert.equal((await h.prompt("in hook mode")).why, "hook-mode");
	assert.equal(log(h.dir).length, hooked);

	// No claim at all.
	const bare = makeHero();
	assert.equal((await runCommand("hook", { step: "user-prompt", input: JSON.stringify({ session_id: "s1", prompt: "hi" }) }, { cwd: bare })).why, "no-claim");
	assert.deepEqual(log(bare), []);
});

test("secrets pasted in a prompt or echoed in a reply are redacted before anything is written", async () => {
	const h = await chatHero();
	mkdirSync(join(h.dir, ".nosedive", "local", "brij"), { recursive: true });
	writeFileSync(join(h.dir, ".nosedive", "local", "brij", "token"), "brijtokenvalue1234\n");
	const pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----";
	await h.prompt(`deploy with ghp_${"a".repeat(36)} and AKIA${"B".repeat(16)}; password=hunter2hunter2 and the brij link http://localhost/?t=abcdefgh123 token brijtokenvalue1234\n${pem}`);
	await h.reply(`Done. I used Authorization: Bearer abc.def.ghi1234 and sk-${"x".repeat(32)} and eyJhbGciOiJI.eyJzdWIiOiIx.c2lnbmF0dXJl, secret: s3cr3tvalue`);
	const text = readFileSync(join(h.dir, ".nosedive", "local", "katy", "log.jsonl"), "utf8");
	for (const leaked of ["ghp_aaaa", "AKIABBBB", "hunter2", "abcdefgh123", "brijtokenvalue1234", "b3BlbnNzaC1rZXktdjEAAAAA", "abc.def.ghi1234", "sk-xxxx", "eyJhbGciOiJI", "s3cr3tvalue"]) {
		assert.ok(!text.includes(leaked), `${leaked} must not reach log.jsonl`);
	}
	assert.match(messages(h.dir)[0]!.text, /deploy with <redacted> and <redacted>; password=<redacted>/);
	assert.equal(redactCredentials("nothing secret here: password policy, a token of thanks"), "nothing secret here: password policy, a token of thanks");
});

test("thread-assign files a turn into a thread or starts one with its feat and effort; the claim's current thread takes the next turn; chat to hook keeps it", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const c = await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const goal = "01a25000-0000-7000-8000-00000000a0a1";
		const root = sh(o.main, "show", "--name-only", "--format=", c.commit).split("\n").find((p) => p.startsWith("efforts/"))!;
		const text = sh(o.main, "show", `HEAD:${root}`);
		commit(o.main, "goals", {
			[root]: `${text.replace("\n---", `\nlinks:\n  - kb/${goal}.md:\n      rel: goals.feat\n---`)}\n`,
			[`kb/${goal}.md`]: `---\nkind: goal\nid: ${goal}\nname: release\n---\n`,
		});
		await switchEffort(o, "main");
		const h = await chatHero(o.main);
		const threads = async () => (await runCommand("thread", {}, h.env)).threads as Line[];

		const one = await h.prompt("what is left on the release?");
		await h.reply("Two dives.");
		const started: Line = await runCommand("thread-assign", { session: "s1", message: one.id, new: true, title: "Release", feat: goal }, h.env);
		assert.deepEqual([started.thread, started.effort, started.feat, started.moved.length], [one.id, "alpha", goal, 2]);
		let listed = await threads();
		assert.ok(!listed.some((thread) => thread.id === UNSORTED_THREAD), "nothing left unsorted: the thread is gone");
		const release = listed.find((thread) => thread.id === one.id)!;
		assert.deepEqual([release.title, release.effort, release.feat], ["Release", "alpha", { id: goal, name: null }]);
		assert.ok(messages(o.main).every((event) => (event.thread ?? event.id) !== "x"));

		// The next prompt lands in the current thread by default.
		const two = await h.prompt("and the CI job?");
		assert.equal(two.thread, one.id);
		await h.reply("Green since Tuesday.");

		// A new topic: katy files it into a new thread with no feat, the current effort's (main).
		const three = await h.prompt("unrelated: tidy the kb");
		await h.reply("Done.");
		const tidy: Line = await runCommand("thread-assign", { session: "s1", message: three.id, new: true, title: "Kb tidy" }, h.env);
		assert.deepEqual([tidy.thread, tidy.effort], [three.id, null]);
		const items = (await runCommand("thread", {}, h.env)).items as Line[];
		const where = (id: string) => items.find((item) => item.id === id)!.thread;
		const replyTo = (id: string) => items.find((item) => item.from === "katy" && item.replyTo === id)!;
		assert.deepEqual([where(one.id), where(two.id), where(three.id)], [one.id, one.id, three.id]);
		assert.deepEqual([replyTo(one.id).thread, replyTo(two.id).thread, replyTo(three.id).thread], [one.id, one.id, three.id], "each reply goes where its message went");

		// Back into the release thread; again is idempotent.
		const back = await runCommand("thread-assign", { session: "s1", message: three.id, thread: one.id }, h.env);
		assert.equal(back.changed, true);
		assert.equal((await runCommand("thread-assign", { session: "s1", message: three.id, thread: one.id }, h.env)).changed, false);
		await assert.rejects(runCommand("thread-assign", { session: "s2", message: three.id, thread: one.id }, h.env), /is katy now, not s2/);
		await assert.rejects(runCommand("thread-assign", { session: "s1", message: three.id, thread: "01a25000-0000-7000-8000-00000000beef" }, h.env), /no such thread/);

		// Chat to hook keeps the threads and the current thread; nothing is re-logged.
		const count = log(o.main).length;
		startApp(o.main);
		const hooked = await runCommand("mode", { session: "s1", mode: "hook" }, h.env);
		assert.equal(hooked.mode, "hook");
		const shown = await runCommand("thread", {}, h.env);
		assert.equal((shown.katy as Line).thread, one.id, "brij opens on the thread the chat was in");
		assert.equal(log(o.main).filter((event) => event.kind === "message").length, messages(o.main).length);
		assert.equal(log(o.main).length, count + 1, "only the mode event");
		listed = shown.threads as Line[];
		assert.deepEqual(listed.find((thread) => thread.id === one.id)!.feat, { id: goal, name: null }, "the feat, its doc on the effort's branch, not checked out");
	} finally {
		t.done();
	}
});

test("the playbook tells chat-mode katy to file each turn before its answer, and the no-hooks fallback; onboard serves it", async () => {
	for (const text of [PLAYBOOK, String((await runCommand("onboard", { session: "s1", harness: "codex" }, { cwd: makeHero() })).playbook)]) {
		assert.match(text, /file the\s+turn before you write it: `katy:thread-assign <session> <message id> --thread <id>`/);
		assert.match(text, /end the turn with your answer: the Stop hook\s+logs your last text as the reply/);
		assert.match(text, /`KATY_SESSION=<session> nosedive katy:tell <text> --pilot <user> --via chat`/);
		assert.match(text, /`katy:say <session> <answer> --reply-to <id>`/);
		assert.match(text, /Chat \(unsorted\)/);
	}
});

test("hook user-prompt skips a prompt that is only the harness's blocks (a task notification, a reminder); any text of the pilot's is logged whole, a pasted block included", async () => {
	const h = await chatHero();
	const notification = "<task-notification>\n<task-id>b1x2</task-id>\n<status>completed</status>\n<summary>Background command \"npm test\" completed (exit code 0)</summary>\n</task-notification>";
	const reminder = "<system-reminder>\nThe task tools haven't been used recently.\n</system-reminder>";
	const before = messages(h.dir).length;
	assert.equal((await h.prompt(notification)).why, "harness-only");
	assert.equal((await h.prompt(`${notification}\n\n${reminder}\n`)).why, "harness-only", "several blocks, nothing else");
	assert.equal(messages(h.dir).length, before, "nothing logged");
	const mixed = await h.prompt(`${reminder}\nship it after the tests pass`);
	assert.equal(mixed.recorded, true);
	assert.equal(messages(h.dir).at(-1)!.text, `${reminder}\nship it after the tests pass`, "mixed text is logged whole, the block untouched");
	const pasted = "why did this show up?\n<task-notification><task-id>x</task-id><status>completed</status></task-notification>";
	assert.equal((await h.prompt(pasted)).recorded, true);
	assert.equal(messages(h.dir).at(-1)!.text, pasted, "a pasted sample is the pilot's");
	// Only the real shapes count as the harness's.
	assert.equal(harnessOnly("<task-notification>just a sample</task-notification>"), false, "no task-id or status: the pilot's");
	assert.equal(harnessOnly("<task-notification><status>done</status></task-notification>"), false, "no task-id");
	assert.equal(harnessOnly("a <system-reminder>y</system-reminder>"), false);
	assert.equal(harnessOnly("<system-reminder>y</system-reminder> b"), false);
	assert.equal(harnessOnly("  <system-reminder>y</system-reminder>\n"), true);
	assert.equal(harnessOnly("<task-notification>sample</task-notification><task-notification><task-id>x</task-id><status>done</status></task-notification>"), false, "each block is checked on its own");
	assert.equal(harnessOnly(""), false);
});
