import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { cleanImported } from "./state.ts";
import { makeHero, startApp, tempDir } from "./test-hero.ts";

// katy:import and katy:state-file: an app's old conversation (brij migrating an earlier bridge cape's chat) taken into
// katy's, once, and the old store's state-ref paths dropped by the next save.

const sh = (dir: string, ...args: string[]) => {
	const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(res.status, 0, res.stderr);
	return res.stdout.trim();
};
const T = "0a000000-0000-4000-8000-000000000001";
const R = "0a000000-0000-4000-8000-000000000002";
const Q = "0a000000-0000-4000-8000-000000000003";
const O1 = "0a000000-0000-4000-8000-000000000004";
const O2 = "0a000000-0000-4000-8000-000000000005";
const A = "0a000000-0000-4000-8000-000000000006";
const U = "0a000000-0000-4000-8000-000000000007";
const C = "0a000000-0000-4000-8000-000000000008";
const D = "0a000000-0000-4000-8000-000000000009";
const old = [
	{ kind: "message", id: T, at: "2026-12-08T10:00:00.000Z", from: "pilot", text: "start my day", user: "other-pilot", images: ["mabc123.png"] },
	{ kind: "message", id: R, at: "2026-12-08T10:00:05.000Z", from: "katy", text: "Morning.", thread: T, session: "bridge", replyTo: T },
	{ kind: "question", id: Q, at: "2026-12-08T10:01:00.000Z", text: "Land it?", options: [{ id: O1, label: "Land", hint: "as shown" }, { id: O2, label: "Not yet" }], recommended: O1, thread: T, session: "bridge" },
	{ kind: "answer", id: A, at: "2026-12-08T10:02:00.000Z", question: Q, option: O1, user: "other-pilot" },
	{ kind: "thread", id: C, at: "2026-12-08T10:03:00.000Z", thread: T, action: "closed", by: "katy", session: "bridge" },
	{ kind: "message", id: U, at: "2026-12-08T11:00:00.000Z", from: "pilot", text: "never heard", user: "other-pilot" },
	{ kind: "thread", id: D, at: "2026-12-08T09:00:00.000Z", thread: "0a000000-0000-4000-8000-00000000000a", action: "deleted", by: "pilot", user: "other-pilot", count: 0 },
];

test("import takes an app's old conversation once: by id, placed by time, heard as the old store had it; the rest wait for katy", async () => {
	const hero = makeHero();
	startApp(hero);
	const cwd = { cwd: hero };
	// katy's own, newer than the old store's.
	const mine = await runCommand("tell", { text: "already in katy", pilot: "test-pilot" }, cwd);
	const first = await runCommand("import", { source: "bridge", events: old, heard: [T, A, C, D], drop: ["bridge-chat.json", "chat/messages.json"] }, cwd);
	assert.deepEqual([first.added, first.kept, first.heard, first.drop], [7, 0, 4, ["bridge-chat.json", "chat/messages.json"]]);
	const again = await runCommand("import", { source: "bridge", events: old, heard: [T, A, C, D], drop: ["bridge-chat.json", "chat/messages.json"] }, cwd);
	assert.deepEqual([again.added, again.kept, again.id], [0, 7, null], "a second import adds nothing and writes nothing");
	const lines = readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
	// A tag event follows katy's own message: its thread's first effort (main) is recorded.
	assert.deepEqual(lines.map((e) => (e.kind === "tag" ? `tag ${e.thread}` : (e.id ?? e.kind))), [D, T, R, Q, A, C, U, mine.id, `tag ${mine.thread}`, first.id], "placed by time among katy's own, the record last");
	const { items, threads } = await runCommand("thread", {}, cwd) as { items: any[]; threads: any[] };
	const byId = (id: string) => items.find((item) => item.id === id);
	assert.equal(byId(T).status, "answered", "katy's reply marks it answered");
	assert.equal(byId(Q).answer, O1);
	assert.equal(byId(A).status, "heard");
	assert.equal(byId(U).status, "queued", "what the old store's katy never heard waits for the next katy");
	assert.equal(threads.find((t) => t.id === T).state, "resolved");
	assert.equal(threads.find((t) => t.id === "0a000000-0000-4000-8000-00000000000a").state, "deleted");
	await runCommand("connect", { session: "s1", harness: "test", mode: "hook" }, cwd);
	const { inbound } = await runCommand("wait", { session: "s1", timeout: 0 }, cwd) as { inbound: any[] };
	assert.deepEqual(inbound.map((i) => i.text ?? i.kind), ["never heard", "already in katy"], "only the unheard, in time order");
	// The CLI reads the events from a file, JSON lines too.
	const file = join(tempDir("katy-import-"), "events.jsonl");
	writeFileSync(file, `${JSON.stringify({ kind: "message", id: "0a000000-0000-4000-8000-00000000000b", at: "2026-12-07T00:00:00.000Z", from: "pilot", text: "older", user: "test-pilot" })}\n`);
	assert.equal((await runCommand("import", { source: "bridge", events: file }, cwd)).added, 1);
});

test("import refuses what katy can't take, naming the event; nothing is written", async () => {
	const hero = makeHero();
	const cwd = { cwd: hero };
	await assert.rejects(runCommand("import", { source: "Bridge Chat", events: [] }, cwd), /lowercase kebab/);
	await assert.rejects(runCommand("import", { source: "bridge", events: [{ kind: "message", id: "m1", at: "2026-12-08T10:00:00Z", from: "pilot", text: "x", user: "d" }] }, cwd), /Event 1 .* uuid/);
	await assert.rejects(runCommand("import", { source: "bridge", events: [{ kind: "connect", at: "2026-12-08T10:00:00Z" }] }, cwd), /Event 1 .*not a message/);
	await assert.rejects(runCommand("import", { source: "bridge", events: [old[0], { ...old[1], session: undefined }] }, cwd), /Event 2 .*session/);
	await assert.rejects(runCommand("import", { source: "bridge", events: old, drop: ["../x"] }, cwd), /plain and relative/);
	await assert.rejects(runCommand("import", { source: "bridge", events: old, drop: ["katy/log.jsonl"] }, cwd), /never katy's own/);
	assert.deepEqual(cleanImported([{ ...old[0], extra: "dropped", images: ["../evil.png", "ok.png"] }]), [{ kind: "message", id: T, at: old[0]!.at, from: "pilot", text: "start my day", user: "other-pilot", images: ["ok.png"] }], "rebuilt field by field");
	const { items } = await runCommand("thread", {}, cwd) as { items: unknown[] };
	assert.equal(items.length, 0);
});

test("the next save drops the old store's state-ref paths once, keeps every other; state-file reads one; another machine imports nothing twice", async () => {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "config", "user.email", "pilot@example.com");
	sh(a, "config", "user.name", "Pilot");
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" };
	// The team bridge's files on the pilot's ref, and a context beside them.
	const blob = (text: string) => spawnSync("git", ["-C", a, "hash-object", "-w", "--stdin"], { input: text, encoding: "utf8" }).stdout.trim();
	const chatTree = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${blob("{\"messages\":[]}\n")}\tmessages.json\n`, encoding: "utf8" }).stdout.trim();
	const tree = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${blob("{\"messages\":[1]}\n")}\tbridge-chat.json\n040000 tree ${chatTree}\tchat\n100644 blob ${blob("ctx\n")}\tCONTEXT.md\n`, encoding: "utf8" }).stdout.trim();
	const first = spawnSync("git", ["-C", a, "commit-tree", tree], { input: "bridge\n", encoding: "utf8" }).stdout.trim();
	sh(a, "push", "-q", "origin", `${first}:refs/nosedive/pilot/test-pilot/state`);
	const on = (dir: string) => (name: string, params: Record<string, unknown> = {}) => runCommand(name, params, { cwd: dir, env });
	const file = await on(a)("state-file", { path: "bridge-chat.json" });
	assert.deepEqual([file.ref, file.commit, file.text], ["refs/nosedive/pilot/test-pilot/state", first, "{\"messages\":[1]}\n"]);
	assert.equal((await on(a)("state-file", { path: "nope.json" })).text, null);
	await assert.rejects(on(a)("state-file", { path: "../x" }), /plain and relative/);
	await on(a)("import", { source: "bridge", events: old, heard: [T], drop: ["bridge-chat.json", "chat/messages.json"] });
	const saved = await on(a)("save-state", { reason: "migrate" });
	assert.deepEqual(saved.dropped, ["bridge-chat.json", "chat/messages.json"]);
	const files = sh(remote, "ls-tree", "-r", "--name-only", "refs/nosedive/pilot/test-pilot/state").split("\n");
	assert.deepEqual(files.sort(), ["CONTEXT.md", "katy/log.jsonl"], "the old store's paths gone (and the emptied chat/), the context kept");
	assert.match(sh(remote, "log", "-1", "--format=%s", "refs/nosedive/pilot/test-pilot/state"), /dropped bridge-chat\.json, chat\/messages\.json/);
	assert.equal((await on(a)("save-state")).changed, false, "once: nothing left to drop");
	// Another machine: restores, then imports the same old store (the same ids): nothing doubles.
	const b = tempDir("katy-hero-b-");
	assert.equal(spawnSync("git", ["clone", "-q", remote, b]).status, 0);
	mkdirSync(join(b, ".nosedive", "local"), { recursive: true });
	await on(b)("restore-state");
	assert.equal((await on(b)("import", { source: "bridge", events: old, heard: [T] })).added, 0);
});
