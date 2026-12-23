import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { KatyEvent } from "./channel.ts";
import { runCommand } from "./commands.ts";
import { CONVERSATION, guardLog, mergeLogs, parseLog, pushFailure, scrubEvents, stateConfig } from "./state.ts";
import { makeHero, startApp, tempDir } from "./test-hero.ts";
import { findHero } from "./hero.ts";

const sh = (dir: string, ...args: string[]) => {
	const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(res.status, 0, res.stderr);
	return res.stdout.trim();
};

/** Two clones of one hero (two machines) sharing a bare remote, the pilot named by env. */
function machines() {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = tempDir("katy-hero-b-");
	const cloned = spawnSync("git", ["clone", "-q", remote, b], { encoding: "utf8" });
	assert.equal(cloned.status, 0, cloned.stderr);
	// Each machine has a git identity (a CI runner has none) for the commits these tests make themselves.
	for (const dir of [a, b]) {
		sh(dir, "config", "user.email", "pilot@example.com");
		sh(dir, "config", "user.name", "Pilot");
	}
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" };
	const run = (dir: string) => (name: string, params: Record<string, unknown> = {}) => runCommand(name, params, { cwd: dir, env });
	return { remote, a, b, on: { a: run(a), b: run(b) }, env };
}

const log = (dir: string) => readFileSync(join(dir, ".nosedive", "local", "katy", "log.jsonl"), "utf8");
const stateLog = (remote: string) => sh(remote, "show", `refs/nosedive/pilot/test-pilot/state:${CONVERSATION}`);

test("save-state then restore-state on another machine carries the conversation; both sides' items survive", async () => {
	const { remote, a, b, on } = machines();
	await on.a("tell", { text: "from machine a", pilot: "test-pilot" });
	const saved = await on.a("save-state", { reason: "test" });
	assert.deepEqual([saved.changed, saved.pushed, saved.ref], [true, true, "refs/nosedive/pilot/test-pilot/state"]);
	assert.match(stateLog(remote), /from machine a/);
	await on.b("tell", { text: "from machine b", pilot: "test-pilot" });
	const restored = await on.b("restore-state");
	assert.deepEqual([restored.written, restored.added], [true, 2], "a's message and its thread's tag");
	assert.match(log(b), /from machine a[^]*from machine b|from machine b[^]*from machine a/);
	await on.b("save-state");
	await on.a("restore-state");
	assert.match(log(a), /from machine b/);
	// Nothing new: no commit.
	assert.equal((await on.a("save-state")).changed, false);
	assert.equal(sh(remote, "rev-list", "--count", "refs/nosedive/pilot/test-pilot/state"), "2");
});

test("a save carries every other path on the ref untouched and builds on what another machine pushed, never forced", async () => {
	const { remote, a, b, on } = machines();
	// The team bridge's files already on the pilot's ref.
	const other = spawnSync("git", ["-C", a, "hash-object", "-w", "--stdin"], { input: "{\"messages\":[]}\n", encoding: "utf8" }).stdout.trim();
	const tree = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${other}\tbridge-chat.json\n`, encoding: "utf8" }).stdout.trim();
	const first = spawnSync("git", ["-C", a, "commit-tree", tree], { input: "bridge\n", encoding: "utf8" }).stdout.trim();
	sh(a, "push", "-q", "origin", `${first}:refs/nosedive/pilot/test-pilot/state`);
	await on.b("tell", { text: "b's", pilot: "test-pilot" });
	await on.a("tell", { text: "a's", pilot: "test-pilot" });
	await on.b("save-state");
	// a's local ref is behind: the save fetches the tip, merges and pushes a child of it.
	sh(a, "update-ref", "refs/nosedive/pilot/test-pilot/state", first);
	await on.a("save-state");
	const files = sh(remote, "ls-tree", "-r", "--name-only", "refs/nosedive/pilot/test-pilot/state").split("\n");
	assert.deepEqual(files.sort(), ["bridge-chat.json", CONVERSATION].sort());
	assert.match(stateLog(remote), /b's/);
	assert.match(stateLog(remote), /a's/);
	assert.equal(sh(remote, "merge-base", "--is-ancestor", first, "refs/nosedive/pilot/test-pilot/state"), "");
});

test("tokens are scrubbed as values, so the saved log stays valid JSON", async () => {
	const { remote, a, on } = machines();
	mkdirSync(join(a, ".nosedive", "local", "brij"), { recursive: true });
	writeFileSync(join(a, ".nosedive", "local", "brij", "token"), "s3cr3t-brij-token-value\n");
	await on.a("tell", { text: "open http://127.0.0.1:47862/?t=abcdefghijkl and X-Brij-Token: s3cr3t-brij-token-value \"quoted\\\"\"", pilot: "test-pilot" });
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
	await on.a("tell", { text: "good", pilot: "test-pilot" });
	await on.a("save-state");
	await on.b("tell", { text: "local", pilot: "test-pilot" });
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
	await on.a("tell", { text: "mine", pilot: "test-pilot" });
	const bad = spawnSync("git", ["-C", a, "hash-object", "-w", "--stdin"], { input: "{broken\n{also\n", encoding: "utf8" }).stdout.trim();
	const sub = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${bad}\tlog.jsonl\n`, encoding: "utf8" }).stdout.trim();
	const tree = spawnSync("git", ["-C", a, "mktree"], { input: `040000 tree ${sub}\tkaty\n`, encoding: "utf8" }).stdout.trim();
	const commit = spawnSync("git", ["-C", a, "commit-tree", tree], { input: "bad\n", encoding: "utf8" }).stdout.trim();
	sh(a, "push", "-q", "origin", `${commit}:refs/nosedive/pilot/test-pilot/state`);
	const before = log(a);
	const restored = await on.a("restore-state");
	assert.equal(restored.written, false);
	assert.match(String(restored.kept), /isn't valid/);
	assert.equal(log(a), before);
});

test("never an empty or smaller conversation over the state's, but for deleted threads", async () => {
	const { remote, a, b, on } = machines();
	const told = await on.a("tell", { text: "keep this thread", pilot: "test-pilot" });
	await on.a("tell", { text: "and this one", pilot: "test-pilot" });
	await on.a("save-state");
	// Machine b has nothing: its save merges and loses nothing.
	await on.b("save-state");
	assert.match(stateLog(remote), /keep this thread/);
	assert.match(stateLog(remote), /and this one/);
	// A deleted thread is the one thing that leaves, on both machines.
	startApp(a);
	await on.a("connect", { session: "s1" });
	await on.a("close", { session: "s1", thread: told.thread });
	await on.a("delete", { thread: told.thread, pilot: "test-pilot" });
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
	const m = (id: string, at: string, thread?: string) => ({ kind: "message", id, at, from: "pilot", text: id, user: "test-pilot", ...(thread ? { thread } : {}) }) as KatyEvent;
	const t = "00000000-0000-4000-8000-000000000001";
	const a = [m(t, "1"), m("x", "3")];
	const b = [m(t, "1"), m("y", "2"), m("z", "4", t), { kind: "read", at: "5", ids: ["x"], link: "l" } as KatyEvent];
	assert.deepEqual(mergeLogs(a, b).map((event) => (event as { id?: string }).id ?? event.kind), [t, "y", "x", "z", "read"]);
	const tomb = { kind: "thread", id: "d", at: "6", thread: t, action: "deleted", by: "pilot" } as KatyEvent;
	assert.deepEqual(mergeLogs([...a, tomb], b).map((event) => (event as { id?: string }).id ?? event.kind), ["y", "x", "read", "d"]);
});

test("the pilot comes from the katy:pilot doc by git email, or from config or env; the ref prefix is configurable", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const none = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" };
	await assert.rejects(stateConfig(hero, none), (error: { code?: string }) => error.code === "no-pilot");
	sh(dir, "config", "user.email", "Test-Pilot@Example.com");
	writeFileSync(join(dir, "kb", "test-pilot.md"), "---\nkind: pilot\nid: 01a25325-0000-7000-8000-0000000000aa\nname: other-pilot\nscopes:\n  - 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1:\n      canonical: true\n      schema: 9b27877fab95\nmeta:\n  git-email: test-pilot@example.com\n---\n\n# Test Pilot\n");
	assert.deepEqual(await stateConfig(hero, none), { pilot: "other-pilot", ref: "refs/nosedive/pilot/other-pilot/state", remote: "origin" });
	mkdirSync(join(dir, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(dir, ".nosedive", "local", "config.yaml"), "katy:\n  state-pilot: test-pilot\n  state-ref: refs/nosedive/team/<pilot>/katy\n  state-remote: upstream\n");
	assert.deepEqual(await stateConfig(hero, none), { pilot: "test-pilot", ref: "refs/nosedive/team/test-pilot/katy", remote: "upstream" });
	assert.equal((await stateConfig(hero, { ...none, KATY_STATE_PILOT: "other", KATY_STATE_REF: "refs/x/<pilot>" })).ref, "refs/x/other");
	assert.equal((await stateConfig(hero, none, async () => "plugged")).pilot, "test-pilot", "config wins over a resolver");
	writeFileSync(join(dir, ".nosedive", "local", "config.yaml"), "");
	assert.equal((await stateConfig(hero, none, async () => "plugged")).pilot, "plugged");
});

const REF = "refs/nosedive/pilot/test-pilot/state";
/** A git call's raw stdout: bytes, never decoded. */
const raw = (dir: string, args: string[], input?: string | Buffer) => {
	const res = spawnSync("git", ["-C", dir, ...args], { input });
	assert.equal(res.status, 0, String(res.stderr));
	return res.stdout as Buffer;
};
const put = (dir: string, bytes: string | Buffer) => raw(dir, ["hash-object", "-w", "--stdin"], bytes).toString().trim();
const mktree = (dir: string, lines: string[]) => raw(dir, ["mktree"], lines.map((line) => `${line}\n`).join("")).toString().trim();
const commitTree = (dir: string, tree: string, ...parents: string[]) =>
	raw(dir, ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent])], "state\n").toString().trim();
/** Every entry of a commit's tree, recursively: `<mode> <type> <oid>\t<path>`. */
const entries = (dir: string, commit: string) => sh(dir, "ls-tree", "-r", commit).split("\n");
const said = (text: string) => parseLog(text).events.flatMap((event) => event.kind === "message" ? [event.id] : []);

/**
 * Runs `body` with a `git` first on PATH that logs every call and, on the first push, lets a competing writer move the
 * remote's ref from `from` to `to` before the real push runs: so this save's fetch saw `from`, and its push meets `to`.
 * Nothing in katy knows: it runs git as always.
 */
async function racing<T>(remote: string, from: string, to: string, body: () => Promise<T>) {
	const dir = tempDir("katy-git-shim-");
	const logFile = join(dir, "calls.log");
	const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
	writeFileSync(join(dir, "git"), [
		"#!/bin/sh",
		`real='${real}'`,
		`log='${logFile}'`,
		"printf 'call %s\\n' \"$*\" >> \"$log\"",
		"case \" $* \" in *' push '*)",
		`  if [ ! -e "$log.raced" ]; then : > "$log.raced"; "$real" -C '${remote}' update-ref '${REF}' '${to}' '${from}' || exit 99; fi`,
		"  \"$real\" \"$@\" 2> \"$log.err\"; code=$?",
		"  cat \"$log.err\" >&2",
		"  { printf 'exit %s\\n' \"$code\"; sed 's/^/stderr /' \"$log.err\"; } >> \"$log\"",
		"  exit $code;;",
		"esac",
		"exec \"$real\" \"$@\"",
		"",
	].join("\n"), { mode: 0o755 });
	const path = process.env.PATH;
	process.env.PATH = `${dir}:${path}`;
	try {
		return { result: await body(), calls: readFileSync(logFile, "utf8") };
	} finally {
		process.env.PATH = path;
	}
}

test("a push rejected because another writer moved the ref between fetch and push fetches, merges and pushes again: each event once, others' entries kept byte for byte with their mode, never forced", async () => {
	const { remote, a, b, on } = machines();
	// Others' entries on the pilot's ref: the bridge's chat, a binary file and an executable.
	const binary = Buffer.from([0x00, 0xff, 0xfe, 0xc3, 0x28, 0x0d, 0x0a, 0x80, 0xe2, 0x82]);
	const bin = mktree(a, [`100644 blob ${put(a, binary)}\tblob.bin`, `100755 blob ${put(a, "#!/bin/sh\necho one\n")}\trun.sh`]);
	const first = commitTree(a, mktree(a, [`040000 tree ${bin}\tbin`, `100644 blob ${put(a, "{\"messages\":[]}\n")}\tbridge-chat.json`]));
	sh(a, "push", "-q", "origin", `${first}:${REF}`);
	await on.a("tell", { text: "a's first", pilot: "test-pilot" });
	await on.a("save-state");
	const fetched = sh(remote, "rev-parse", REF);

	// The competing writer, on the tip this save will fetch: b's own event added, the binary and the executable changed.
	await on.b("tell", { text: "the competing writer's", pilot: "test-pilot" });
	const theirLog = Buffer.concat([raw(remote, ["show", `${fetched}:${CONVERSATION}`]), readFileSync(join(b, ".nosedive", "local", "katy", "log.jsonl"))]);
	const binary2 = Buffer.from([0xde, 0xad, 0x00, 0xbe, 0xef, 0xf0, 0x9f, 0x98, 0x0a, 0xc0]);
	const bin2 = mktree(remote, [`100644 blob ${put(remote, binary2)}\tblob.bin`, `100755 blob ${put(remote, "#!/bin/sh\necho two\n")}\trun.sh`, `100755 blob ${put(remote, "#!/bin/sh\nexit 0\n")}\ttool`]);
	const katy = mktree(remote, [`100644 blob ${put(remote, theirLog)}\tlog.jsonl`]);
	const chat = sh(remote, "rev-parse", `${fetched}:bridge-chat.json`);
	const theirs = commitTree(remote, mktree(remote, [`040000 tree ${bin2}\tbin`, `100644 blob ${chat}\tbridge-chat.json`, `040000 tree ${katy}\tkaty`]), fetched);

	await on.a("tell", { text: "a's second", pilot: "test-pilot" });
	const { result: saved, calls } = await racing(remote, fetched, theirs, () => on.a("save-state", { reason: "race" }));

	// The first push really was rejected, as a non-fast-forward, not offline; a fetch came before the second, which went through.
	const pushes = [...calls.matchAll(/^call (.* push .*)\nexit (\d+)\n((?:stderr .*\n)*)/gm)].map(([, args, code, err]) => ({ args: args!, code: Number(code), err: err!.replace(/^stderr /gm, "") }));
	assert.equal(pushes.length, 2, calls);
	assert.notEqual(pushes[0]!.code, 0);
	assert.match(pushes[0]!.err, /\[rejected\][^]*(fetch first|non-fast-forward)/);
	assert.equal(pushFailure(pushes[0]!.err), "rejected");
	assert.equal(pushes[1]!.code, 0, pushes[1]!.err);
	const order = calls.split("\n").filter((line) => line.startsWith("call ")).map((line) => / (fetch|push) /.exec(line)?.[1]).filter(Boolean);
	assert.deepEqual(order, ["fetch", "push", "fetch", "push"]);
	// Never forced.
	for (const push of pushes) assert.doesNotMatch(push.args, /--force|\s-f\b|--mirror|\s\+\S*:/);
	assert.deepEqual([saved.changed, saved.pushed, saved.offline, saved.refused], [true, true, undefined, undefined]);

	// One commit on the competing writer's: nothing of theirs overwritten.
	const tip = sh(remote, "rev-parse", REF);
	assert.equal(saved.commit, tip);
	assert.equal(sh(remote, "rev-parse", `${tip}^`), theirs);
	assert.equal(sh(remote, "rev-list", "--count", tip), String(Number(sh(remote, "rev-list", "--count", theirs)) + 1));

	// Each event saved once; the no-shrink guard holds over what they pushed.
	const finalLog = raw(remote, ["show", `${tip}:${CONVERSATION}`]).toString("utf8");
	const ids = said(finalLog);
	assert.equal(ids.length, 3);
	assert.equal(new Set(ids).size, 3);
	for (const text of ["a's first", "a's second", "the competing writer's"]) assert.equal(finalLog.split(text).length, 2, text);
	const theirEvents = parseLog(theirLog.toString("utf8")).events;
	assert.equal(guardLog(parseLog(finalLog).events, theirEvents), null);
	for (const id of said(theirLog.toString("utf8"))) assert.ok(ids.includes(id));

	// Every entry but the conversation exactly as they left it: object id and mode, bytes and all.
	const others = (commit: string) => entries(remote, commit).filter((line) => !line.endsWith(`\t${CONVERSATION}`));
	assert.deepEqual(others(tip), others(theirs));
	assert.ok(others(tip).includes(`100755 blob ${sh(remote, "rev-parse", `${theirs}:bin/run.sh`)}\tbin/run.sh`));
	assert.ok(others(tip).includes(`100755 blob ${sh(remote, "rev-parse", `${theirs}:bin/tool`)}\tbin/tool`));
	assert.ok(raw(remote, ["cat-file", "blob", `${tip}:bin/blob.bin`]).equals(binary2));
});

test("a conversation past 64 KB full of multi-byte characters saves and restores intact", async () => {
	const { remote, a, b, on } = machines();
	const texts = Array.from({ length: 120 }, (_, at) => `${at}: “curly” ‘quotes’ — em – en … ¿qué? 😀🚀👍🏽🇨🇦 `.repeat(12).trim());
	for (const text of texts) await on.a("tell", { text, pilot: "test-pilot" });
	assert.ok(Buffer.byteLength(log(a)) > 64 * 1024, `the log is ${Buffer.byteLength(log(a))} bytes`);
	await on.a("save-state");
	const saved = raw(remote, ["show", `${REF}:${CONVERSATION}`]).toString("utf8");
	assert.ok(!saved.includes("�"));
	const textsOf = (text: string) => parseLog(text).events.flatMap((event) => event.kind === "message" ? [event.text] : []);
	assert.deepEqual(textsOf(saved), texts);
	const restored = await on.b("restore-state");
	assert.equal(restored.added, texts.length * 2, "each message and its thread's tag");
	assert.deepEqual(textsOf(log(b)), texts);
	assert.ok(!log(b).includes("�"));
	// A save over it, with nothing new, finds the two the same: no commit.
	assert.equal((await on.b("save-state")).changed, false);
});

test("a push the remote refuses for good is reported as refused, not offline, and leaves no local commit behind", async () => {
	const { remote, a, on } = machines();
	await on.a("tell", { text: "saved", pilot: "test-pilot" });
	await on.a("save-state");
	const before = sh(a, "rev-parse", REF);
	const hook = join(remote, "hooks", "pre-receive");
	writeFileSync(hook, "#!/bin/sh\necho \"refs/nosedive/pilot/test-pilot/state is protected\" >&2\nexit 1\n", { mode: 0o755 });
	await on.a("tell", { text: "not yet saved", pilot: "test-pilot" });
	await assert.rejects(on.a("save-state"), (error: { code?: string; message: string }) => error.code === "refused" && /protected|declined/.test(error.message));
	await assert.rejects(on.a("save-state"), (error: { code?: string }) => error.code === "refused");
	assert.equal(sh(a, "rev-parse", REF), before, "no commit piles up locally");
	assert.equal(sh(remote, "rev-parse", REF), before);
	// Once the remote takes it again, the next save goes through.
	rmSync(hook);
	const saved = await on.a("save-state");
	assert.deepEqual([saved.changed, saved.pushed, sh(remote, "rev-parse", `${REF}^`)], [true, true, before]);
	// Unreachable is still offline: the commit kept locally for the next save.
	sh(a, "remote", "set-url", "origin", join(remote, "gone"));
	await on.a("tell", { text: "offline", pilot: "test-pilot" });
	const offline = await on.a("save-state");
	assert.deepEqual([offline.offline, offline.pushed, offline.refused, sh(a, "rev-parse", REF)], [true, false, undefined, offline.commit]);
	// How push failures read.
	assert.equal(pushFailure(" ! [rejected]        abc -> refs/x (fetch first)\nerror: failed to push some refs"), "rejected");
	assert.equal(pushFailure(" ! [remote rejected] abc -> refs/x (cannot lock ref 'refs/x': is at 1 but expected 2)"), "rejected");
	assert.equal(pushFailure(" ! [remote rejected] abc -> refs/x (protected branch hook declined)"), "refused");
	assert.equal(pushFailure("ERROR: Permission to KnowBoss/x.git denied to test-pilot.\nfatal: Could not read from remote repository."), "refused");
	assert.equal(pushFailure("remote: error: GH006: Protected branch update failed"), "refused");
	assert.equal(pushFailure("fatal: unable to access 'https://github.com/x/': Could not resolve host: github.com"), "offline");
	assert.equal(pushFailure("ssh: connect to host github.com port 22: Network is unreachable\nfatal: Could not read from remote repository."), "offline");
});

test("a machine with no git identity still saves: the state commit is made as the pilot", async () => {
	const { remote, a, on } = machines();
	const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
	process.env.GIT_CONFIG_GLOBAL = "/dev/null";
	process.env.GIT_CONFIG_NOSYSTEM = "1";
	try {
		sh(a, "config", "user.useConfigOnly", "true");
		sh(a, "config", "--unset", "user.email");
		sh(a, "config", "--unset", "user.name");
		assert.notEqual(spawnSync("git", ["-C", a, "var", "GIT_COMMITTER_IDENT"]).status, 0, "no identity here");
		await on.a("tell", { text: "from a bare machine", pilot: "test-pilot" });
		const result = await on.a("save-state", { reason: "test" });
		assert.deepEqual([result.changed, result.pushed], [true, true]);
		assert.equal(sh(remote, "log", "-1", "--format=%an <%ae>", "refs/nosedive/pilot/test-pilot/state"), "test-pilot <test-pilot@katy.invalid>");
	} finally {
		for (const [key, value] of [["GIT_CONFIG_GLOBAL", saved.global], ["GIT_CONFIG_NOSYSTEM", saved.nosystem]] as const) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});
