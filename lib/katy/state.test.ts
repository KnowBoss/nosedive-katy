import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { KatyEvent } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { CONVERSATION, guardLog, mergeLogs, parseLog, scrubEvents, stateConfig } from "./state.ts";
import { makeHero, startApp } from "./test-hero.ts";
import { findHero } from "./hero.ts";

const sh = (dir: string, ...args: string[]) => {
	const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(res.status, 0, res.stderr);
	return res.stdout.trim();
};

/** Two clones of one hero (two machines) sharing a bare remote, the pilot named by env. */
function machines() {
	const remote = mkdtempSync(join(tmpdir(), "katy-remote-"));
	sh(remote, "init", "-q", "--bare");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = mkdtempSync(join(tmpdir(), "katy-hero-b-"));
	const cloned = spawnSync("git", ["clone", "-q", remote, b], { encoding: "utf8" });
	assert.equal(cloned.status, 0, cloned.stderr);
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "dan" };
	const run = (dir: string) => (name: string, params: Record<string, unknown> = {}) => runCommand(name, params, { cwd: dir, env });
	return { remote, a, b, on: { a: run(a), b: run(b) }, env };
}

const log = (dir: string) => readFileSync(join(dir, ".nosedive", "local", "katy", "log.jsonl"), "utf8");
const stateLog = (remote: string) => sh(remote, "show", `refs/nosedive/pilot/dan/state:${CONVERSATION}`);

test("save-state then restore-state on another machine carries the conversation; both sides' items survive", async () => {
	const { remote, a, b, on } = machines();
	await on.a("tell", { text: "from machine a", pilot: "dan" });
	const saved = await on.a("save-state", { reason: "test" });
	assert.deepEqual([saved.changed, saved.pushed, saved.ref], [true, true, "refs/nosedive/pilot/dan/state"]);
	assert.match(stateLog(remote), /from machine a/);
	await on.b("tell", { text: "from machine b", pilot: "dan" });
	const restored = await on.b("restore-state");
	assert.deepEqual([restored.written, restored.added], [true, 1]);
	assert.match(log(b), /from machine a[^]*from machine b|from machine b[^]*from machine a/);
	await on.b("save-state");
	await on.a("restore-state");
	assert.match(log(a), /from machine b/);
	// Nothing new: no commit.
	assert.equal((await on.a("save-state")).changed, false);
	assert.equal(sh(remote, "rev-list", "--count", "refs/nosedive/pilot/dan/state"), "2");
});

test("a save carries every other path on the ref untouched and builds on what another machine pushed, never forced", async () => {
	const { remote, a, b, on } = machines();
	// The team bridge's files already on the pilot's ref.
	const other = spawnSync("git", ["-C", a, "hash-object", "-w", "--stdin"], { input: "{\"messages\":[]}\n", encoding: "utf8" }).stdout.trim();
	const tree = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${other}\tbridge-chat.json\n`, encoding: "utf8" }).stdout.trim();
	const first = spawnSync("git", ["-C", a, "commit-tree", tree], { input: "bridge\n", encoding: "utf8" }).stdout.trim();
	sh(a, "push", "-q", "origin", `${first}:refs/nosedive/pilot/dan/state`);
	await on.b("tell", { text: "b's", pilot: "dan" });
	await on.a("tell", { text: "a's", pilot: "dan" });
	await on.b("save-state");
	// a's local ref is behind: the save fetches the tip, merges and pushes a child of it.
	sh(a, "update-ref", "refs/nosedive/pilot/dan/state", first);
	await on.a("save-state");
	const files = sh(remote, "ls-tree", "-r", "--name-only", "refs/nosedive/pilot/dan/state").split("\n");
	assert.deepEqual(files.sort(), ["bridge-chat.json", CONVERSATION].sort());
	assert.match(stateLog(remote), /b's/);
	assert.match(stateLog(remote), /a's/);
	assert.equal(sh(remote, "merge-base", "--is-ancestor", first, "refs/nosedive/pilot/dan/state"), "");
});

test("tokens are scrubbed as values, so the saved log stays valid JSON", async () => {
	const { remote, a, on } = machines();
	mkdirSync(join(a, ".nosedive", "local", "brij"), { recursive: true });
	writeFileSync(join(a, ".nosedive", "local", "brij", "token"), "s3cr3t-brij-token-value\n");
	await on.a("tell", { text: "open http://127.0.0.1:47862/?t=abcdefghijkl and X-Brij-Token: s3cr3t-brij-token-value \"quoted\\\"\"", pilot: "dan" });
	await on.a("save-state");
	const saved = stateLog(remote);
	assert.ok(!saved.includes("abcdefghijkl") && !saved.includes("s3cr3t-brij-token-value"));
	assert.equal(parseLog(saved + "\n").broken, false);
	assert.match(saved, /\?t=<redacted>/);
	assert.match(log(a), /abcdefghijkl/, "the local log keeps what the pilot wrote");
	assert.deepEqual(scrubEvents([{ kind: "x", token: "abc" } as unknown as KatyEvent]), [{ kind: "x", token: "<redacted>" }]);
});

test("a local log with a line that isn't JSON is never saved; restore keeps it aside and takes the state's", async () => {
	const { a, b, on } = machines();
	await on.a("tell", { text: "good", pilot: "dan" });
	await on.a("save-state");
	await on.b("tell", { text: "local", pilot: "dan" });
	const file = join(b, ".nosedive", "local", "katy", "log.jsonl");
	writeFileSync(file, readFileSync(file, "utf8") + "{not json\n{\"kind\":\"disconnect\",\"at\":\"x\",\"session\":\"s\"}\n");
	await assert.rejects(on.b("save-state"), (error: { code?: string; message: string }) => error.code === "not-saved" && /isn't JSON/.test(error.message));
	const restored = await on.b("restore-state");
	assert.ok(restored.aside && existsSync(restored.aside as string));
	assert.match(readFileSync(restored.aside as string, "utf8"), /\{not json/);
	assert.match(log(b), /good/);
	assert.equal(parseLog(log(b)).broken, false);
	// A last line cut short by a crash is no breakage.
	assert.equal(parseLog("{\"kind\":\"disconnect\"}\n{\"kind\":\"disc").broken, false);
});

test("a state copy that isn't valid leaves the local conversation as it is", async () => {
	const { a, on } = machines();
	await on.a("tell", { text: "mine", pilot: "dan" });
	const bad = spawnSync("git", ["-C", a, "hash-object", "-w", "--stdin"], { input: "{broken\n{also\n", encoding: "utf8" }).stdout.trim();
	const sub = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${bad}\tlog.jsonl\n`, encoding: "utf8" }).stdout.trim();
	const tree = spawnSync("git", ["-C", a, "mktree"], { input: `040000 tree ${sub}\tkaty\n`, encoding: "utf8" }).stdout.trim();
	const commit = spawnSync("git", ["-C", a, "commit-tree", tree], { input: "bad\n", encoding: "utf8" }).stdout.trim();
	sh(a, "push", "-q", "origin", `${commit}:refs/nosedive/pilot/dan/state`);
	const before = log(a);
	const restored = await on.a("restore-state");
	assert.equal(restored.written, false);
	assert.match(String(restored.kept), /isn't valid/);
	assert.equal(log(a), before);
});

test("never an empty or smaller conversation over the state's, but for deleted threads", async () => {
	const { remote, a, b, on } = machines();
	const told = await on.a("tell", { text: "keep this thread", pilot: "dan" });
	await on.a("tell", { text: "and this one", pilot: "dan" });
	await on.a("save-state");
	// Machine b has nothing: its save merges and loses nothing.
	await on.b("save-state");
	assert.match(stateLog(remote), /keep this thread/);
	assert.match(stateLog(remote), /and this one/);
	// A deleted thread is the one thing that leaves, on both machines.
	startApp(a);
	await on.a("connect", { session: "s1" });
	await on.a("close", { session: "s1", thread: told.thread });
	await on.a("delete", { thread: told.thread, pilot: "dan" });
	await on.a("save-state");
	assert.doesNotMatch(stateLog(remote), /keep this thread/);
	assert.match(stateLog(remote), /and this one/);
	await on.b("restore-state");
	assert.doesNotMatch(log(b), /keep this thread/);
	// The guard: a conversation missing the state's items, no thread deleted, is refused.
	const prev = parseLog(stateLog(remote) + "\n").events;
	assert.match(String(guardLog([], prev)), /refused/);
	assert.equal(guardLog(prev, prev), null);
});

test("merge by event: each once, in time order, tombstones drop their thread from both sides", () => {
	const m = (id: string, at: string, thread?: string) => ({ kind: "message", id, at, from: "pilot", text: id, user: "dan", ...(thread ? { thread } : {}) }) as KatyEvent;
	const t = "00000000-0000-4000-8000-000000000001";
	const a = [m(t, "1"), m("x", "3")];
	const b = [m(t, "1"), m("y", "2"), m("z", "4", t), { kind: "read", at: "5", ids: ["x"], link: "l" } as KatyEvent];
	assert.deepEqual(mergeLogs(a, b).map((event) => (event as { id?: string }).id ?? event.kind), [t, "y", "x", "z", "read"]);
	const tomb = { kind: "thread", id: "d", at: "6", thread: t, action: "deleted", by: "pilot" } as KatyEvent;
	assert.deepEqual(mergeLogs([...a, tomb], b).map((event) => (event as { id?: string }).id ?? event.kind), ["y", "x", "read", "d"]);
});

test("the pilot comes from the kind: pilot doc by git email, or from config or env; the ref prefix is configurable", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const none = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" };
	await assert.rejects(stateConfig(hero, none), (error: { code?: string }) => error.code === "no-pilot");
	sh(dir, "config", "user.email", "Dan@Example.com");
	writeFileSync(join(dir, "kb", "dan.md"), "---\nkind: pilot\nid: 01a25325-0000-7000-8000-0000000000aa\nname: dan-stace\nmeta:\n  git-email: dan@example.com\n---\n\n# Dan\n");
	assert.deepEqual(await stateConfig(hero, none), { pilot: "dan-stace", ref: "refs/nosedive/pilot/dan-stace/state", remote: "origin" });
	mkdirSync(join(dir, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(dir, ".nosedive", "local", "config.yaml"), "katy:\n  state-pilot: dan\n  state-ref: refs/nosedive/team/<pilot>/katy\n  state-remote: upstream\n");
	assert.deepEqual(await stateConfig(hero, none), { pilot: "dan", ref: "refs/nosedive/team/dan/katy", remote: "upstream" });
	assert.equal((await stateConfig(hero, { ...none, KATY_STATE_PILOT: "other", KATY_STATE_REF: "refs/x/<pilot>" })).ref, "refs/x/other");
	assert.equal((await stateConfig(hero, none, async () => "plugged")).pilot, "dan", "config wins over a resolver");
	writeFileSync(join(dir, ".nosedive", "local", "config.yaml"), "");
	assert.equal((await stateConfig(hero, none, async () => "plugged")).pilot, "plugged");
});
