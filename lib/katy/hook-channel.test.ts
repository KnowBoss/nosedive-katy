import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "./commands.ts";
import { serveRpc } from "./rpc.ts";
import { appToken, makeHero, startApp } from "./test-hero.ts";

/**
 * brij's "Hook mode" table, row by row: the app side drives katy's channel and the agent side reads it (and back), once
 * through `katy:rpc` and once through the CLI (`lib/katy/cli-main.ts`, what `nosedive katy:<command>` runs).
 */
type Reply = { ok: boolean; result: Record<string, any>; code?: string; error?: string };
type Call = (method: string, params?: Record<string, unknown>) => Promise<Reply>;
type Transport = { name: string; open(hero: string): Promise<{ call: Call; close(): Promise<void> }> };

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const cli: Transport = {
	name: "cli",
	async open(hero) {
		const token = appToken(hero);
		const call: Call = async (method, params = {}) => {
			// The app's own process: the token its katy:rpc would issue (appToken), as brij's approve hook passes it.
			const res = spawnSync(process.execPath, [join(repo, "lib", "katy", "cli-main.ts"), method, JSON.stringify(params)], { cwd: hero, encoding: "utf8", env: { ...process.env, NOSEDIVE_HERO: "", KATY_TOKEN: token } });
			const { ok, code, error, status: _status, ...result } = JSON.parse(res.stdout.trim().split("\n").at(-1) ?? "{}");
			assert.equal(res.status, ok ? 0 : 1, "a failure exits 1");
			return { ok, result, ...(code ? { code, error } : {}) };
		};
		return { call, close: async () => undefined };
	},
};

const rpc: Transport = {
	name: "rpc",
	async open(hero) {
		const input = new PassThrough();
		const output = new PassThrough();
		const waiting = new Map<number, (reply: Reply) => void>();
		let buffer = "";
		output.on("data", (chunk: Buffer) => {
			buffer += chunk.toString();
			const parts = buffer.split("\n");
			buffer = parts.pop()!;
			for (const part of parts) {
				if (!part) continue;
				const line = JSON.parse(part);
				if (typeof line.id === "number" && waiting.has(line.id)) {
					waiting.get(line.id)!({ ok: line.ok, result: line.result ?? {}, ...(line.code ? { code: line.code, error: line.error } : {}) });
					waiting.delete(line.id);
				}
			}
		});
		const hold = setInterval(() => undefined, 1_000);
		// The app's own named rpc, as brij runs it: a running app (startApp) writes through it while katy is claimed.
		const done = serveRpc(input, output, { cwd: hero }, { app: "brij" });
		let next = 0;
		const call: Call = (method, params = {}) => new Promise((resolve) => {
			const id = ++next;
			waiting.set(id, resolve);
			input.write(JSON.stringify({ id, method, params }) + "\n");
		});
		return {
			call,
			async close() {
				input.end();
				await done;
				clearInterval(hold);
			},
		};
	},
};

const PILOT = { pilot: "test-pilot", via: "brij" };

/** A hero with brij up and katy (s1) connected in hook mode. */
async function hooked(transport: Transport) {
	const hero = makeHero();
	startApp(hero);
	const { call, close } = await transport.open(hero);
	const connected = await call("connect", { session: "s1", harness: "codex", mode: "hook" });
	assert.equal(connected.ok, true, connected.error);
	// Codex is a setup katy hasn't been tested on: the pilot said yes, as at the start, so the app's hire, fire and switch go.
	const yes = await call("setup", { session: "s1", confirm: true });
	assert.equal(yes.ok, true, yes.error);
	/** A wait; `peek` is `--no-ack`: it hands items over and leaves them delivered, not heard. */
	const wait = async (peek = false) => {
		const reply = await call("wait", { session: "s1", timeout: 1, ...(peek ? { "no-ack": true } : {}) });
		assert.equal(reply.ok, true, reply.error);
		return reply.result.inbound as Record<string, any>[];
	};
	const ok = async (method: string, params: Record<string, unknown> = {}) => {
		const reply = await call(method, params);
		assert.equal(reply.ok, true, `${method}: ${reply.error}`);
		return reply.result;
	};
	return { hero, call, close, wait, ok };
}

type Row = { row: string; run(t: Awaited<ReturnType<typeof hooked>>): Promise<void> };

const ROWS: Row[] = [
	{
		row: "katy:status names the running brij and its link",
		async run({ ok }) {
			const status = await ok("status");
			assert.equal(status.apps[0].name, "brij");
			assert.equal(status.apps[0].url, "http://127.0.0.1:47123/");
			assert.equal(status.katy.mode, "hook");
		},
	},
	{
		row: "a message, with its thread, reaches wait",
		async run({ ok, wait }) {
			const first = await ok("tell", { text: "start my day", ...PILOT });
			const reply = await ok("tell", { text: "and the PR", thread: first.thread, ...PILOT });
			const got = await wait();
			assert.deepEqual(got.map((item) => [item.kind, item.text, item.thread ?? null]), [["message", "start my day", null], ["message", "and the PR", first.thread]]);
			assert.equal(got[1]!.id, reply.id);
		},
	},
	{
		row: "images reach wait as absolute paths",
		async run({ hero, ok, wait, call }) {
			const images = join(hero, ".nosedive", "local", "katy", "images");
			mkdirSync(images, { recursive: true });
			writeFileSync(join(images, "shot-1.png"), "png");
			await ok("tell", { text: "look", images: ["shot-1.png"], ...PILOT });
			const [got] = await wait();
			assert.deepEqual(got!.images, [join(images, "shot-1.png")]);
			assert.equal((await call("tell", { text: "x", images: ["../etc.png"], ...PILOT })).code, "invalid");
			assert.equal((await call("tell", { text: "x", images: ["gone.png"], ...PILOT })).code, "missing");
		},
	},
	{
		row: "an item delivered and never acked comes again, redelivered, after a reconnect",
		async run({ ok, wait }) {
			const told = await ok("tell", { text: "did you see this?", ...PILOT });
			assert.equal((await wait(true))[0]!.redelivered, undefined);
			assert.deepEqual(await wait(true), [], "not again on the same connection");
			await ok("connect", { session: "s1", harness: "codex", mode: "hook" });
			const again = await wait(true);
			assert.deepEqual(again.map((item) => [item.id, item.redelivered]), [[told.id, true]]);
			await ok("ack", { session: "s1", ids: [told.id] });
			await ok("connect", { session: "s1", harness: "codex", mode: "hook" });
			assert.deepEqual(await wait(), [], "acked: never again");
		},
	},
	{
		row: "an answer reaches wait, and word checks it",
		async run({ ok, wait, call }) {
			const asked = await ok("ask", { session: "s1", question: "Ship it?", options: ["Yes", "No"] });
			assert.equal((await call("word", { option: asked.options[0].id })).code, "no-word");
			await ok("answer", { question: asked.id, option: asked.options[0].id, ...PILOT });
			const [got] = await wait();
			assert.deepEqual([got!.kind, got!.label, got!.questionText, got!.thread], ["answer", "Yes", "Ship it?", asked.id]);
			assert.equal((await ok("word", { option: asked.options[0].id })).word.label, "Yes");
			const thread = await ok("thread");
			const question = thread.items.find((item: { id: string }) => item.id === asked.id);
			assert.deepEqual([question.answer, typeof question.answeredAt], [asked.options[0].id, "string"]);
		},
	},
	{
		row: "say --reply-to answers the pilot's pick in the question's thread and marks it heard (brij showed it \"sent, not heard yet\" under katy's reply)",
		async run({ ok, wait }) {
			const asked = await ok("ask", { session: "s1", question: "Merge #30?", options: ["Merge", "Hold"] });
			const picked = await ok("answer", { question: asked.id, option: asked.options[0].id, ...PILOT });
			const [got] = await wait();
			assert.equal(got!.kind, "answer");
			const said = await ok("say", { session: "s1", text: "Merged.", "reply-to": got!.id });
			assert.equal(said.thread, asked.id, "in the question's thread");
			const items = (await ok("thread")).items as Record<string, any>[];
			assert.equal(items.find((item) => item.id === (picked.id ?? got!.id))!.status, "heard");
			assert.equal(items.find((item) => item.id === said.id)!.replyTo, got!.id);
			assert.deepEqual(await wait(), [], "heard: not handed over again");
		},
	},
	{
		row: "a /katy: command reaches wait with its instruction",
		async run({ ok, wait }) {
			await ok("tell", { text: "/katy:standup", command: "standup", instruction: "Give the standup summary", ...PILOT });
			const [got] = await wait();
			assert.deepEqual(got!.command, { name: "standup", instruction: "Give the standup summary" });
		},
	},
	{
		row: "ack marks items heard; say --reply-to implies it and answers in the message's thread",
		async run({ ok, wait }) {
			const a = await ok("tell", { text: "one", ...PILOT });
			const b = await ok("tell", { text: "two", ...PILOT });
			await wait();
			assert.deepEqual(await ok("ack", { session: "s1", ids: [a.id, "nope"] }), { heard: [a.id], unknown: ["nope"] });
			const said = await ok("say", { session: "s1", text: "on it", "reply-to": b.id });
			assert.equal(said.thread, b.id);
			const items = (await ok("thread")).items as Record<string, any>[];
			assert.deepEqual(items.filter((item) => item.from === "pilot").map((item) => item.status), ["heard", "answered"]);
			assert.equal(items.find((item) => item.id === said.id)!.replyTo, b.id);
		},
	},
	{
		row: "say --reply-to answers an app's request (find-work, a close request) in its thread and acks it",
		async run({ ok, wait, call }) {
			const asked = await ok("find-work", { agent: "ada-stone", category: "tidy", ...PILOT });
			const [request] = await wait();
			const said = await ok("say", { session: "s1", text: "on it", "reply-to": request!.id });
			assert.equal(said.thread, asked.thread, "in the request's thread");
			const told = await ok("tell", { text: "done?", ...PILOT });
			await wait();
			await ok("close-request", { thread: told.thread, ...PILOT });
			const [close] = await wait();
			assert.deepEqual([close!.kind, close!.action], ["request", "close"]);
			const why = await ok("say", { session: "s1", text: "not yet: one check left", "reply-to": close!.id });
			assert.equal(why.thread, told.thread);
			const { items, threads } = await ok("thread");
			const status = (id: string) => (items as Record<string, any>[]).find((item) => item.id === id)!.status;
			assert.deepEqual([status(request!.id), status(close!.id)], ["heard", "heard"], "acked: not handed over again");
			assert.equal((items as Record<string, any>[]).find((item) => item.id === said.id)!.replyTo, request!.id);
			assert.equal((threads as Record<string, any>[]).find((one) => one.id === told.thread)!.checking, false);
			assert.deepEqual(await wait(), []);
			const gone = await call("say", { session: "s1", text: "?", "reply-to": "01a25c1f-0000-7000-8000-000000000000" });
			assert.equal(gone.code, "missing");
			assert.match(gone.error ?? "", /--thread <thread id> alone/, "the refusal says how to retry");
			// A reply to the request in one thread, sent with --thread naming another: refused, nothing written.
			const before = (await ok("thread")).items.length;
			const mixed = await call("say", { session: "s1", text: "on it", "reply-to": request!.id, thread: told.thread });
			assert.equal(mixed.code, "thread-mismatch");
			assert.equal((await ok("thread")).items.length, before);
			assert.equal((await ok("say", { session: "s1", text: "on it, still", "reply-to": request!.id, thread: asked.thread })).thread, asked.thread, "the same thread is fine");
		},
	},
	{
		row: "say --thread answers in a thread; say --title starts one",
		async run({ ok }) {
			const told = await ok("tell", { text: "hi", ...PILOT });
			const inThread = await ok("say", { session: "s1", text: "hello", thread: told.thread });
			assert.equal(inThread.thread, told.thread);
			const note = await ok("say", { session: "s1", text: "Nightly build is green.", title: "Nightly" });
			assert.equal(note.thread, note.id);
			const threads = (await ok("thread")).threads as Record<string, any>[];
			assert.equal(threads.find((thread) => thread.id === note.id)!.title, "Nightly");
		},
	},
	{
		row: "ask --hint --recommended carries hints and the recommended option, and marks the thread New until seen",
		async run({ ok, call }) {
			const asked = await ok("ask", { session: "s1", question: "Which?", options: ["A", "B"], hint: ["A=the safe one", "B=the fast one"], recommended: "A" });
			assert.deepEqual(asked.options.map((option: { label: string; hint: string }) => [option.label, option.hint]), [["A", "the safe one"], ["B", "the fast one"]]);
			assert.equal(asked.recommended, asked.options[0].id);
			const thread = () => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === asked.thread));
			assert.equal((await thread()).new, true);
			await ok("seen", { thread: asked.thread, ...PILOT });
			assert.equal((await thread()).new, false);
			assert.equal((await call("ask", { session: "s1", question: "?", options: ["A"], recommended: "Z" })).code, "invalid");
			assert.equal((await call("ask", { session: "s1", question: "?", options: ["A"], hint: ["Z=no"] })).code, "invalid");
		},
	},
	{
		row: "a closed thread's question reopens it",
		async run({ ok }) {
			const told = await ok("tell", { text: "topic", ...PILOT });
			await ok("close", { session: "s1", thread: told.thread });
			await ok("ask", { session: "s1", question: "One more thing?", options: ["Yes"], thread: told.thread });
			const thread = (await ok("thread")).threads.find((one: { id: string }) => one.id === told.thread);
			assert.deepEqual([thread.state, thread.new], ["open", true]);
		},
	},
	{
		row: "propose puts katy's proposal in a find-work thread",
		async run({ ok, wait, call }) {
			const asked = await ok("find-work", { agent: "ada-stone", category: "tidy", ...PILOT });
			const [request] = await wait();
			const proposed = await ok("propose", { session: "s1", text: "Fix the flaky test", thread: asked.thread });
			const item = (await ok("thread")).items.find((one: { id: string }) => one.id === proposed.id);
			assert.deepEqual([item.proposal, item.thread], [true, asked.thread]);
			// --reply-to the find-work request lands in its thread too.
			const replied = await ok("propose", { session: "s1", text: "Or drop the dead helpers", "reply-to": request!.id });
			assert.equal(replied.thread, asked.thread);
			assert.equal((await call("propose", { session: "s1", text: "x" })).code, "invalid", "no thread at all");
		},
	},
	{
		row: "propose refuses a thread that isn't a find-work thread, pointing to ask",
		async run({ ok, call }) {
			const told = await ok("tell", { text: "find me something", ...PILOT });
			const before = (await ok("thread")).items.length;
			for (const where of [{ thread: told.thread }, { "reply-to": told.id }]) {
				const refused = await call("propose", { session: "s1", text: "Fix the flaky test", ...where });
				assert.deepEqual([refused.code, /katy:ask/.test(refused.error ?? "")], ["not-find-work", true]);
			}
			assert.equal((await ok("thread")).items.length, before, "nothing said");
			const said = await ok("say", { session: "s1", text: "A thread of katy's own" });
			assert.equal((await call("propose", { session: "s1", text: "x", thread: said.thread })).code, "not-find-work");
			assert.equal((await call("proposal-approve", { thread: told.thread, ...PILOT })).code, "missing");
		},
	},
	{
		row: "withdraw before delivery: katy never sees it; after: retract; once heard: read",
		async run({ ok, wait, call }) {
			const a = await ok("tell", { text: "oops", ...PILOT });
			assert.equal((await ok("withdraw", { id: a.id })).retracted, false);
			assert.deepEqual(await wait(), []);
			const b = await ok("tell", { text: "hmm", ...PILOT });
			await wait(true);
			assert.equal((await ok("withdraw", { id: b.id })).retracted, true);
			const [retract] = await wait();
			assert.deepEqual([retract!.kind, retract!.message], ["retract", b.id]);
			const c = await ok("tell", { text: "keep", ...PILOT });
			await wait();
			assert.equal((await call("withdraw", { id: c.id })).code, "read");
			const statuses = (await ok("thread")).items.filter((item: { from?: string }) => item.from === "pilot").map((item: { status: string }) => item.status);
			assert.deepEqual(statuses, ["withdrawn", "retracted", "heard"]);
		},
	},
	{
		row: "the pilot's close, reopen and delete reach wait as thread items",
		async run({ ok, wait, call }) {
			const told = await ok("tell", { text: "topic", ...PILOT });
			await wait();
			assert.equal((await call("delete", { thread: told.thread, ...PILOT })).code, "invalid", "only a closed thread is deleted");
			assert.equal((await call("reopen", { thread: told.thread, ...PILOT })).code, "invalid", "only a closed thread reopens");
			await ok("close", { thread: told.thread, ...PILOT });
			await ok("reopen", { thread: told.thread, ...PILOT });
			assert.deepEqual((await wait()).map((item) => [item.kind, item.thread, item.action]), [["thread", told.thread, "closed"], ["thread", told.thread, "reopened"]]);
			await ok("close", { thread: told.thread, ...PILOT });
			await ok("delete", { thread: told.thread, ...PILOT });
			// The tombstone stands for everything the thread held, a close katy had not heard yet included.
			assert.deepEqual((await wait()).map((item) => [item.kind, item.thread, item.action]), [["thread", told.thread, "deleted"]]);
		},
	},
	{
		row: "asked to close, katy says its finding first: a bare close is refused (no-finding); say --reply-to the request, then close",
		async run({ ok, wait, call }) {
			const told = await ok("tell", { text: "is the land done?", ...PILOT });
			await wait();
			await ok("close-request", { thread: told.thread, ...PILOT });
			const [request] = await wait();
			const bare = await call("close", { session: "s1", thread: told.thread });
			assert.equal(bare.code, "no-finding");
			assert.match(bare.error ?? "", new RegExp(`say your finding in it first \\(katy:say --reply-to ${request!.id}\\)`));
			assert.equal((await ok("thread")).threads.find((one: { id: string }) => one.id === told.thread).state, "open", "nothing written");
			const said = await ok("say", { session: "s1", text: "Done: landed as 0fd611, CI green.", "reply-to": request!.id });
			const closed = await ok("close", { session: "s1", thread: told.thread });
			const { items, threads } = await ok("thread");
			const list = items as Record<string, any>[];
			assert.ok(list.findIndex((item) => item.id === said.id) < list.findIndex((item) => item.id === closed.id), "the finding, then the close");
			assert.equal(list.find((item) => item.id === request!.id)!.status, "heard");
			assert.equal((threads as Record<string, any>[]).find((one) => one.id === told.thread)!.state, "resolved");
			// Reopened and asked again: asked anew, the earlier finding doesn't count.
			await ok("reopen", { thread: told.thread, ...PILOT });
			await ok("close-request", { thread: told.thread, ...PILOT });
			await wait();
			assert.equal((await call("close", { session: "s1", thread: told.thread })).code, "no-finding");
			await ok("say", { session: "s1", text: "Still done.", thread: told.thread });
			await ok("close", { session: "s1", thread: told.thread });
		},
	},
	{
		row: "katy:close closes a thread; katy hears nothing back",
		async run({ ok, wait }) {
			const told = await ok("tell", { text: "done?", ...PILOT });
			await wait();
			await ok("close", { session: "s1", thread: told.thread });
			const thread = (await ok("thread")).threads.find((one: { id: string }) => one.id === told.thread);
			assert.equal(thread.state, "resolved");
			assert.deepEqual(await wait(), []);
		},
	},
	{
		row: "a close request reaches wait; katy's reply in the thread clears checking; asking again is idempotent",
		async run({ ok, wait }) {
			const told = await ok("tell", { text: "topic", ...PILOT });
			await wait();
			const asked = await ok("close-request", { thread: told.thread, ...PILOT });
			assert.equal((await ok("close-request", { thread: told.thread, ...PILOT })).already, true);
			const checking = () => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === told.thread).checking);
			assert.equal(await checking(), true);
			const got = await wait();
			assert.deepEqual(got.map((item) => [item.kind, item.action, item.thread, item.id]), [["request", "close", told.thread, asked.id]]);
			await ok("say", { session: "s1", text: "Not yet: the PR is open.", thread: told.thread });
			assert.equal(await checking(), false);
		},
	},
	{
		row: "help on katy's question reaches wait with its text, options, recommendation and the thread's history; explaining until katy says something there; idempotent until then",
		async run({ ok, wait, call }) {
			const told = await ok("tell", { text: "should we land 46dae7?", ...PILOT });
			await wait();
			const asked = await ok("ask", { session: "s1", question: "Land 46dae7 now?", options: ["Land", "Wait"], thread: told.thread, recommended: "Wait" });
			const help = await ok("help-request", { thread: told.thread, message: asked.id, ...PILOT });
			assert.equal(help.about, "question");
			assert.equal((await ok("help-request", { thread: told.thread, message: asked.id, ...PILOT })).already, true, "a second click asks nothing more");
			const explaining = () => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === told.thread).asked === "help");
			assert.equal(await explaining(), true);
			const [got, ...rest] = await wait();
			assert.equal(rest.length, 0);
			assert.deepEqual([got!.kind, got!.action, got!.id, got!.thread, got!.message, got!.about, got!.text, got!.open, got!.recommended], ["request", "help", help.id, told.thread, asked.id, "question", "Land 46dae7 now?", true, "Wait"]);
			assert.deepEqual(got!.options.map((option: { label: string }) => option.label), ["Land", "Wait"]);
			assert.deepEqual(got!.history.map((line: { from: string; text: string }) => [line.from, line.text]), [["pilot", "should we land 46dae7?"], ["katy", "Land 46dae7 now? [Land | Wait]"]]);
			await ok("say", { session: "s1", text: "This asks whether to land now. Wait is safe: nothing changes.", "reply-to": help.id });
			assert.equal(await explaining(), false, "katy's reply settles it");
			assert.equal(((await ok("thread")).items as Record<string, any>[]).find((item) => item.id === help.id)!.status, "heard");
			// Asked again after katy's answer: a new request; the thread itself, with no message.
			const again = await ok("help-request", { thread: told.thread, ...PILOT });
			assert.notEqual(again.id, help.id);
			assert.equal(again.about, "thread");
			const [thread] = await wait();
			assert.deepEqual([thread!.about, thread!.message, thread!.text], ["thread", undefined, undefined]);
			// Refusals: a message of another thread, one that isn't there, and a thread that isn't.
			const other = await ok("tell", { text: "another topic", ...PILOT });
			assert.equal((await call("help-request", { thread: told.thread, message: other.id, ...PILOT })).code, "thread-mismatch");
			assert.equal((await call("help-request", { thread: told.thread, message: "01a26084-0000-7000-8000-000000000000", ...PILOT })).code, "missing");
			assert.equal((await call("help-request", { thread: "01a26084-0000-7000-8000-000000000001", ...PILOT })).code, "missing");
		},
	},
	{
		row: "the quick actions: status, proceed (the recommendation, answered via action), snooze, close and drop reach wait as requests with the thread's history; asked until katy says something there",
		async run({ ok, wait, call }) {
			const told = await ok("tell", { text: "should we land 46dae7?", ...PILOT });
			await wait();
			const thread = () => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === told.thread));
			// Where's this at?
			const status = await ok("thread-request", { thread: told.thread, kind: "status", ...PILOT });
			assert.equal((await ok("thread-request", { thread: told.thread, kind: "status", ...PILOT })).already, true);
			assert.equal((await thread()).asked, "status");
			const [s1] = await wait();
			assert.deepEqual([s1!.action, s1!.id, s1!.about, s1!.history.map((line: { text: string }) => line.text)], ["status", status.id, "thread", ["should we land 46dae7?"]]);
			await ok("say", { session: "s1", text: "CI is green; it waits on your word.", "reply-to": status.id });
			assert.equal((await thread()).asked, null);
			// Go with your recommendation: refused with no open question; else the pilot's answer, via action, and katy hears the request.
			assert.equal((await call("thread-request", { thread: told.thread, kind: "proceed", ...PILOT })).code, "nothing-to-proceed");
			const asked = await ok("ask", { session: "s1", question: "Land 46dae7 now?", options: ["Land", "Wait"], thread: told.thread, recommended: "Wait" });
			assert.equal((await call("thread-request", { thread: told.thread, kind: "proceed", message: told.thread, ...PILOT })).code, "stale", "not the question the pilot saw");
			const go = await ok("thread-request", { thread: told.thread, kind: "proceed", message: asked.id, ...PILOT });
			assert.equal(go.label, "Wait");
			const items = (await ok("thread")).items as Record<string, any>[];
			assert.equal(items.find((item) => item.id === asked.id)!.answer, go.option, "the button reads picked");
			assert.deepEqual([items.find((item) => item.id === go.answer)!.via, items.find((item) => item.id === go.answer)!.from], ["action", go.id]);
			assert.equal((await ok("word", { option: go.option })).word.via, "action");
			const [p1] = await wait();
			assert.deepEqual([p1!.action, p1!.question, p1!.option, p1!.label], ["proceed", asked.id, go.option, "Wait"], "the request alone: katy's own record of the answer isn't handed over");
			await ok("say", { session: "s1", text: "Going with Wait: rebasing first.", "reply-to": go.id });
			// Snooze: an ISO time ahead, at most 30 days; the pilot's next word there wakes it.
			assert.equal((await call("thread-request", { thread: told.thread, kind: "snooze", until: "2000-01-01T00:00:00Z", ...PILOT })).code, "invalid");
			const until = new Date(Date.now() + 3_600_000).toISOString();
			await ok("thread-request", { thread: told.thread, kind: "snooze", until, ...PILOT });
			assert.equal((await thread()).snoozed, until);
			const [z1] = await wait();
			assert.deepEqual([z1!.action, z1!.until], ["snooze", until]);
			await ok("tell", { text: "actually, one thing", thread: told.thread, ...PILOT });
			assert.equal((await thread()).snoozed, null, "the pilot's word wakes it");
			await wait();
			// Close is the close request; drop waits for katy's word.
			await ok("thread-request", { thread: told.thread, kind: "close", ...PILOT });
			assert.equal((await thread()).checking, true);
			await ok("say", { session: "s1", text: "Not done: the land is pending.", thread: told.thread });
			await ok("thread-request", { thread: told.thread, kind: "drop", ...PILOT });
			assert.equal((await thread()).asked, "drop");
			const closing = await wait();
			assert.deepEqual(closing.map((item) => item.action), ["close", "drop"]);
			assert.ok(closing[0]!.history.length > 0, "Wrap up carries the thread's history too");
			// A snooze that runs out wakes the thread: katy's wait gets a wake, and snoozed clears.
			await ok("say", { session: "s1", text: "Dropping: packed its dive.", thread: told.thread });
			const soon = new Date(Date.now() + 1_500).toISOString();
			await ok("thread-request", { thread: told.thread, kind: "snooze", until: soon, ...PILOT });
			const woke: Record<string, any>[] = [];
			for (let i = 0; i < 10 && !woke.some((item) => item.action === "wake"); i++) woke.push(...await wait());
			assert.deepEqual(woke.filter((item) => item.action === "wake").map((item) => [item.thread, item.until]), [[told.thread, soon]]);
			assert.equal((await thread()).snoozed, null);
			assert.equal((await call("thread-request", { thread: told.thread, kind: "nap", ...PILOT })).code, "invalid");
		},
	},
	{
		row: "parked: the pilot or katy parks a thread (parked, parkedAt, parkedBy), idempotent and unheard; katy's plain word keeps it parked; the pilot's word, a quick action, katy's question or a close unparks it",
		async run({ ok, wait, call }) {
			const told = await ok("tell", { text: "an idea for later: dark mode", ...PILOT });
			await wait();
			const thread = () => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === told.thread));
			const before = (await thread()).updatedAt;
			const parked = await ok("park", { thread: told.thread, ...PILOT });
			assert.deepEqual([parked.parked, parked.changed], [true, true]);
			const shown = await thread();
			assert.deepEqual([shown.parked, shown.parkedAt, shown.parkedBy, shown.updatedAt], [true, parked.at, "pilot", before], "parking is not activity");
			assert.deepEqual([(await ok("park", { thread: told.thread, ...PILOT })).changed, (await ok("park", { thread: told.thread, ...PILOT })).at], [false, parked.at]);
			await ok("say", { session: "s1", text: "Kept for later.", thread: told.thread });
			assert.equal((await thread()).parked, true, "katy's plain word keeps it parked, as it keeps a snooze");
			assert.deepEqual(await wait(), [], "a park is the thread's state, not a request for katy");
			// The pilot's word unparks it.
			await ok("tell", { text: "let's do it now", thread: told.thread, ...PILOT });
			const live = await thread();
			assert.deepEqual([live.parked, live.parkedAt, live.parkedBy], [undefined, undefined, undefined]);
			await wait();
			// Katy parks it; its question there unparks it.
			assert.equal((await ok("park", { session: "s1", thread: told.thread })).changed, true);
			assert.equal((await thread()).parkedBy, "katy");
			await ok("ask", { session: "s1", question: "Which theme first?", options: ["Dark", "High contrast"], thread: told.thread });
			assert.equal((await thread()).parked, undefined, "a question waits on the pilot");
			// A quick action unparks it; so does unpark.
			await ok("park", { thread: told.thread, ...PILOT });
			await ok("thread-request", { thread: told.thread, kind: "status", ...PILOT });
			assert.equal((await thread()).parked, undefined, "Where's this at? is the pilot's activity");
			await wait();
			await ok("park", { session: "s1", thread: told.thread });
			const unparked = await ok("unpark", { thread: told.thread, ...PILOT });
			assert.deepEqual([unparked.parked, unparked.changed, (await thread()).parked], [false, true, undefined]);
			assert.equal((await ok("unpark", { session: "s1", thread: told.thread })).changed, false);
			// A close unparks it, and a closed thread doesn't park.
			await ok("park", { thread: told.thread, ...PILOT });
			await ok("say", { session: "s1", text: "Done: dark mode shipped.", thread: told.thread });
			await ok("close", { session: "s1", thread: told.thread });
			assert.deepEqual([(await thread()).state, (await thread()).parked], ["resolved", undefined]);
			assert.equal((await call("park", { thread: told.thread, ...PILOT })).code, "invalid");
			assert.equal((await call("park", { thread: "01a26084-0000-7000-8000-000000000001", ...PILOT })).code, "missing");
			assert.equal((await call("park", { session: "s2", thread: told.thread })).code, "taken-over");
		},
	},
	{
		row: "thread-title: the pilot retitles any thread, katy's too, and katy retitles one; idempotent, unheard, not activity; the thread lists the new title, not derived; a delete takes the title with it",
		async run({ ok, wait, call }) {
			const said = await ok("say", { session: "s1", text: "Something came up with the build. More below." });
			const thread = () => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === said.thread));
			assert.deepEqual([(await thread()).titleDerived, (await thread()).titledBy], [true, undefined]);
			const before = (await thread()).updatedAt;
			// katy titles it, and may refine its own title (katy-rpc 1.28.2: titledBy says whose it is).
			assert.equal((await ok("thread-title", { session: "s1", thread: said.thread, title: "Build trouble" })).changed, true);
			assert.deepEqual([(await thread()).title, (await thread()).titledBy, (await thread()).titleDerived], ["Build trouble", "katy", undefined]);
			assert.equal((await ok("thread-title", { session: "s1", thread: said.thread, title: "CI build trouble" })).changed, true);
			const renamed = await ok("thread-title", { thread: said.thread, title: "CI cache misses", ...PILOT });
			assert.deepEqual([renamed.title, renamed.changed], ["CI cache misses", true]);
			const shown = await thread();
			assert.deepEqual([shown.title, shown.titleDerived, shown.titledBy, shown.updatedAt], ["CI cache misses", undefined, "pilot", before], "the pilot's title, not derived; not activity");
			assert.equal((await ok("thread-title", { thread: said.thread, title: "CI cache misses", ...PILOT })).changed, false);
			assert.deepEqual(await wait(), [], "a retitle is not a request for katy");
			// The pilot's title is theirs: katy's retitle is refused, even to the same text; the pilot may rename it again.
			const refused = await call("thread-title", { session: "s1", thread: said.thread, title: "CI cache misses on main" });
			assert.equal(refused.code, "pilot-titled");
			assert.match(refused.error ?? "", /The pilot titled this thread "CI cache misses"/);
			assert.equal((await call("thread-title", { session: "s1", thread: said.thread, title: "CI cache misses" })).code, "pilot-titled");
			assert.equal((await thread()).title, "CI cache misses");
			assert.equal((await ok("thread-title", { thread: said.thread, title: "CI cache misses on main", ...PILOT })).changed, true);
			assert.deepEqual([(await thread()).title, (await thread()).titledBy], ["CI cache misses on main", "pilot"]);
			// katy's say --title still only starts a thread, and points at thread-title.
			assert.match((await call("say", { session: "s1", text: "x", thread: said.thread, title: "Y" })).error ?? "", /katy:thread-title/);
			assert.equal((await call("thread-title", { thread: said.thread, title: "", ...PILOT })).code, "invalid");
			assert.equal((await call("thread-title", { session: "s2", thread: said.thread, title: "Z" })).code, "taken-over");
			await ok("close", { thread: said.thread, ...PILOT });
			await ok("delete", { thread: said.thread, ...PILOT });
			assert.equal((await thread()).title, undefined, "a deleted thread keeps no title");
			assert.equal((await call("thread-title", { thread: said.thread, title: "Back", ...PILOT })).code, "invalid");
		},
	},
	{
		row: "a title the pilot set stays theirs: saving katy's own text makes it the pilot's, and a titled thread-assign files the messages but keeps the pilot's title (katy-rpc 1.28.2)",
		async run({ ok, wait, call }) {
			// The pilot saves the very title katy gave: it is theirs from then on.
			const said = await ok("say", { session: "s1", text: "The nightly build broke." });
			const shown = (id: string) => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === id));
			await ok("thread-title", { session: "s1", thread: said.thread, title: "Nightly build" });
			const kept = await ok("thread-title", { thread: said.thread, title: "Nightly build", ...PILOT });
			assert.deepEqual([kept.changed, (await shown(said.thread)).titledBy], [true, "pilot"], "the pilot's save of katy's text is a change of owner");
			assert.equal((await ok("thread-title", { thread: said.thread, title: "Nightly build", ...PILOT })).changed, false, "and idempotent after");
			assert.equal((await call("thread-title", { session: "s1", thread: said.thread, title: "Nightly CI" })).code, "pilot-titled");
			// A thread the pilot started and renamed: katy's titled assign files the message into it, and the title stays.
			const told = await ok("tell", { text: "why is the build red", ...PILOT });
			await wait();
			await ok("thread-title", { thread: told.thread, title: "Red build", ...PILOT });
			const filed = await ok("thread-assign", { session: "s1", message: told.id, new: true, title: "Build failure" });
			assert.equal(filed.title, "Red build", "the assign answers with the title the thread keeps");
			assert.deepEqual([(await shown(told.thread)).title, (await shown(told.thread)).titledBy], ["Red build", "pilot"]);
			assert.equal((await ok("thread-assign", { session: "s1", message: told.id, new: true, title: "Build failure" })).changed, false, "nothing to write again");
			assert.equal((await call("thread-title", { session: "s1", thread: told.thread, title: "Build failure" })).code, "pilot-titled");
		},
	},
	{
		row: "a closed thread takes Help and Where's this at? and stays closed; katy answers in it; the other quick actions ask to reopen it first",
		async run({ ok, wait, call }) {
			const told = await ok("tell", { text: "ship the header", ...PILOT });
			await wait();
			await ok("say", { session: "s1", text: "Shipped in #22.", thread: told.thread });
			await ok("close", { session: "s1", thread: told.thread });
			const state = () => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === told.thread));
			const help = await ok("help-request", { thread: told.thread, ...PILOT });
			const status = await ok("thread-request", { thread: told.thread, kind: "status", ...PILOT });
			assert.deepEqual([(await state()).state, (await state()).asked], ["resolved", "status"], "still closed");
			assert.deepEqual((await wait()).map((item) => [item.action, item.id]), [["help", help.id], ["status", status.id]]);
			await ok("say", { session: "s1", text: "This shipped the header in #22; nothing is left to do.", "reply-to": status.id });
			assert.deepEqual([(await state()).state, (await state()).asked], ["resolved", null], "katy's answer leaves it closed");
			for (const kind of ["proceed", "drop", "snooze"]) assert.equal((await call("thread-request", { thread: told.thread, kind, until: new Date(Date.now() + 60_000).toISOString(), ...PILOT })).code, "closed", kind);
		},
	},
	{
		row: "the pilot's ✓: carry-on, katy's plan and a hold reach wait; in a second thread the go comes on katy's clock, closes it, and a late hold is too-late",
		async run({ hero, ok, wait, call }) {
			const told = await ok("tell", { text: "tidy the release notes", ...PILOT });
			await wait();
			const state = (id: string) => ok("thread").then(({ threads }) => threads.find((one: { id: string }) => one.id === id));
			const ack = await ok("thread-request", { thread: told.thread, kind: "carry-on", ...PILOT });
			assert.deepEqual([(await state(told.thread)).carried.state, (await state(told.thread)).asked], ["planning", "carry-on"]);
			assert.equal((await call("thread-request", { thread: told.thread, kind: "carry-on", ...PILOT })).code, "already");
			const [c1] = await wait();
			assert.deepEqual([c1!.action, c1!.id, c1!.history.map((line: { text: string }) => line.text)], ["carry-on", ack.id, ["tidy the release notes"]]);
			const plan = await ok("say", { session: "s1", text: "1. Fix NOTES.md typos\n2. I'll ask you before I push", "reply-to": ack.id, plan: true });
			assert.equal(plan.plan.request, ack.id);
			assert.ok(Date.parse(plan.plan.holdUntil) > Date.now() + 60_000, "a two-minute window");
			assert.equal((await state(told.thread)).carried.state, "holding");
			await ok("thread-request", { thread: told.thread, kind: "hold", ...PILOT });
			const [h1] = await wait();
			assert.deepEqual([h1!.action, h1!.request, h1!.plan], ["hold", ack.id, "1. Fix NOTES.md typos\n2. I'll ask you before I push"]);
			assert.deepEqual([(await state(told.thread)).state, (await state(told.thread)).carried.state], ["open", "held"]);

			// A second thread: its window runs out (moved into the past here, as katy's clock would reach it).
			const other = await ok("tell", { text: "close the stale PRs", ...PILOT });
			await wait();
			const ack2 = await ok("thread-request", { thread: other.thread, kind: "carry-on", ...PILOT });
			await wait();
			const plan2 = await ok("say", { session: "s1", text: "Close #12 and #14 as drafts", "reply-to": ack2.id, plan: true });
			const log = join(hero, ".nosedive", "local", "katy", "log.jsonl");
			writeFileSync(log, readFileSync(log, "utf8").replace(plan2.plan.holdUntil, new Date(Date.now() - 1_000).toISOString()));
			const [g1] = await wait();
			assert.deepEqual([g1!.action, g1!.thread, g1!.request, g1!.plan, g1!.planMessage], ["go", other.thread, ack2.id, "Close #12 and #14 as drafts", plan2.id]);
			assert.deepEqual([(await state(other.thread)).state, (await state(other.thread)).carried.state], ["resolved", "going"]);
			const late = await call("thread-request", { thread: other.thread, kind: "hold", ...PILOT });
			assert.equal(late.code, "too-late");
			await ok("say", { session: "s1", text: "Closed #12 and #14 as drafts; nothing else ran.", "reply-to": g1!.id });
			assert.deepEqual([(await state(other.thread)).state, (await state(other.thread)).carried, (await state(other.thread)).new], ["resolved", null, false]);
			assert.equal((await call("thread-request", { thread: other.thread, kind: "carry-on", ...PILOT })).code, "closed");
		},
	},
	{
		row: "settle: katy marks its question answered from the pilot's typed word (via text, linked), only as katy's session, from a later pilot message in that thread; the pilot can undo it and pick again",
		async run({ hero, ok, wait, call }) {
			// katy's own session, as its CLI runs with KATY_SESSION: settle is katy's word alone.
			const katy = (params: Record<string, unknown>, session = "s1") => runCommand("settle", params, { cwd: hero, writer: { session } }).then((result) => ({ ok: true, result, code: undefined as string | undefined }), (error: { code?: string }) => ({ ok: false, result: {} as Record<string, any>, code: error.code }));
			const told = await ok("tell", { text: "should we land 46dae7?", ...PILOT });
			const early = await ok("tell", { text: "hmm", thread: told.thread, ...PILOT });
			const asked = await ok("ask", { session: "s1", question: "Land 46dae7 now?", options: ["Land", "Wait"], thread: told.thread, recommended: "Wait" });
			const said = await ok("tell", { text: "your rec", thread: told.thread, ...PILOT });
			const other = await ok("tell", { text: "elsewhere", ...PILOT });
			await wait();
			// Refusals, nothing written: another session, a message from before the question, another thread, katy's own, a wrong option.
			// An app (its rpc, or its token on the CLI) never settles: that is katy's session's word.
			assert.equal((await call("settle", { session: "s1", question: asked.id, option: "Wait", from: said.id })).code, "not-katy");
			assert.equal((await katy({ session: "s2", question: asked.id, option: "Wait", from: said.id }, "s2")).code, "taken-over", "a session that isn't katy");
			assert.equal((await katy({ session: "s1", question: asked.id, option: "Wait", from: said.id }, "s2")).code, "not-katy", "a process claiming another session");
			assert.equal((await katy({ session: "s1", question: asked.id, option: "Wait", from: early.id })).code, "invalid");
			assert.equal((await katy({ session: "s1", question: asked.id, option: "Wait", from: other.id })).code, "thread-mismatch");
			assert.equal((await katy({ session: "s1", question: asked.id, option: "Wait", from: asked.id })).code, "missing");
			assert.equal((await katy({ session: "s1", question: asked.id, option: "Maybe", from: said.id })).code, "invalid");
			const { result: settled } = await katy({ session: "s1", question: asked.id, option: "Wait", from: said.id });
			assert.deepEqual([settled.label, settled.via, settled.from], ["Wait", "text", said.id]);
			assert.equal((await katy({ session: "s1", question: asked.id, option: "Land", from: said.id })).code, "answered");
			const items = (await ok("thread")).items as Record<string, any>[];
			assert.equal(items.find((item) => item.id === asked.id)!.answer, settled.option, "the buttons read picked");
			assert.deepEqual([items.find((item) => item.id === settled.id)!.from, items.find((item) => item.id === settled.id)!.via], [said.id, "text"]);
			assert.deepEqual(await wait(), [], "katy's own settle isn't handed back");
			assert.equal((await ok("word", { option: settled.option })).word.via, "text");
			// The pilot undoes it: katy hears it, the buttons are live again, and a click stands (no undo for a click).
			await ok("unsettle", { question: asked.id, ...PILOT });
			assert.deepEqual((await wait()).map((item) => [item.action, item.question, item.label]), [["unsettle", asked.id, "Wait"]]);
			assert.equal(((await ok("thread")).items as Record<string, any>[]).find((item) => item.id === asked.id)!.answer, undefined);
			assert.equal((await call("unsettle", { question: asked.id, ...PILOT })).code, "invalid", "nothing to undo now");
			const land = ((await ok("thread")).items as Record<string, any>[]).find((item) => item.id === asked.id)!.options.find((option: { label: string }) => option.label === "Land").id;
			await ok("answer", { question: asked.id, option: land, ...PILOT });
			assert.equal((await call("unsettle", { question: asked.id, ...PILOT })).code, "picked");
		},
	},
	{
		row: "find work, then approve or decline katy's proposal, reach wait as requests",
		async run({ ok, wait, call }) {
			const asked = await ok("find-work", { agent: "ada-stone", category: "tidy", hint: "small", effort: "brij", "hero-pr": "https://x/pr/1", ...PILOT });
			assert.equal(asked.thread, asked.id);
			const [request] = await wait();
			assert.deepEqual([request!.kind, request!.action, request!.agent, request!.category, request!.hint, request!.effort, request!.heroPr, request!.thread], ["request", "find-work", "ada-stone", "tidy", "small", "brij", "https://x/pr/1", asked.thread]);
			assert.equal((await ok("thread")).threads.find((one: { id: string }) => one.id === asked.thread).title, "Find work for ada-stone: tidy");
			assert.equal((await call("proposal-approve", { thread: asked.thread, ...PILOT })).code, "missing", "nothing to approve before katy proposes");
			await ok("propose", { session: "s1", text: "Drop the dead helpers", thread: asked.thread });
			await ok("proposal-approve", { thread: asked.thread, ...PILOT });
			await ok("proposal-decline", { thread: asked.thread, ...PILOT });
			const got = await wait();
			assert.deepEqual(got.map((item) => [item.action, item.agent, item.thread]), [["find-work-approve", "ada-stone", asked.thread], ["find-work-decline", "ada-stone", asked.thread]]);
			assert.equal((await call("find-work", { agent: "Not A Name", category: "tidy", ...PILOT })).code, "invalid");
			// The roster's word: on it, idle; the category one of the checkout's (main mode: tidy only), its hint by default.
			assert.equal((await call("find-work", { agent: "zed-moss", category: "tidy", ...PILOT })).code, "missing", "off the roster");
			const wrong = await call("find-work", { agent: "ada-stone", category: "pick", ...PILOT });
			assert.deepEqual([wrong.code, /hero mode/.test(wrong.error ?? "")], ["invalid", true]);
			await ok("find-work", { agent: "ada-stone", category: "tidy", ...PILOT });
			const [plain] = await wait();
			assert.equal(plain!.hint, "Stale docs, Drop-when met, overdue todos, old worktrees");
		},
	},
	{
		row: "find work for the idle slots: one request lists every agent, titled for all of them",
		async run({ ok, wait, call }) {
			await ok("hire", { name: "ben-ash", ...PILOT });
			const asked = await ok("find-work", { agents: ["ada-stone", "ben-ash"], category: "tidy", ...PILOT });
			const [request] = (await wait()).filter((item) => item.action === "find-work");
			assert.deepEqual([request!.agents, request!.agent, request!.category, request!.thread], ["ada-stone,ben-ash", undefined, "tidy", asked.thread]);
			assert.equal((await ok("thread")).threads.find((one: { id: string }) => one.id === asked.thread).title, "Find work for 2 idle agents (hero)");
			assert.equal((await call("find-work", { agents: ["ada-stone", "zed-moss"], category: "tidy", ...PILOT })).code, "missing", "off the roster");
		},
	},
	{
		row: "a push request reaches wait",
		async run({ ok, wait }) {
			const asked = await ok("push-request", { effort: "brij", branch: "nosedive/pilot/test-pilot", ...PILOT });
			const [got] = await wait();
			assert.deepEqual([got!.kind, got!.action, got!.effort, got!.branch, got!.thread], ["request", "push", "brij", "nosedive/pilot/test-pilot", asked.thread]);
		},
	},
	{
		row: "hire and fire reach wait as roster items",
		async run({ ok, wait, call }) {
			const named = await ok("hire", { name: "wren-oak", ...PILOT });
			const made = await ok("hire", PILOT);
			assert.match(made.name, /^[a-z]+-[a-z]+$/);
			await ok("fire", { name: "wren-oak", ...PILOT });
			const got = await wait();
			assert.deepEqual(got.map((item) => [item.kind, item.hired ?? null, item.fired ?? null]), [["roster", named.name, null], ["roster", made.name, null], ["roster", null, "wren-oak"]]);
			assert.equal((await call("fire", { name: "nobody", ...PILOT })).code, "invalid");
			// The roster follows: katy:agents lists the hire, not the fired; a name not on it can't be fired.
			const names = (await ok("agents")).roster.map((one: { name: string }) => one.name);
			assert.deepEqual(names.sort(), ["ada-stone", made.name].sort());
			assert.equal((await call("fire", { name: "wren-oak", ...PILOT })).code, "missing");
			assert.equal((await call("hire", { name: "ada-stone", ...PILOT })).code, "conflict");
			await ok("fire", { name: made.name, ...PILOT });
			assert.equal((await call("fire", { name: "ada-stone", ...PILOT })).code, "last", "never the last");
		},
	},
	{
		row: "an effort switch reaches wait",
		async run({ ok, wait }) {
			await ok("effort-switch", { to: "main", from: "brij", branch: "main", ...PILOT });
			const [got] = await wait();
			assert.deepEqual([got!.kind, got!.from, got!.to, got!.branch], ["effort", "brij", "hero", "main"]);
		},
	},
	{
		row: "an approval's outcome reaches wait",
		async run({ ok, wait, call }) {
			await ok("approval", { approval: "card-7", outcome: "deny", command: "git push origin main", via: "brij" });
			const [got] = await wait();
			assert.deepEqual([got!.kind, got!.approval, got!.outcome, got!.command], ["approval", "card-7", "deny", "git push origin main"]);
			assert.equal((await call("approval", { approval: "card-8", outcome: "maybe", command: "x" })).code, "invalid");
		},
	},
];

for (const transport of [rpc, cli]) {
	for (const { row, run } of ROWS) {
		test(`hook channel (${transport.name}): ${row}`, async () => {
			const context = await hooked(transport);
			try {
				await run(context);
			} finally {
				await context.close();
			}
		});
	}

	test(`hook channel (${transport.name}): items queued with no katy connected come once, in order, on the next hook-mode wait`, async () => {
		const hero = makeHero();
		startApp(hero);
		const { call, close } = await transport.open(hero);
		try {
			const a = await call("tell", { text: "first", ...PILOT });
			const b = await call("find-work", { agent: "ada-stone", category: "tidy", ...PILOT });
			const c = await call("hire", { name: "kit-moss", ...PILOT });
			const d = await call("tell", { text: "last", ...PILOT });
			await call("connect", { session: "s1", mode: "hook" });
			const got = (await call("wait", { session: "s1", timeout: 0 })).result.inbound as { id: string }[];
			assert.deepEqual(got.map(({ id }) => id), [a.result.id, b.result.id, c.result.id, d.result.id]);
			assert.deepEqual((await call("wait", { session: "s1", timeout: 0 })).result.inbound, []);
		} finally {
			await close();
		}
	});

	test(`hook channel (${transport.name}): a deleted thread leaves a tombstone and none of its text or images`, async () => {
		const hero = makeHero();
		startApp(hero);
		const images = join(hero, ".nosedive", "local", "katy", "images");
		mkdirSync(images, { recursive: true });
		writeFileSync(join(images, "secret.png"), "png");
		const { call, close } = await transport.open(hero);
		try {
			await call("connect", { session: "s1", mode: "hook" });
			const told = (await call("tell", { text: "the launch code is swordfish", images: ["secret.png"], ...PILOT })).result;
			const asked = (await call("ask", { session: "s1", question: "Rotate swordfish?", options: ["Rotate it"], thread: told.thread })).result;
			await call("answer", { question: asked.id, option: asked.options[0].id, ...PILOT });
			await call("say", { session: "s1", text: "Rotated swordfish.", thread: told.thread });
			const other = (await call("tell", { text: "keep me", ...PILOT })).result;
			await call("close", { session: "s1", thread: told.thread });
			const deleted = await call("delete", { thread: told.thread, ...PILOT });
			assert.equal(deleted.ok, true, deleted.error);
			assert.equal(deleted.result.images, 1);
			const log = readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8");
			assert.ok(!/swordfish|Rotate it/.test(log), "no text of the thread is left");
			assert.ok(log.includes("keep me"));
			assert.equal(existsSync(join(images, "secret.png")), false);
			const thread = (await call("thread")).result;
			assert.deepEqual(thread.threads.find((one: { id: string }) => one.id === told.thread), { id: told.thread, state: "deleted", checking: false, asked: null, snoozed: null, carried: null, new: false, effort: null, feat: null, at: thread.threads.find((one: { id: string }) => one.id === told.thread).at, updatedAt: thread.threads.find((one: { id: string }) => one.id === told.thread).updatedAt });
			assert.ok(thread.threads.some((one: { id: string }) => one.id === other.thread));
			assert.equal((await call("delete", { thread: told.thread, ...PILOT })).code, "invalid");
			assert.equal((await call("word", { option: asked.options[0].id })).code, "no-word", "a deleted thread's word is gone too");
		} finally {
			await close();
		}
	});

	test(`hook channel (${transport.name}): word succeeds only for a pick recorded through an app`, async () => {
		const hero = makeHero();
		startApp(hero);
		const { call, close } = await transport.open(hero);
		try {
			await call("connect", { session: "s1", mode: "hook" });
			const asked = (await call("ask", { session: "s1", question: "Merge?", options: ["Merge", "Wait"] })).result;
			// Text that names the option is no word.
			await call("tell", { text: `I choose ${asked.options[0].id}`, ...PILOT });
			await call("say", { session: "s1", text: `answer ${asked.options[0].id}` });
			assert.equal((await call("word", { option: asked.options[0].id })).code, "no-word");
			await call("answer", { question: asked.id, option: asked.options[1].id, ...PILOT });
			assert.equal((await call("word", { option: asked.options[0].id })).code, "no-word");
			assert.equal((await call("word", { option: asked.options[1].id })).result.word.label, "Wait");
			assert.equal((await call("answer", { question: asked.id, option: asked.options[0].id, ...PILOT })).code, "answered");
		} finally {
			await close();
		}
	});
}

test("presence: a hooked katy hears the pilot's switch on its wait, which carries the presence; say and ask take a kind", async () => {
	const { hookedHero } = await import("./test-hero.ts");
	const { runCommand } = await import("./commands.ts");
	const { hero } = await hookedHero();
	const cwd = { cwd: hero };
	await runCommand("presence", { presence: "away", pilot: "test-pilot", via: "brij" }, cwd);
	const waited = await runCommand("wait", { session: "s1", timeout: 1 }, cwd) as { inbound: Record<string, unknown>[]; presence: { presence: string; rules: string } };
	const heard = waited.inbound.find((item) => item.kind === "presence");
	assert.deepEqual([heard?.presence, heard?.from], ["away", "here"]);
	assert.equal(waited.presence.presence, "away");
	assert.match(waited.presence.rules, /^Tidy \(stored as away\).*The team does only low-risk work/);
	const asked = await runCommand("ask", { session: "s1", question: "Merge #12?", options: ["Merge", "Wait"], kind: "decide" }, cwd) as { id: string };
	const said = await runCommand("say", { session: "s1", text: "CI is green on #12", title: "CI", kind: "FYI" }, cwd) as { id: string };
	const items = (await runCommand("thread", { limit: 50 }, cwd)).items as { id: string; attention?: string }[];
	assert.equal(items.find((item) => item.id === asked.id)?.attention, "decide");
	assert.equal(items.find((item) => item.id === said.id)?.attention, "fyi");
	await assert.rejects(runCommand("say", { session: "s1", text: "x", title: "y", kind: "urgent" }, cwd), (error: { code?: string }) => error.code === "invalid");
});
