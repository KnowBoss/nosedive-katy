import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { reminder } from "./hooks.ts";
import { BRAIN, currentBrainEffort, editTree, machineLocal, mergeFiles, parseClaim, scrubText, switchBrain } from "./live-state.ts";
import { compactState, saveState, stateConfig } from "./state.ts";
import { makeHero } from "./test-hero.ts";

const sh = (dir: string, ...args: string[]) => {
	const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(res.status, 0, res.stderr);
	return res.stdout.trim();
};
const REF = "refs/nosedive/pilot/test-pilot/state";

/** Two clones of one hero (two machines, each with its own nosedive home) sharing a bare remote, the pilot named by env. */
function machines() {
	const remote = mkdtempSync(join(tmpdir(), "katy-remote-"));
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = mkdtempSync(join(tmpdir(), "katy-hero-b-"));
	assert.equal(spawnSync("git", ["clone", "-q", remote, b]).status, 0);
	// Each machine has a git identity (a CI runner has none) for the commits these tests make themselves.
	for (const dir of [a, b]) {
		sh(dir, "config", "user.email", "pilot@example.com");
		sh(dir, "config", "user.name", "Pilot");
	}
	const home = { a: mkdtempSync(join(tmpdir(), "katy-home-a-")), b: mkdtempSync(join(tmpdir(), "katy-home-b-")) };
	const env = (side: "a" | "b") => ({ ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot", NOSEDIVE_USER_DIR: home[side] });
	const run = (dir: string, side: "a" | "b") => async (name: string, params: Record<string, unknown> = {}) => (await runCommand(name, params, { cwd: dir, env: env(side) })) as Record<string, any>;
	/** An ad-hoc worktree of a hero, under its nosedive home, with a CONTEXT.md. */
	const worktree = (side: "a" | "b", name: string, context?: string) => {
		const dir = join(home[side], "worktrees", name);
		sh(side === "a" ? a : b, "worktree", "add", "-q", "--detach", dir);
		if (context !== undefined) {
			mkdirSync(join(dir, ".nosedive", "local"), { recursive: true });
			writeFileSync(join(dir, ".nosedive", "local", "CONTEXT.md"), context);
		}
		return dir;
	};
	return { remote, a, b, home, env, on: { a: run(a, "a"), b: run(b, "b") }, worktree };
}

const local = (dir: string, ...path: string[]) => join(dir, ".nosedive", "local", ...path);
const brainOf = (dir: string) => readFileSync(local(dir, "BRAIN.md"), "utf8");
const writeBrain = (dir: string, text: string) => {
	mkdirSync(local(dir), { recursive: true });
	writeFileSync(local(dir, "BRAIN.md"), text);
};
const files = (remote: string) => sh(remote, "ls-tree", "-r", "--name-only", REF).split("\n").sort();
const show = (remote: string, path: string) => sh(remote, "show", `${REF}:${path}`);
const count = (remote: string) => Number(sh(remote, "rev-list", "--count", REF));

const BRAIN_TEXT = `2026-12-09: katy rewrote this from CONTEXT.md.

## Open with these

- Ask about the deploy.

## Running

- brij on http://127.0.0.1:47123/?t=abcdefghijklmnop (pid 4242)
- scratch at /tmp/katy-scratch
- PR 21 is merged.

## Machine-local

- this laptop's pid 999 and port 5173
`;

test("a save on one machine and a restore on another give the same BRAIN.md, worktree contexts, claim and conversation", async () => {
	const { remote, a, b, on, worktree } = machines();
	writeBrain(a, BRAIN_TEXT);
	worktree("a", "wt1", "# wt1\n\n- doing the thing\n");
	await on.a("connect", { session: "s-a", harness: "claude-code" });
	await on.a("tell", { text: "from machine a", pilot: "test-pilot" });
	const saved = await on.a("state", { step: "save", reason: "test" });
	assert.equal(saved.changed, true);
	assert.deepEqual(files(remote), ["claim.json", "context/adhoc/wt1.md", "katy/BRAIN.md", "katy/log.jsonl"]);

	const wtB = worktree("b", "wt1");
	const restored = await on.b("state", { step: "restore" });
	assert.deepEqual(restored.files, { written: ["context/adhoc/wt1.md", "katy/BRAIN.md"].sort(), kept: [], unplaced: [], backedUp: [] });
	assert.equal(brainOf(b), scrubText(BRAIN_TEXT));
	assert.equal(brainOf(b), show(remote, BRAIN) + "\n");
	assert.equal(readFileSync(join(wtB, ".nosedive", "local", "CONTEXT.md"), "utf8"), "# wt1\n\n- doing the thing\n");
	assert.match(JSON.stringify(restored.claim), /"session":"s-a"/);
	assert.equal(restored.claim.mode, "chat");
	assert.match(readFileSync(local(b, "katy", "log.jsonl"), "utf8"), /from machine a/);

	// Nothing new: no commit.
	const before = count(remote);
	assert.equal((await on.a("state", { step: "save" })).changed, false);
	assert.equal((await on.b("state", { step: "save" })).changed, false);
	assert.equal(count(remote), before);
});

test("no secret or machine-local detail reaches the ref; a restore keeps this machine's machine-local sections", async () => {
	const { remote, a, b, on } = machines();
	mkdirSync(local(a, "brij"), { recursive: true });
	writeFileSync(local(a, "brij", "token"), "s3cr3t-brij-token-value\n");
	writeBrain(a, `${BRAIN_TEXT}\n## Standing\n\n- the token s3cr3t-brij-token-value never goes in\n`);
	await on.a("state", { step: "save" });
	const saved = show(remote, BRAIN);
	for (const leak of ["abcdefghijklmnop", "4242", "/tmp/", "Machine-local", "5173", "s3cr3t-brij-token-value"]) assert.ok(!saved.includes(leak), `${leak} stays off the ref`);
	assert.match(saved, /PR 21 is merged/);
	assert.match(saved, /## Standing/, "a section after the machine-local one is kept");

	writeBrain(b, "old\n\n## Machine-local\n\n- b's own notes\n");
	// b has a brain of its own and never synced: the state's is taken, b's kept aside.
	const first = (await on.b("state", { step: "restore" })).files;
	assert.deepEqual([first.written, first.kept, first.backedUp.length], [[BRAIN], [], 1]);
	assert.match(readFileSync(first.backedUp[0], "utf8"), /^old\n/);
	assert.match(brainOf(b), /PR 21 is merged[^]*## Machine-local\n\n- b's own notes/);
	assert.equal(machineLocal(brainOf(b)), "## Machine-local\n\n- b's own notes");
});

test("three-way: each machine's edits since its last sync win; one changed on both is kept unless forced; a removed worktree is pruned", async () => {
	const { remote, a, b, on, worktree } = machines();
	writeBrain(a, "v1\n");
	const wt = worktree("a", "gone", "# gone\n");
	await on.a("state", { step: "save" });
	await on.b("state", { step: "restore" });
	assert.equal(brainOf(b), "v1\n");

	writeBrain(b, "v2 from b\n");
	await on.b("state", { step: "save" });
	// a hasn't touched its brain since it synced: the restore takes b's.
	assert.deepEqual((await on.a("state", { step: "restore" })).files.written, [BRAIN]);
	assert.equal(brainOf(a), "v2 from b\n");

	// Both change it: a restore keeps this machine's, a save puts it over (the latest writer wins, as with the bridge).
	writeBrain(b, "v3 from b\n");
	await on.b("state", { step: "save" });
	writeBrain(a, "v3 from a\n");
	assert.deepEqual((await on.a("state", { step: "restore" })).files.kept, [BRAIN]);
	assert.equal(brainOf(a), "v3 from a\n");

	// A worktree removed here leaves the state on the next save.
	assert.ok(files(remote).includes("context/adhoc/gone.md"));
	sh(a, "worktree", "remove", "--force", wt);
	await on.a("state", { step: "save" });
	assert.ok(!files(remote).includes("context/adhoc/gone.md"));
	assert.equal(show(remote, BRAIN), "v3 from a");
});

test("migration, once: onboard reports the old CONTEXT.md and the ref's old contexts; the first save after BRAIN.md records them folded drops them, carrying the rest", async () => {
	const { remote, a, on } = machines();
	// The team bridge's state: its main-checkout contexts, its chat and its claim.
	const blob = (text: string) => spawnSync("git", ["-C", a, "hash-object", "-w", "--stdin"], { input: text, encoding: "utf8" }).stdout.trim();
	const effortTree = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${blob("effort ctx\n")}\tmain-checkout.md\n`, encoding: "utf8" }).stdout.trim();
	const context = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${blob("old ctx\n")}\tmain-checkout.md\n040000 tree ${effortTree}\tbridge-effort\n`, encoding: "utf8" }).stdout.trim();
	const tree = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${blob("{\"messages\":[]}\n")}\tbridge-chat.json\n040000 tree ${context}\tcontext\n`, encoding: "utf8" }).stdout.trim();
	const first = spawnSync("git", ["-C", a, "commit-tree", tree], { input: "bridge\n", encoding: "utf8" }).stdout.trim();
	sh(a, "push", "-q", "origin", `${first}:${REF}`);
	sh(a, "fetch", "-q", "origin", `+${REF}:${REF}`);
	mkdirSync(local(a), { recursive: true });
	writeFileSync(join(a, ".nosedive", "local", "CONTEXT.md"), "orchestrator: claude-code session x\n\n## Open with these\n\n- one\n");

	const onboard = await on.a("onboard");
	assert.equal(onboard.brain.oldContext, true);
	assert.deepEqual(onboard.brain.oldState.map((each: { path: string }) => each.path).sort(), ["context/bridge-effort/main-checkout.md", "context/main-checkout.md"]);
	assert.match(onboard.brain.oldState[0].show, /^git show refs\/nosedive\/pilot\/test-pilot\/state:context\//);

	// Not folded yet: nothing dropped.
	await on.a("tell", { text: "hello", pilot: "test-pilot" });
	const early = await on.a("state", { step: "save" });
	assert.equal(early.dropped, undefined);
	assert.ok(files(remote).includes("context/main-checkout.md"));

	// katy folds them into BRAIN.md, recording each fold, and retires the file: the next save drops the old paths, once.
	const folds = onboard.brain.oldState.map((each: { fold: string }) => each.fold).join("\n");
	writeBrain(a, `2026-12-09: katy folded CONTEXT.md in.\n\n## Open with these\n\n- one\n\n${folds}\n`);
	mkdirSync(local(a, "temp"), { recursive: true });
	renameSync(local(a, "CONTEXT.md"), local(a, "temp", "CONTEXT-retired.md"));
	const moved = await on.a("state", { step: "save" });
	assert.deepEqual(moved.dropped.sort(), ["context/bridge-effort/main-checkout.md", "context/main-checkout.md"]);
	assert.deepEqual(files(remote), ["bridge-chat.json", "katy/BRAIN.md", "katy/log.jsonl"]);
	assert.match(sh(remote, "log", "-1", "--format=%s", REF), /dropped .*context\/main-checkout.md/);
	assert.deepEqual((await on.a("onboard")).brain.oldState, []);

	// A bridge elsewhere writes it again: carried over now, never dropped twice.
	const again = sh(a, "rev-parse", REF);
	const re = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${blob("old ctx again\n")}\tmain-checkout.md\n`, encoding: "utf8" }).stdout.trim();
	const top = sh(a, "ls-tree", again).split("\n").filter((line) => !line.endsWith("\tcontext")).join("\n");
	const next = spawnSync("git", ["-C", a, "mktree"], { input: `${top}\n040000 tree ${re}\tcontext\n`, encoding: "utf8" }).stdout.trim();
	const bridged = spawnSync("git", ["-C", a, "commit-tree", next, "-p", again], { input: "bridge again\n", encoding: "utf8" }).stdout.trim();
	sh(a, "push", "-q", "origin", `${bridged}:${REF}`);
	await on.a("tell", { text: "more", pilot: "test-pilot" });
	const later = await on.a("state", { step: "save" });
	assert.equal(later.dropped, undefined);
	assert.ok(files(remote).includes("context/main-checkout.md"));
});

test("katy:connect refuses a session the ref's claim doesn't name, across machines; a take-over is recorded; disconnect frees it", async () => {
	const { remote, on } = machines();
	const a1 = await on.a("connect", { session: "s-a", harness: "claude-code" });
	assert.equal(a1.state.pushed, true);
	const claim = () => JSON.parse(show(remote, "claim.json"));
	assert.deepEqual([claim().session, claim().harness, claim().mode], ["s-a", "claude-code", "chat"]);

	await assert.rejects(on.b("connect", { session: "s-b", harness: "codex" }), (error: any) => error.code === "taken" && /claude-code session s-a/.test(error.message));
	const took = await on.b("connect", { session: "s-b", harness: "codex", "take-over": true });
	assert.equal(took.tookOver, "s-a");
	assert.deepEqual([claim().session, claim().tookOver.from.session, claim().tookOver.from.harness], ["s-b", "s-a", "claude-code"]);

	// The same session reconnecting keeps its claim and since.
	const since = claim().since;
	await on.b("connect", { session: "s-b", harness: "codex" });
	assert.equal(claim().since, since);

	await on.b("disconnect", { session: "s-b" });
	assert.ok(!files(remote).includes("claim.json"));
	await on.a("connect", { session: "s-a", harness: "claude-code" });
	assert.equal(claim().session, "s-a");
});

test("with no pilot, connect works and the state commands fail with no-pilot", async () => {
	const hero = makeHero();
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" };
	const connected = await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero, env });
	assert.equal(connected.state, null);
	await assert.rejects(runCommand("state", { step: "save" }, { cwd: hero, env }), (error: any) => error.code === "no-pilot");
});

test("compact replaces the ref's history with one commit of the same tree, refused when another save moved it", async () => {
	const { remote, a, on } = machines();
	writeBrain(a, "one\n");
	await on.a("state", { step: "save" });
	writeBrain(a, "two\n");
	await on.a("state", { step: "save" });
	const tree = sh(remote, "rev-parse", `${REF}^{tree}`);
	const compacted = await on.a("state", { step: "compact" });
	assert.deepEqual([compacted.dropped, count(remote), sh(remote, "rev-parse", `${REF}^{tree}`)], [1, 1, tree]);

	writeBrain(a, "three\n");
	await on.a("state", { step: "save" });
	const hero = findHero(a, { NOSEDIVE_HERO: "" });
	const config = await stateConfig(hero, { KATY_STATE_PILOT: "test-pilot" });
	const moved = await compactState(hero, heroChannel(hero), config, {
		beforePush: async () => {
			writeBrain(a, "four\n");
			await saveState(hero, heroChannel(hero), config, "racing");
		},
	});
	assert.match(moved.error!, /moved since it was fetched/);
	assert.equal(show(remote, BRAIN), "four");
});

test("an effort switch keeps the outgoing BRAIN.md as that effort's and puts the incoming one's in place", async () => {
	const { remote, a, b, on } = machines();
	const hero = findHero(a, { NOSEDIVE_HERO: "" });
	const save = () => on.a("state", { step: "save" });
	writeBrain(a, "main's brain\n");
	const out = await switchBrain(hero, "main", "bridge-ui", { save });
	assert.deepEqual([out.swapped, out.source], [true, "new"]);
	assert.match(brainOf(a), /effort bridge-ui/);
	assert.equal(currentBrainEffort(hero), "bridge-ui");
	await save();
	assert.equal(show(remote, "katy/efforts/main/BRAIN.md"), "main's brain");

	const back = await switchBrain(hero, "bridge-ui", "main", { save });
	assert.equal(back.source, "local");
	assert.equal(brainOf(a), "main's brain\n");
	assert.equal(existsSync(local(a, "katy", "efforts", "main")), false);
	await save();
	assert.deepEqual(files(remote).filter((path) => path.startsWith("katy/")), ["katy/BRAIN.md", "katy/efforts/bridge-ui/BRAIN.md"]);

	// Another machine with no copy of its own takes the incoming effort's brain from the state.
	const heroB = findHero(b, { NOSEDIVE_HERO: "" });
	writeBrain(b, "main's brain\n");
	const incoming = show(remote, "katy/efforts/bridge-ui/BRAIN.md") + "\n";
	const fromState = await switchBrain(heroB, "main", "bridge-ui", { incoming: async () => incoming });
	assert.deepEqual([fromState.source, brainOf(b)], ["state", incoming]);
});

test("the three-way merge and the tree edit, as functions", async () => {
	const tip = new Map([[BRAIN, "tip"], ["context/adhoc/x.md", "x"], ["other.json", "{}"]]);
	const base = new Map([["context/adhoc/x.md", "x"], [BRAIN, "tip"]]);
	assert.deepEqual([...mergeFiles(tip, base, new Map([[BRAIN, "mine"]]), new Set([BRAIN, "context/adhoc/x.md"]))], [[BRAIN, "mine"]]);
	assert.deepEqual([...mergeFiles(tip, new Map(), new Map(), new Set())].sort(), [["context/adhoc/x.md", "x"], [BRAIN, "tip"]]);
	const hero = makeHero();
	const empty = await editTree(hero, null, []);
	assert.equal(empty, "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
	const one = await editTree(hero, null, [{ path: "a/b/c.md", text: "c" }, { path: "top", text: "t" }]);
	const gone = await editTree(hero, one, [{ path: "a/b/c.md", text: null }]);
	assert.equal(sh(hero, "ls-tree", "-r", "--name-only", gone), "top");
});

test("a claim's session is one connect takes, and the compaction reminder quotes it on its shell line", () => {
	const claim = (session: unknown) => JSON.stringify({ harness: "claude-code", session, host: "h", since: "2026-01-01T00:00:00.000Z" });
	assert.equal(parseClaim(claim("s1"))?.session, "s1");
	for (const bad of ["", "x; rm -rf ~", "$(id)", "a b", "-x", 7]) assert.equal(parseClaim(claim(bad)), null, JSON.stringify(bad));
	const line = (text: string) => text.split("\n")[0];
	assert.match(line(reminder("s1", null, "BRAIN.md")), /run `KATY_SESSION=s1 nosedive katy:onboard --session s1`/);
	assert.match(line(reminder("it's; x", null, "BRAIN.md")), /run `KATY_SESSION='it'\\''s; x' nosedive katy:onboard --session 'it'\\''s; x'`/);
});

// ---- the moot's data-loss blockers (katy #27): each reproduced first

test("sync base: a save never records a tip holding files this machine doesn't have, so two saves in a row keep another machine's newer BRAIN.md", async () => {
	const { remote, a, b, on } = machines();
	writeBrain(a, "v1\n");
	await on.a("state", { step: "save" });
	await on.b("state", { step: "restore" });
	writeBrain(b, "v2 from b\n");
	await on.b("state", { step: "save" });
	// a hasn't touched its brain: a claim save (connect), then a plain one, must neither revert b's.
	await on.a("connect", { session: "s-a", harness: "claude-code" });
	assert.equal(brainOf(a), "v2 from b\n", "the save took the tip's newer copy first");
	await on.a("state", { step: "save" });
	await on.a("disconnect", { session: "s-a" });
	await on.a("state", { step: "save" });
	assert.equal(show(remote, BRAIN), "v2 from b");
});

test("no sync base yet: a save takes the ref's copy, keeping this machine's aside, never putting it over the ref blindly", async () => {
	const { remote, a, b, on } = machines();
	writeBrain(a, "the ref's brain\n");
	await on.a("state", { step: "save" });
	writeBrain(b, "b's own, never synced\n\n## Machine-local\n\n- b's notes\n");
	const saved = await on.b("state", { step: "save" });
	assert.equal(show(remote, BRAIN), "the ref's brain");
	assert.match(brainOf(b), /^the ref's brain\n\n## Machine-local\n\n- b's notes/);
	assert.equal(saved.backedUp.length, 1);
	assert.match(saved.backedUp[0], /BRAIN\.md\.local-/);
	assert.equal(readFileSync(saved.backedUp[0], "utf8"), "b's own, never synced\n\n## Machine-local\n\n- b's notes\n");
	// A restore with no base does the same.
	const c = machines();
	writeBrain(c.a, "ref\n");
	await c.on.a("state", { step: "save" });
	writeBrain(c.b, "mine\n");
	const restored = await c.on.b("state", { step: "restore" });
	assert.deepEqual([restored.files.written, restored.files.kept, restored.files.backedUp.length], [[BRAIN], [], 1]);
	assert.equal(brainOf(c.b), "ref\n");
});

test("legacy main-checkout contexts are dropped only once BRAIN.md records them folded, by content, on either clone", async () => {
	const { remote, a, b, on } = machines();
	const blob = (text: string) => spawnSync("git", ["-C", a, "hash-object", "-w", "--stdin"], { input: text, encoding: "utf8" }).stdout.trim();
	const context = spawnSync("git", ["-C", a, "mktree"], { input: `100644 blob ${blob("old ctx\n")}\tmain-checkout.md\n`, encoding: "utf8" }).stdout.trim();
	const tree = spawnSync("git", ["-C", a, "mktree"], { input: `040000 tree ${context}\tcontext\n`, encoding: "utf8" }).stdout.trim();
	const first = spawnSync("git", ["-C", a, "commit-tree", tree], { input: "bridge\n", encoding: "utf8" }).stdout.trim();
	sh(a, "push", "-q", "origin", `${first}:${REF}`);
	// b: a fresh clone with a BRAIN.md and no CONTEXT.md, which folded nothing: its save keeps the old context.
	writeBrain(b, "b's brain\n");
	await on.b("state", { step: "save" });
	assert.ok(files(remote).includes("context/main-checkout.md"), "not folded: kept");
	// a: onboard hands katy the marker to record; a stale marker (other content) doesn't count.
	sh(a, "fetch", "-q", "origin", `+${REF}:${REF}`);
	const old = (await on.a("onboard")).brain.oldState;
	assert.equal(old.length, 1);
	assert.match(old[0].fold, /^<!-- katy:folded context\/main-checkout\.md [0-9a-f]{40} -->$/);
	await on.a("state", { step: "restore" });
	writeBrain(a, `b's brain\n\n- folded: old ctx\n\n<!-- katy:folded context/main-checkout.md ${"0".repeat(40)} -->\n`);
	await on.a("state", { step: "save" });
	assert.ok(files(remote).includes("context/main-checkout.md"), "a stale marker: kept");
	writeBrain(a, `b's brain\n\n- folded: old ctx\n\n${old[0].fold}\n`);
	const folded = await on.a("state", { step: "save" });
	assert.deepEqual(folded.dropped, ["context/main-checkout.md"]);
	assert.ok(!files(remote).includes("context/main-checkout.md"));
});

test("a read error other than a missing file aborts the save with a clear code, dropping nothing", async () => {
	const { remote, a, on } = machines();
	writeBrain(a, "v1\n");
	await on.a("state", { step: "save" });
	rmSync(local(a, "BRAIN.md"));
	mkdirSync(local(a, "BRAIN.md"));
	await assert.rejects(on.a("state", { step: "save" }), (error: any) => error.code === "unreadable" && /BRAIN\.md/.test(error.message));
	assert.equal(show(remote, BRAIN), "v1");
});

test("an offline save never becomes the sync base: the next save, after a forced fetch, still carries its edits", async () => {
	const { remote, a, b, on } = machines();
	writeBrain(a, "v1\n");
	await on.a("state", { step: "save" });
	await on.b("state", { step: "restore" });
	sh(a, "remote", "set-url", "origin", join(tmpdir(), "katy-nowhere"));
	writeBrain(a, "v2 written offline\n");
	const offline = await on.a("state", { step: "save" });
	assert.equal(offline.offline, true);
	// Still offline: an unchanged save mustn't advance the base either.
	await on.a("state", { step: "save" });
	// Meanwhile b saves something else.
	await on.b("tell", { text: "from b", pilot: "test-pilot" });
	await on.b("state", { step: "save" });
	sh(a, "remote", "set-url", "origin", remote);
	await on.a("state", { step: "save" });
	assert.equal(show(remote, BRAIN), "v2 written offline");
	assert.equal(brainOf(a), "v2 written offline\n");
	assert.match(show(remote, "katy/log.jsonl"), /from b/);
});

test("a save that retries after a rejected push never reverts the other machine's newer BRAIN.md", async () => {
	const { remote, a, b, on } = machines();
	writeBrain(a, "X0\n");
	await on.a("state", { step: "save" });
	await on.b("state", { step: "restore" });
	writeBrain(b, "X1 from b\n");
	await on.b("state", { step: "save" });
	// a has something of its own to save (a message), and its brain is behind (X0, the tip has X1). While a fetches, b
	// saves X2 on top of the tip a fetched (a reference-transaction hook stands in for b's racing save), so a's first push
	// is rejected and it retries.
	await on.a("tell", { text: "a's message", pilot: "test-pilot" });
	const flag = join(a, ".git", "raced");
	const hook = join(a, ".git", "hooks", "reference-transaction");
	writeFileSync(hook, `#!/bin/sh
[ "$1" = committed ] || exit 0
[ -e '${flag}' ] && exit 0
while read old new ref; do
  [ "$ref" = '${REF}' ] || continue
  touch '${flag}'
  unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE
  R='${remote}'
  idx=$(mktemp)
  git -C "$R" read-tree --index-output="$idx" "$new"
  blob=$(printf 'X2 from b\\n' | git -C "$R" hash-object -w --stdin)
  GIT_INDEX_FILE="$idx" git -C "$R" update-index --add --cacheinfo 100644,"$blob",katy/BRAIN.md
  tree=$(GIT_INDEX_FILE="$idx" git -C "$R" write-tree)
  commit=$(echo "state: b raced" | git -C "$R" -c user.name=b -c user.email=b@example.com commit-tree "$tree" -p "$new")
  git -C "$R" update-ref '${REF}' "$commit" "$new"
  rm -f "$idx"
done
`, { mode: 0o755 });
	const saved = await on.a("state", { step: "save" });
	assert.ok(existsSync(flag), "b's save raced a's");
	assert.equal(saved.pushed, true);
	assert.equal(show(remote, BRAIN), "X2 from b", "a's retry kept b's newer brain");
	assert.equal(brainOf(a), "X2 from b\n");
	assert.match(show(remote, "katy/log.jsonl"), /a's message/);
	assert.deepEqual(sh(remote, "log", "--format=%s", REF).split("\n").slice(0, 2).map((line) => /raced/.test(line)), [false, true], "a's commit went on top of b's");
});

test("a save reports files changed on both machines, and an offline save says why in one useful line", async () => {
	const { remote, a, b, on } = machines();
	writeBrain(a, "v1\n");
	await on.a("state", { step: "save" });
	await on.b("state", { step: "restore" });
	writeBrain(b, "v2 from b\n");
	await on.b("state", { step: "save" });
	writeBrain(a, "v2 from a\n");
	const both = await on.a("state", { step: "save" });
	assert.deepEqual(both.conflicts, [BRAIN]);
	assert.equal(show(remote, BRAIN), "v2 from a");
	sh(a, "remote", "set-url", "origin", join(tmpdir(), "katy-nowhere"));
	writeBrain(a, "v3\n");
	const offline = await on.a("state", { step: "save" });
	assert.equal(offline.offline, true);
	assert.match(offline.error, /^couldn't reach origin to push refs\/nosedive\/pilot\/test-pilot\/state \(.*katy-nowhere.*\): the save is kept on this machine/);
});
