import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { buildFile, fold, notReady, type BuildEvent } from "./build.ts";
import { scrubJsonl, scrubText } from "./live-state.ts";
import { runCommand } from "./commands.ts";
import { findHero } from "./hero.ts";
import { PLAYBOOK } from "./playbook.ts";
import { makeHero, tempDir } from "./test-hero.ts";

const sh = (dir: string, ...args: string[]) => {
	const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(res.status, 0, res.stderr);
	return res.stdout.trim();
};
const REF = "refs/nosedive/pilot/test-pilot/state";

test("a build record rides the pilot's state ref: saved on one machine, restored on another, scrubbed of machine-local lines", async () => {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = tempDir("katy-hero-b-");
	assert.equal(spawnSync("git", ["clone", "-q", remote, b]).status, 0);
	for (const dir of [a, b]) {
		sh(dir, "config", "user.email", "pilot@example.com");
		sh(dir, "config", "user.name", "Pilot");
	}
	const home = { a: tempDir("katy-home-a-"), b: tempDir("katy-home-b-") };
	const env = (side: "a" | "b") => ({ ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot", NOSEDIVE_USER_DIR: home[side] });
	const on = (dir: string, side: "a" | "b") => async (name: string, params: Record<string, unknown> = {}) => (await runCommand(name, params, { cwd: dir, env: env(side) })) as Record<string, any>;
	const A = on(a, "a");
	const B = on(b, "b");

	const { id } = (await A("build", { step: "start", thing: "a hello action", session: "s1" })).build;
	await A("build", { step: "note", id, what: "decision", text: "call it hello", by: "Test Pilot" });
	await A("build", { step: "note", id, what: "difit", text: "http://localhost:4966/" });
	const saved = await A("state", { step: "save", reason: "test" });
	assert.ok(saved.files.includes(`katy/builds/${id}.jsonl`), JSON.stringify(saved.files));
	const onRef = sh(remote, "show", `${REF}:katy/builds/${id}.jsonl`);
	assert.match(onRef, /call it hello/);
	assert.doesNotMatch(onRef, /localhost/, "a machine-local line never reaches the ref");

	await B("state", { step: "restore" });
	const there = (await B("build", { step: "show", id })).build;
	assert.deepEqual([there.thing, there.decisions[0].by, there.difit], ["a hello action", "Test Pilot", "<machine-local>"], "the difit event kept, its value redacted");
	assert.deepEqual((await B("build", { step: "list" })).builds.map((one: { id: string }) => one.id), [id]);

	// Removed here once closed and pruned: the next save drops it from the ref, as with a removed worktree's context.
	rmSync(buildFile(findHero(a, env("a")), id));
	await A("state", { step: "save", reason: "test" });
	assert.doesNotMatch(sh(remote, "ls-tree", "-r", "--name-only", REF), /katy\/builds\//);
});

/** Two clones of one hero on a bare remote, each with its own katy home, and a katy:* caller for each. */
function twoMachines() {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = tempDir("katy-hero-b-");
	assert.equal(spawnSync("git", ["clone", "-q", remote, b]).status, 0);
	for (const dir of [a, b]) {
		sh(dir, "config", "user.email", "pilot@example.com");
		sh(dir, "config", "user.name", "Pilot");
	}
	const home = { a: tempDir("katy-home-a-"), b: tempDir("katy-home-b-") };
	const env = (side: "a" | "b") => ({ ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot", NOSEDIVE_USER_DIR: home[side] });
	type Run = (name: string, params: Record<string, unknown>, env: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<unknown>;
	const on = (dir: string, side: "a" | "b", run: Run = runCommand as Run) => async (name: string, params: Record<string, unknown> = {}) => (await run(name, params, { cwd: dir, env: env(side) })) as Record<string, any>;
	return { remote, a, b, env, on };
}

test("a build whose text names a port survives the state ref whole: scrubbed field by field, every event kept", async () => {
	const { remote, a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	// Started at 2026-12-18T08:00:04.242Z, whose ms (the start event's seq) hold the port's and the pid's digits: a number
	// that happens to contain them is no machine-local value, only a field naming them is.
	const started = 1_797_580_804_242;
	assert.equal(new Date(started).toISOString(), "2026-12-18T08:00:04.242Z");
	const { id } = (await runCommand("build", { step: "start", thing: "serve hello on port 8080", session: "s1" }, { cwd: a, env: { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" }, now: () => started })).build as { id: string };
	await A("build", { step: "note", id, what: "decision", text: "keep port 8080, the app's", by: "Test Pilot" });
	await A("build", { step: "note", id, what: "log", text: "ran it from /tmp/hello-run, pid 4242" });
	await A("state", { step: "save", reason: "test" });
	const onRef = sh(remote, "show", `${REF}:katy/builds/${id}.jsonl`);
	assert.equal(onRef.split("\n").length, 3, "every event is on the ref: start, decision, log");
	assert.match(onRef, new RegExp(`"seq":${started}`), "the seq holding 8080 and 4242 is on the ref");
	const values = onRef.split("\n").flatMap((line) => Object.values(JSON.parse(line) as Record<string, unknown>).filter((value): value is string => typeof value === "string"));
	assert.deepEqual(values.filter((value) => /\b(?:8080|4242)\b|\/tmp\//.test(value)), [], "no machine-local value reaches the ref");
	await B("state", { step: "restore" });
	const there = (await B("build", { step: "show", id })).build;
	assert.equal(there.thing, "<machine-local>", "the value naming a port is redacted whole; the start event stays");
	assert.deepEqual([there.decisions[0].text, there.decisions[0].by], ["<machine-local>", "Test Pilot"]);
	assert.deepEqual(there.log.map((one: { text: string }) => one.text), ["<machine-local>"]);
	assert.deepEqual((await B("build", { step: "list" })).builds.map((one: { id: string }) => one.id), [id]);
});

/**
 * An older katy, from before build records: this katy's lib/katy copied, with live-state's three build hooks taken out
 * (`managed`, `localPath` and `gather` as they were), so the state ref's `katy/builds/` is not its to manage.
 */
async function olderKaty(): Promise<typeof runCommand> {
	const here = import.meta.dirname;
	const dir = tempDir("katy-older-");
	for (const name of readdirSync(here)) if (name.endsWith(".ts") && !name.endsWith(".test.ts")) copyFileSync(join(here, name), join(dir, name));
	let live = readFileSync(join(dir, "live-state.ts"), "utf8");
	const cut = (re: RegExp) => {
		assert.match(live, re, `the older katy's live-state needs ${re}`);
		live = live.replace(re, "");
	};
	cut(/ \|\| BUILD\.test\(path\)/);
	cut(/\tconst build = BUILD\.exec\(path\)\?\.\[1\];\n\tif \(build\) return [^\n]+\n/);
	cut(/\tconst builds = join\(hero\.local, "katy", "builds"\);\n\ttry \{\n[\s\S]*?\n\t\} catch \(error\) \{\n\t\tif \(!missing\(error\)\) unreadable\(builds, error\);\n\t\}\n/);
	writeFileSync(join(dir, "live-state.ts"), live);
	// Nor did it mark its syncs as a build-keeping katy's.
	const state = readFileSync(join(dir, "state.ts"), "utf8");
	assert.match(state, /, builds: true \}/);
	writeFileSync(join(dir, "state.ts"), state.replace(", builds: true }", " }"));
	return ((await import(join(dir, "commands.ts"))) as { runCommand: typeof runCommand }).runCommand;
}

test("an older katy restores and saves a ref holding katy/builds/: it leaves the record alone, and a newer katy still reads it whole", async () => {
	const { remote, a, b, on } = twoMachines();
	const A = on(a, "a");
	const older = on(b, "b", (await olderKaty()) as Parameters<typeof on>[2]);
	const { id } = (await A("build", { step: "start", thing: "serve hello on port 8080" })).build;
	await A("build", { step: "note", id, what: "decision", text: "call it hello", by: "Test Pilot" });
	await A("state", { step: "save", reason: "test" });
	const before = sh(remote, "rev-parse", `${REF}:katy/builds/${id}.jsonl`);
	const restored = await older("state", { step: "restore" });
	assert.equal(JSON.stringify(restored).includes("katy/builds/"), false, "the older katy doesn't place it");
	assert.throws(() => readdirSync(join(b, ".nosedive", "local", "katy", "builds")), "nor writes it on its machine");
	writeFileSync(join(b, ".nosedive", "local", "BRAIN.md"), "# Brain\n\n- the older katy's note\n");
	const saved = await older("state", { step: "save", reason: "test" });
	assert.equal(saved.changed, true);
	assert.equal(sh(remote, "rev-parse", `${REF}:katy/builds/${id}.jsonl`), before, "carried over untouched by its save");
	// The same machine, upgraded to this katy: its sync base holds the record (the older katy carried it), its files never
	// did, so its restore writes it; and its next save keeps it on the ref.
	const B = on(b, "b");
	await B("state", { step: "restore" });
	const back = (await B("build", { step: "show", id })).build;
	assert.deepEqual([back.thing, back.decisions[0].text], ["<machine-local>", "call it hello"]);
	await B("state", { step: "save", reason: "test" });
	assert.equal(sh(remote, "rev-parse", `${REF}:katy/builds/${id}.jsonl`), before);
});

test("ready refuses a PR whose check failed, a check with no verdict, and a closed build; only ready marks a build ready", async () => {
	const hero = makeHero();
	const run = (params: Record<string, unknown>) => runCommand("build", params, { cwd: hero }).catch((error: { code: string; message: string; details?: { missing: string[] } }) => ({ error }));
	const { id } = ((await run({ step: "start", thing: "x" })) as { build: { id: string } }).build;
	const url = "https://github.com/o/r/pull/1";
	assert.equal(((await run({ step: "note", id, what: "pr", text: url, check: "checker: 3 findings" })) as any).error.code, "invalid", "a check says pass or fail first");
	await run({ step: "note", id, what: "pr", text: url, state: "draft", proof: "inline", check: "FAIL: 3 tests" });
	await run({ step: "note", id, what: "look", text: "the output" });
	const refused = (await run({ step: "ready", id })) as any;
	assert.equal(refused.error.code, "not-ready");
	assert.deepEqual(refused.error.details.missing, [`${url}'s check didn't pass (FAIL: 3 tests): fix it, then \`katy:build note ${id} pr ${url} --check "pass: <what ran>"\``]);
	// A status note can't say ready, nor can a hand-written one in the record.
	const noted = (await run({ step: "note", id, what: "status", text: "ready" })) as any;
	assert.equal(noted.error.code, "invalid");
	assert.match(noted.error.message, new RegExp(`katy:build ready ${id}`));
	appendFileSync(buildFile(findHero(hero), id), `${JSON.stringify({ at: new Date().toISOString(), op: "note", what: "status", text: "ready" })}\n`);
	assert.notEqual(((await run({ step: "show", id })) as any).build.status, "ready");
	assert.equal(((await run({ step: "note", id, what: "status", text: "done" })) as any).error.code, "invalid", "close marks it done");
	await run({ step: "note", id, what: "pr", text: url, check: "pass: 3 tests fixed, CI green" });
	assert.equal(((await run({ step: "ready", id })) as any).build.status, "ready");
	// A closed build is never ready, even with something missing: `closed` comes first.
	const { id: other } = ((await run({ step: "start", thing: "y" })) as { build: { id: string } }).build;
	await run({ step: "close", id: other, reason: "dropped" });
	assert.equal(((await run({ step: "ready", id: other })) as any).error.code, "closed");
});

test("placeholder Proof (no, none, n/a, empty) and a pass that names nothing it ran are refused, and never make a build ready", async () => {
	const hero = makeHero();
	const run = (params: Record<string, unknown>) => runCommand("build", params, { cwd: hero }).catch((error: { code: string; message: string; details?: { missing: string[] } }) => ({ error }));
	const { id } = ((await run({ step: "start", thing: "x" })) as { build: { id: string } }).build;
	const url = "https://github.com/o/r/pull/1";
	for (const proof of ["no", "None", "n/a", "N/A", "na", "todo", "TBD", "-", "?", " ", ""]) {
		const noted = (await run({ step: "note", id, what: "pr", text: url, proof, check: "pass: npm test" })) as any;
		assert.equal(noted.error?.code, "invalid", `--proof ${JSON.stringify(proof)} is refused`);
	}
	for (const check of ["pass", "pass:", "PASS: ", "pass -", " "]) {
		const noted = (await run({ step: "note", id, what: "pr", text: url, proof: "inline", check })) as any;
		assert.equal(noted.error?.code, "invalid", `--check ${JSON.stringify(check)} is refused`);
	}
	assert.equal(((await run({ step: "note", id, what: "pr", text: url, proof: true })) as any).error?.code, "invalid", "a bare --proof is refused");
	// A fail needs no reason; real Proof ("inline", a url, a word like "nobody's" that only starts like "no") is taken.
	assert.equal(((await run({ step: "note", id, what: "pr", text: url, check: "fail" })) as any).error, undefined);
	assert.equal(((await run({ step: "note", id, what: "pr", text: url, proof: "nobody's moot: https://example.com/proof" })) as any).error, undefined);
	// One written by hand, or by an older katy, into the record: still no Proof, still no pass.
	appendFileSync(buildFile(findHero(hero), id), `${JSON.stringify({ id: "hand-written-1", seq: Date.now() + 60_000, at: new Date().toISOString(), op: "note", what: "pr", text: url, proof: "none", check: "pass:" })}\n`);
	await run({ step: "note", id, what: "look", text: "the output" });
	const refused = (await run({ step: "ready", id })) as any;
	assert.equal(refused.error.code, "not-ready");
	assert.equal(refused.error.details.missing.length, 2);
	assert.match(refused.error.details.missing[0], /has no Proof/);
	assert.match(refused.error.details.missing[1], /check didn't pass \(pass:\)/);
	await run({ step: "note", id, what: "pr", text: url, proof: "inline", check: "pass: npm test, CI green" });
	assert.equal(((await run({ step: "ready", id })) as any).build.status, "ready");
});

test("refusal hints are runnable: each names katy:build note with the build's id", async () => {
	const hero = makeHero();
	const run = (params: Record<string, unknown>) => runCommand("build", params, { cwd: hero }).catch((error: { details: { missing: string[] } }) => error);
	const { id } = ((await run({ step: "start", thing: "x" })) as { build: { id: string } }).build;
	await run({ step: "note", id, what: "pr", text: "u1", state: "draft" });
	await run({ step: "note", id, what: "question", text: "which name?" });
	await run({ step: "note", id, what: "friction", text: "slow", owner: "katy" });
	const missing = ((await run({ step: "ready", id })) as { details: { missing: string[] } }).details.missing;
	assert.equal(missing.length, 5);
	for (const item of missing) assert.match(item, new RegExp(`\`katy:build note ${id} (pr u1|question q1|friction f1|look) `), item);
});

test("text after a key updates that item, not a new one", async () => {
	const hero = makeHero();
	const run = async (params: Record<string, unknown>) => (await runCommand("build", params, { cwd: hero })) as any;
	const { id } = (await run({ step: "start", thing: "x" })).build;
	await run({ step: "note", id, what: "decision", text: "call it hello", by: "Ada" });
	const updated = await run({ step: "note", id, what: "decision", text: "d1 call it greet", by: "Test Pilot" });
	assert.equal(updated.key, "d1");
	assert.deepEqual(updated.build.decisions.map((d: { key: string; text: string; by: string }) => [d.key, d.text, d.by]), [["d1", "call it greet", "Test Pilot"]]);
	await run({ step: "note", id, what: "question", text: "which name?" });
	await run({ step: "note", id, what: "question", text: "q1 which name, hello or greet?" });
	const answered = await run({ step: "note", id, what: "question", text: "q1 greet", state: "answered" });
	assert.deepEqual(answered.build.questions.map((q: { text: string; state: string; answer: string }) => [q.text, q.state, q.answer]), [["which name, hello or greet?", "answered", "greet"]]);
	assert.equal((await run({ step: "note", id, what: "friction", text: "f2 nothing there" })).build.friction.length, 1, "no f2 yet: a new item");
});

test("two machines noting one build at once: the ref and both machines end with every event, none moved aside", async () => {
	const { remote, a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const { id } = (await A("build", { step: "start", thing: "x" })).build;
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	await A("build", { step: "note", id, what: "decision", text: "A-decision", by: "Ada" });
	await B("build", { step: "note", id, what: "log", text: "B-log" });
	await A("state", { step: "save", reason: "test" });
	const savedB = await B("state", { step: "save", reason: "test" });
	assert.equal(savedB.backedUp, undefined, "nothing kept aside");
	await A("state", { step: "save", reason: "test" });
	const onRef = sh(remote, "show", `${REF}:katy/builds/${id}.jsonl`);
	assert.match(onRef, /A-decision/);
	assert.match(onRef, /B-log/);
	assert.equal(onRef.split("\n").length, 3, "start, A's decision and B's log, once each");
	for (const side of [A, B]) {
		const build = (await side("build", { step: "show", id })).build;
		assert.deepEqual([build.decisions.map((d: { text: string }) => d.text), build.log.map((l: { text: string }) => l.text)], [["A-decision"], ["B-log"]]);
	}
	assert.equal(readdirSync(join(b, ".nosedive", "local", "katy", "builds")).filter((name) => name.includes(".local-")).length, 0);
});

test("two machines starting builds the same day mint different ids, and both builds reach the ref", async () => {
	const { remote, a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	const one = (await A("build", { step: "start", thing: "hello" })).build.id;
	const two = (await B("build", { step: "start", thing: "Hello!" })).build.id;
	assert.notEqual(one, two);
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "save", reason: "test" });
	await A("state", { step: "save", reason: "test" });
	const paths = sh(remote, "ls-tree", "-r", "--name-only", REF).split("\n").filter((path) => path.startsWith("katy/builds/"));
	assert.deepEqual(paths.sort(), [`katy/builds/${one}.jsonl`, `katy/builds/${two}.jsonl`].sort());
	assert.deepEqual((await A("build", { step: "list" })).builds.map((x: { thing: string }) => x.thing).sort(), ["Hello!", "hello"]);
});

test("a build id never carries the thing's text, so no pid or port reaches the ref's paths", async () => {
	const { remote, a, on } = twoMachines();
	const A = on(a, "a");
	const { id } = (await A("build", { step: "start", thing: "kill pid 48213 on localhost 5173" })).build;
	await A("state", { step: "save", reason: "test" });
	const paths = sh(remote, "ls-tree", "-r", "--name-only", REF);
	assert.match(paths, new RegExp(`katy/builds/${id}\\.jsonl`));
	assert.doesNotMatch(paths, /48213|5173/);
});

test("ready is cleared by a later failing check, a new question or a blocked dive", async () => {
	const hero = makeHero();
	const run = async (params: Record<string, unknown>) => (await runCommand("build", params, { cwd: hero })) as any;
	const { id } = (await run({ step: "start", thing: "x" })).build;
	const url = "https://github.com/o/r/pull/1";
	const ready = async () => {
		await run({ step: "note", id, what: "pr", text: url, state: "draft", proof: "inline", check: "pass: all green" });
		await run({ step: "note", id, what: "look", text: "the output" });
		assert.equal((await run({ step: "ready", id })).build.status, "ready");
	};
	await ready();
	assert.equal((await run({ step: "note", id, what: "pr", text: url, check: "fail: CI red" })).build.status, "checking");
	assert.deepEqual((await run({ step: "list" })).builds.map((x: { status: string }) => x.status), ["checking"]);
	await ready();
	assert.equal((await run({ step: "note", id, what: "question", text: "rename it?" })).build.status, "checking");
	await run({ step: "note", id, what: "question", text: "q1", state: "answered", by: "Test Pilot" });
	await ready();
	assert.equal((await run({ step: "note", id, what: "dive", text: "abc", state: "blocked" })).build.status, "checking");
	assert.equal((await run({ step: "note", id, what: "log", text: "still fine" })).build.status, "checking");
});

test("the scrub catches file:///tmp, path=/tmp and 0.0.0.0:port too", () => {
	const line = JSON.stringify({ at: "x", op: "note", what: "log", text: "open file:///tmp/run/out.html, path=/tmp/x, listening on 0.0.0.0:5173" });
	const out = scrubJsonl(line);
	assert.doesNotMatch(out, /\/tmp\/|5173/);
	assert.match(out, /<machine-local>/);
	assert.equal(scrubText("served at 0.0.0.0:8080\nkeep\nsee file:///tmp/a\npath=/tmp/b"), "keep");
});

test("after two machines' notes merge, a note on a key stays on its item, and ready re-checks the merged record", async () => {
	const { a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const { id } = (await A("build", { step: "start", thing: "x" })).build;
	const url = "https://github.com/o/r/pull/1";
	await A("build", { step: "note", id, what: "pr", text: url, state: "draft", proof: "inline", check: "pass: green" });
	await A("build", { step: "note", id, what: "look", text: "the output" });
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	await A("build", { step: "note", id, what: "friction", text: "A-friction", owner: "katy" });
	await B("build", { step: "note", id, what: "friction", text: "B-friction", owner: "katy" });
	await B("build", { step: "note", id, what: "friction", text: "f1", fix: "https://github.com/o/r/pull/B" });
	await A("build", { step: "note", id, what: "friction", text: "f1", state: "wontfix", why: "A's reason" });
	await B("build", { step: "note", id, what: "question", text: "rename it?" });
	// A thinks nothing is missing and marks it ready before B's question reaches it.
	await A("build", { step: "note", id, what: "friction", text: "f1", fix: "https://github.com/o/r/pull/A" });
	assert.equal((await A("build", { step: "ready", id })).build.status, "ready");
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "save", reason: "test" });
	await A("state", { step: "save", reason: "test" });
	for (const side of [A, B]) {
		const build = (await side("build", { step: "show", id })).build;
		const byText = Object.fromEntries(build.friction.map((f: { text: string; fix: string | null }) => [f.text, f.fix]));
		assert.deepEqual(byText, { "A-friction": "https://github.com/o/r/pull/A", "B-friction": "https://github.com/o/r/pull/B" });
		assert.equal(build.status, "checking", "B's open question takes the merged build out of ready");
	}
});

test("a closed build stays done whatever events come after its close; a decision may start with another kind's key", async () => {
	const at = (n: number) => `2026-12-09T00:00:0${n}.000Z`;
	const build = fold("x", [{ at: at(0), op: "start", thing: "t" }, { at: at(1), op: "close", reason: "merged" }, { at: at(2), op: "note", what: "status", text: "building" }, { at: at(3), op: "note", what: "log", text: "late" }]);
	assert.deepEqual([build.status, build.log.length, build.closed?.reason], ["done", 0, "merged"]);
	const hero = makeHero();
	const run = async (params: Record<string, unknown>) => (await runCommand("build", params, { cwd: hero })) as any;
	const { id } = (await run({ step: "start", thing: "x" })).build;
	assert.equal((await run({ step: "note", id, what: "decision", text: "q1 2027 is the target quarter" })).build.decisions[0].text, "q1 2027 is the target quarter");
});

test("the scrub redacts a whole value that names this machine, however it lists it", () => {
	for (const text of ["ports 3000 and 3001", "pids 123 456", "port: 8080/tcp and :9090", "open file:///tmp/a b", "see /private/tmp/moot-x/out.log", "log [/tmp/x]", "diff at http://myvm:4966/", "app at http://10.0.0.4:4966/x"]) {
		assert.equal(JSON.parse(scrubJsonl(JSON.stringify({ at: "x", op: "note", what: "log", text }))).text, "<machine-local>", text);
	}
	assert.equal(JSON.parse(scrubJsonl(JSON.stringify({ at: "x", op: "note", what: "log", text: "call it hello in 2026" }))).text, "call it hello in 2026");
});

test("a check's verdict survives the scrub; a targeted note merged in before its item waits for it", async () => {
	const { a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const { id } = (await A("build", { step: "start", thing: "x" })).build;
	await A("build", { step: "note", id, what: "pr", text: "https://github.com/o/r/pull/1", state: "draft", proof: "inline", check: "pass: moot in /tmp/moot-abc, npm test green" });
	await A("build", { step: "note", id, what: "look", text: "the output" });
	assert.equal((await A("build", { step: "ready", id })).build.status, "ready");
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	const there = (await B("build", { step: "show", id })).build;
	assert.deepEqual([there.prs[0].check, there.status], ["pass: <machine-local>", "ready"]);
	const at = (m: number) => `2026-12-09T10:0${m}:00.000Z`;
	const build = fold("x", [
		{ id: "s", at: at(0), op: "start", thing: "t" },
		{ id: "ans", at: at(4), op: "note", what: "question", text: "q1", state: "answered", by: "Test Pilot", target: "q1ev" },
		{ id: "q1ev", at: at(5), op: "note", what: "question", text: "which name?" },
	]);
	assert.deepEqual(build.questions.map((q) => [q.key, q.text, q.state, q.by]), [["q1", "which name?", "answered", "Test Pilot"]]);
});

test("a note or thing quoting a token header or cookie stays valid JSON on the ref and reaches the other machine", async () => {
	for (const text of ['curl -H "x-bridge-token: abc123" http://h/x', 'cookie "bridge_t_1=abc123"', 'say "token": "abc", \\ and \\"']) {
		const out = scrubJsonl(JSON.stringify({ at: "x", op: "note", what: "log", text }));
		assert.doesNotThrow(() => JSON.parse(out), out);
		assert.doesNotMatch(out, /abc123/);
	}
	const { remote, a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const { id } = (await A("build", { step: "start", thing: 'fix the "bridge_t_1=abc123" cookie check' })).build;
	await A("build", { step: "note", id, what: "log", text: 'checked with curl -H "x-bridge-token: abc123"' });
	await A("state", { step: "save", reason: "test" });
	assert.doesNotMatch(sh(remote, "show", `${REF}:katy/builds/${id}.jsonl`), /abc123/);
	await B("state", { step: "restore" });
	const there = (await B("build", { step: "show", id })).build;
	assert.equal(there.log.length, 1);
	assert.match(there.thing, /bridge_t_1=<redacted>/);
});

test("an event made after seeing another machine's sorts after it, whatever the clocks say: a later fail beats an earlier pass", async () => {
	const { a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const url = "https://github.com/o/r/pull/1";
	const { id } = (await A("build", { step: "start", thing: "x" })).build;
	// A's clock runs two minutes fast; B's is right.
	const fast = (await runCommand("build", { step: "note", id, what: "pr", text: url, state: "draft", proof: "inline", check: "pass: npm test" }, { cwd: a, env: { ...process.env, NOSEDIVE_HERO: "" }, now: () => Date.parse("2026-12-09T10:05:00Z") })) as any;
	assert.equal(fast.ok ?? true, true);
	await A("build", { step: "note", id, what: "look", text: "the output" });
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	await runCommand("build", { step: "note", id, what: "pr", text: url, check: "fail: CI red after rebase" }, { cwd: b, env: { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" }, now: () => Date.parse("2026-12-09T10:04:00Z") });
	await B("state", { step: "save", reason: "test" });
	await A("state", { step: "save", reason: "test" });
	for (const side of [A, B]) {
		const build = (await side("build", { step: "show", id })).build;
		assert.equal(build.prs[0].check, "fail: CI red after rebase");
	}
	await assert.rejects(runCommand("build", { step: "ready", id }, { cwd: a, env: { ...process.env, NOSEDIVE_HERO: "" } }), (e: { code: string }) => e.code === "not-ready");
});

test("concurrent notes on two machines sort by time: a later fail beats an earlier pass from the busier machine, and a check before a close stays", async () => {
	const { a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const url = "https://github.com/o/r/pull/1";
	const at = (hhmm: string) => () => Date.parse(`2026-12-09T${hhmm}:00Z`);
	const note = (dir: string, side: "a" | "b", now: () => number, params: Record<string, unknown>) => runCommand("build", { step: "note", ...params }, { cwd: dir, env: { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" }, now });
	const { id } = (await runCommand("build", { step: "start", thing: "x" }, { cwd: a, env: { ...process.env, NOSEDIVE_HERO: "" }, now: at("09:00") })).build as { id: string };
	await note(a, "a", at("09:01"), { id, what: "pr", text: url, state: "draft", proof: "inline" });
	await note(a, "a", at("09:02"), { id, what: "look", text: "the output" });
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	await note(b, "b", at("10:01"), { id, what: "log", text: "one" });
	await note(b, "b", at("10:02"), { id, what: "log", text: "two" });
	await note(b, "b", at("10:03"), { id, what: "pr", text: url, check: "pass: moot" });
	await note(a, "a", at("10:30"), { id, what: "pr", text: url, check: "fail: CI red on head" });
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "save", reason: "test" });
	await A("state", { step: "restore" });
	assert.equal((await A("build", { step: "show", id })).build.prs[0].check, "fail: CI red on head");
	await assert.rejects(runCommand("build", { step: "ready", id }, { cwd: a, env: { ...process.env, NOSEDIVE_HERO: "" } }), (e: { code: string }) => e.code === "not-ready");
	// A check B noted before A closed the build (neither had seen the other's) is kept: it came before the close.
	const { id: two } = (await runCommand("build", { step: "start", thing: "y" }, { cwd: a, env: { ...process.env, NOSEDIVE_HERO: "" }, now: at("11:00") })).build as { id: string };
	await note(a, "a", at("11:01"), { id: two, what: "pr", text: url, state: "draft" });
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	await note(b, "b", at("11:03"), { id: two, what: "pr", text: url, check: "pass: moot" });
	await runCommand("build", { step: "close", id: two, reason: "merged" }, { cwd: a, env: { ...process.env, NOSEDIVE_HERO: "" }, now: at("11:31") });
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "save", reason: "test" });
	await A("state", { step: "restore" });
	const closed = (await A("build", { step: "show", id: two })).build;
	assert.deepEqual([closed.prs[0].check, closed.status], ["pass: moot", "done"]);
});

test("a question answered with text keeps the question and records the answer; restore --force takes the ref's record", async () => {
	const hero = makeHero();
	const run = async (params: Record<string, unknown>) => (await runCommand("build", params, { cwd: hero })) as any;
	const { id } = (await run({ step: "start", thing: "x" })).build;
	await run({ step: "note", id, what: "question", text: "Name it hello or greet?" });
	const q = (await run({ step: "note", id, what: "question", text: "q1 greet", state: "answered", by: "Test Pilot" })).build.questions[0];
	assert.deepEqual([q.text, q.answer, q.state, q.by], ["Name it hello or greet?", "greet", "answered", "Test Pilot"]);
	assert.match((await run({ step: "show", id })).text, /q1 answered: Name it hello or greet\? Answer: greet \(Test Pilot\)/);
	const { a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const { id: x } = (await A("build", { step: "start", thing: "x" })).build;
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	await B("build", { step: "note", id: x, what: "log", text: "only on B" });
	await B("state", { step: "restore", force: true });
	assert.deepEqual((await B("build", { step: "show", id: x })).build.log, []);
});

test("the record scrub also catches macOS and Windows temp dirs, dev tunnels, a bare :port and an ssh port", () => {
	for (const text of ["ran in /var/folders/xy/T/katy-123/", "C:\\Users\\test-pilot\\AppData\\Local\\Temp\\x", "pass: moot at https://abc123-4966.uks1.devtunnels.ms/", "server listening on :3000", "ssh -p 2222 dev@10.0.0.4"]) {
		assert.equal(JSON.parse(scrubJsonl(JSON.stringify({ at: "x", op: "note", what: "log", text }))).text, "<machine-local>", text);
	}
});

test("the record scrub stays fast on a long value with no spaces, and catches a bare IP:port", () => {
	const blob = JSON.stringify({ at: "x", op: "note", what: "log", text: "a-".repeat(40_000) });
	const started = Date.now();
	scrubJsonl(blob);
	assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
	const host = JSON.stringify({ at: "x", op: "note", what: "log", text: "a.".repeat(20_000) + "devtunnels.ms" });
	const again = Date.now();
	assert.equal(JSON.parse(scrubJsonl(host)).text, "<machine-local>");
	assert.ok(Date.now() - again < 1000, `took ${Date.now() - again} ms`);
	assert.equal(JSON.parse(scrubJsonl(JSON.stringify({ at: "x", op: "note", what: "log", text: "dev server at 10.0.0.4:4966" }))).text, "<machine-local>");
});

test("a build record deleted here stays deleted through a restore and a save", async () => {
	const { remote, a, on } = twoMachines();
	const A = on(a, "a");
	const { id } = (await A("build", { step: "start", thing: "x" })).build;
	await A("build", { step: "close", id, reason: "merged" });
	await A("state", { step: "save", reason: "test" });
	rmSync(buildFile(findHero(a), id));
	await A("state", { step: "restore" });
	await A("state", { step: "save", reason: "test" });
	assert.doesNotMatch(sh(remote, "ls-tree", "-r", "--name-only", REF), new RegExp(id));
	assert.throws(() => readFileSync(buildFile(findHero(a), id)));
});

test("a question or friction may start with its own kind's key when no such item exists yet", async () => {
	const hero = makeHero();
	const run = async (params: Record<string, unknown>) => (await runCommand("build", params, { cwd: hero })) as any;
	const { id } = (await run({ step: "start", thing: "x" })).build;
	assert.deepEqual((await run({ step: "note", id, what: "question", text: "q1 or q2 launch?" })).build.questions.map((q: { key: string; text: string }) => [q.key, q.text]), [["q1", "q1 or q2 launch?"]]);
	assert.deepEqual((await run({ step: "note", id, what: "friction", text: "f5 key does nothing", owner: "katy" })).build.friction.map((f: { text: string }) => f.text), ["f5 key does nothing"]);
	await assert.rejects(runCommand("build", { step: "note", id, what: "friction", text: "f9", fix: "x" }, { cwd: hero }), (e: { code: string }) => e.code === "missing");
	const started = Date.now();
	scrubJsonl(JSON.stringify({ at: "x", op: "note", what: "log", text: "ssh ".repeat(80_000) }));
	assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
});

test("two PRs whose urls the scrub redacts stay two PRs on another machine, each needing its own Proof and check", async () => {
	const { a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const { id } = (await A("build", { step: "start", thing: "x" })).build;
	await A("build", { step: "note", id, what: "pr", text: "http://gitea.lan:3000/acme/app/pulls/4", state: "draft", proof: "inline", check: "pass: moot" });
	await A("build", { step: "note", id, what: "pr", text: "http://gitea.lan:3000/acme/app/pulls/5", state: "draft" });
	await A("build", { step: "note", id, what: "pr", text: "http://gitea.lan:3000/acme/app/pulls/4", state: "draft" });
	await A("build", { step: "note", id, what: "look", text: "the api" });
	await A("state", { step: "save", reason: "test" });
	await B("state", { step: "restore" });
	const there = (await B("build", { step: "show", id })).build;
	assert.equal(there.prs.length, 2);
	await assert.rejects(runCommand("build", { step: "ready", id }, { cwd: b, env: { ...process.env, NOSEDIVE_HERO: "" } }), (e: { code: string }) => e.code === "not-ready");
	// The same real url noted on both machines is still one PR.
	const one = fold("x", [
		{ id: "s", at: "2026-12-09T00:00:00.000Z", op: "start", thing: "t" },
		{ id: "p1", at: "2026-12-09T00:01:00.000Z", op: "note", what: "pr", text: "https://github.com/o/r/pull/1", fresh: true },
		{ id: "p2", at: "2026-12-09T00:02:00.000Z", op: "note", what: "pr", text: "https://github.com/o/r/pull/1", fresh: true, check: "pass: x" },
	]);
	assert.deepEqual(one.prs.map((pr) => [pr.url, pr.check]), [["https://github.com/o/r/pull/1", "pass: x"]]);
});

test("one PR noted on two machines before a sync is one PR, and both machines' notes on it land there", () => {
	const at = (m: number) => `2026-12-09T10:0${m}:00.000Z`;
	const url = "https://github.com/o/r/pull/7";
	const build = fold("x", [
		{ id: "s", at: at(0), op: "start", thing: "t" },
		{ id: "a1", seq: 1, at: at(1), op: "note", what: "pr", text: url, state: "draft", fresh: true },
		{ id: "b1", seq: 2, at: at(2), op: "note", what: "pr", text: url, state: "draft", fresh: true },
		{ id: "b2", seq: 3, at: at(3), op: "note", what: "pr", text: url, proof: "inline", check: "pass: moot", target: "b1" },
	]);
	assert.deepEqual(build.prs.map((pr) => [pr.url, pr.proof, pr.check]), [[url, "inline", "pass: moot"]]);
});

test("a restore then a save never drops another machine's newer worktree context from the ref", async () => {
	const { remote, a, b, on } = twoMachines();
	const A = on(a, "a");
	const B = on(b, "b");
	const add = (dir: string) => {
		const wt = join(dir, ".nosedive", "local", "feats", "foo");
		sh(dir, "worktree", "add", "-q", "-b", `foo-${dir.length}`, wt);
		mkdirSync(join(wt, ".nosedive", "local"), { recursive: true });
		return wt;
	};
	const wa = add(a);
	writeFileSync(join(wa, ".nosedive", "local", "CONTEXT.md"), "# foo\n\n- from A\n");
	await A("state", { step: "save", reason: "test" });
	const wb = add(b);
	await B("state", { step: "restore" });
	writeFileSync(join(wb, ".nosedive", "local", "CONTEXT.md"), "# foo\n\n- B's newer note\n");
	await B("state", { step: "save", reason: "test" });
	sh(a, "worktree", "remove", "--force", wa);
	await A("state", { step: "restore" });
	await A("state", { step: "save", reason: "test" });
	assert.match(sh(remote, "show", `${REF}:context/feats/foo.md`), /B's newer note/);
});

test("fold: keys update items in place, a cut-short line is skipped, and notReady names each gap", () => {
	const at = "2026-12-09T00:00:00.000Z";
	const events: BuildEvent[] = [
		{ at, op: "start", thing: "t", feat: "f" },
		{ at, op: "note", what: "question", text: "which name?" },
		{ at, op: "note", what: "dive", text: "abc123", state: "blocked", by: "ada-stone" },
		{ at, op: "note", what: "pr", text: "u1", state: "draft", proof: "inline" },
	];
	const build = fold("x", events);
	assert.deepEqual(notReady(build), [
		'u1 has no moot or check (`katy:build note x pr u1 --check "pass: <what ran>"`)',
		"question q1 is still open (`katy:build note x question q1 --state answered --by <who>`): which name?",
		"dive abc123 is blocked (`katy:build note x dive abc123 --state <state>` once it isn't)",
		"no summary of what to look at (`katy:build note x look <text>`)",
	]);
	const later = fold("x", [...events, { at, op: "note", what: "question", text: "q1", state: "answered", by: "Test Pilot" }, { at, op: "note", what: "pr", text: "u1", state: "closed" }]);
	assert.deepEqual([later.questions[0]!.state, later.questions[0]!.text, later.questions[0]!.by], ["answered", "which name?", "Test Pilot"]);
	assert.ok(notReady(later).includes("no PR yet (`katy:build note x pr <url> --state draft`)"), "a closed PR doesn't count");
});

test("a cut-short line in the record is skipped, not fatal", async () => {
	const hero = makeHero();
	const { id } = (await runCommand("build", { step: "start", thing: "t" }, { cwd: hero })).build as { id: string };
	const file = buildFile(findHero(hero), id);
	spawnSync("sh", ["-c", `printf '{"at":"x","op":"no' >> '${file}'`]);
	assert.match(readFileSync(file, "utf8"), /"op":"no$/);
	await runCommand("build", { step: "note", id, what: "log", text: "after" }, { cwd: hero });
	const shown = (await runCommand("build", { step: "show", id }, { cwd: hero })).build as { thing: string; log: { text: string }[] };
	assert.deepEqual([shown.thing, shown.log.map((one) => one.text)], ["t", ["after"]]);
});

test("the playbook teaches katy, build <thing>: shape if needed, subagents only, draft PRs with Proof and a check, one ready report, always-improve", () => {
	assert.match(PLAYBOOK, /\*\*"katy, build <thing>"\*\*/);
	assert.match(PLAYBOOK, /### "katy, build <thing>"/);
	for (const text of [
		/katy:build start/,
		/Shape it first/,
		/only questions that block/,
		/never build yourself/,
		/draft PR with `## Problem`, `## Value`,\s+`## Spec` and `## Proof`/,
		/`## Value`, `## Spec` \(what it does\) and `## Proof`/,
		/each PR's Value \(quoted\)/,
		/or a fresh checker subagent/,
		/without the pilot/,
		/katy:build ready/,
		/ready for you to look at/,
		/the pilot's own rules/,
		/always-improve/i,
		/friction/,
		/After a compaction, `katy:build list`/,
	]) assert.match(PLAYBOOK, text);
});

test("the playbook makes every PR katy or its agents open or update say its Value, and every merge ask quote it", () => {
	for (const text of [
		/\*\*Every PR says its Value\.\*\* Every PR you or your agents open or update carries a `## Value` section near the top,\s+beside Proof/,
		/what gets better and for whom, the pain it removes \(with evidence where there is some\) and the cost of\s+not merging/,
		/Say plainly when the value is low or the PR should be\s+closed/,
		/required whatever else is true, a Proof of n\/a included/,
		/`no Value`/,
		/`Value is empty`/,
		/Every merge ask quotes the PR's Value/,
		/Every merge ask quotes each PR's\s+`## Value`/,
	]) assert.match(PLAYBOOK, text);
});

test("the become-katy skill triggers on katy, build", () => {
	const skill = readFileSync(join(import.meta.dirname, "..", "..", "skills", "become-katy", "SKILL.md"), "utf8");
	assert.match(skill, /"katy, build <thing>"/);
});
