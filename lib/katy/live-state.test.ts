import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { reminder } from "./hooks.ts";
import { BRAIN, brainRef, checkedBrainKeys, currentBrainEffort, recordCheckedBrainKeys, editTree, freshBrain, listBrains, machineLocal, mergeFiles, migrateBrainPaths, migrateBrains, parseClaim, scrubText, switchBrain, waitingOnPilot } from "./live-state.ts";
import { addRootsLine } from "./efforts.ts";
import { effortDoc } from "./test-crud.ts";
import type { EffortTree } from "./effort-tree.ts";
import { compactState, saveState, stateConfig } from "./state.ts";
import { makeHero, tempDir } from "./test-hero.ts";

const sh = (dir: string, ...args: string[]) => {
	const res = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(res.status, 0, res.stderr);
	return res.stdout.trim();
};
const REF = "refs/nosedive/pilot/test-pilot/state";

/** Two clones of one hero (two machines, each with its own nosedive home) sharing a bare remote, the pilot named by env. */
function machines() {
	const remote = tempDir("katy-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	const b = tempDir("katy-hero-b-");
	assert.equal(spawnSync("git", ["clone", "-q", remote, b]).status, 0);
	// Each machine has a git identity (a CI runner has none) for the commits these tests make themselves.
	for (const dir of [a, b]) {
		sh(dir, "config", "user.email", "pilot@example.com");
		sh(dir, "config", "user.name", "Pilot");
	}
	const home = { a: tempDir("katy-home-a-"), b: tempDir("katy-home-b-") };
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

test("a stray file in katy/efforts/ (a brain archive put there by hand) breaks neither a save nor the brain list: only folders are parked brains", async () => {
	const { remote, a, on } = machines();
	writeBrain(a, "# live\n");
	mkdirSync(local(a, "katy", "efforts", "hero"), { recursive: true });
	writeFileSync(local(a, "katy", "efforts", "hero", "BRAIN.md"), "# parked\n");
	writeFileSync(local(a, "katy", "efforts", "some-effort-BRAIN-archive-2026-12-16.md"), "# an old brain\n");
	// A symlink to a file is no folder either; a symlink to a folder is one, as before.
	symlinkSync(local(a, "katy", "efforts", "some-effort-BRAIN-archive-2026-12-16.md"), local(a, "katy", "efforts", "linked-archive.md"));
	mkdirSync(local(a, "elsewhere"), { recursive: true });
	writeFileSync(local(a, "elsewhere", "BRAIN.md"), "# linked\n");
	symlinkSync(local(a, "elsewhere"), local(a, "katy", "efforts", "linked"));
	const saved = await on.a("state", { step: "save", reason: "test" });
	assert.equal(saved.changed, true);
	assert.deepEqual(files(remote).filter((path) => path.includes("BRAIN")), ["katy/BRAIN.md", "katy/efforts/hero/BRAIN.md", "katy/efforts/linked/BRAIN.md"]);
	const hero = findHero(a, { ...process.env, NOSEDIVE_HERO: "" });
	assert.deepEqual(listBrains(hero, []).map((one) => [one.key, one.current]).sort(), [["hero", false], ["hero", true], ["linked", false]]);
	assert.equal(readFileSync(local(a, "katy", "efforts", "some-effort-BRAIN-archive-2026-12-16.md"), "utf8"), "# an old brain\n", "the stray file is left as it is");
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
	assert.equal(show(remote, "katy/efforts/hero/BRAIN.md"), "main's brain");

	const back = await switchBrain(hero, "bridge-ui", "main", { save });
	assert.equal(back.source, "local");
	assert.equal(brainOf(a), "main's brain\n");
	assert.equal(existsSync(local(a, "katy", "efforts", "hero")), false);
	await save();
	assert.deepEqual(files(remote).filter((path) => path.startsWith("katy/")), ["katy/BRAIN.md", "katy/efforts/bridge-ui/BRAIN.md"]);

	// Another machine with no copy of its own takes the incoming effort's brain from the state.
	const heroB = findHero(b, { NOSEDIVE_HERO: "" });
	writeBrain(b, "main's brain\n");
	const incoming = show(remote, "katy/efforts/bridge-ui/BRAIN.md") + "\n";
	const fromState = await switchBrain(heroB, "main", "bridge-ui", { incoming: async () => incoming });
	assert.deepEqual([fromState.source, brainOf(b)], ["state", incoming]);
});

// ---- brains by effort id

const ALPHA = "01a26000-0000-7000-8000-00000000000a";
const brainDir = (dir: string, key: string) => local(dir, "katy", "efforts", key);
const park = (dir: string, key: string, text: string) => {
	mkdirSync(brainDir(dir, key), { recursive: true });
	writeFileSync(join(brainDir(dir, key), "BRAIN.md"), text);
};

test("a switch parks and reads brains by effort id, and renaming the effort keeps its brain", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	writeBrain(dir, "main's brain\n");
	const alpha = brainRef(ALPHA, [{ id: ALPHA, name: "alpha" }]);
	assert.deepEqual(alpha, { key: ALPHA, name: "alpha" });
	await switchBrain(hero, "main", alpha);
	assert.equal(currentBrainEffort(hero), ALPHA);
	writeBrain(dir, "alpha's brain\n");
	await switchBrain(hero, alpha, brainRef("main", []));
	assert.equal(readFileSync(join(brainDir(dir, ALPHA), "BRAIN.md"), "utf8"), "alpha's brain\n", "parked under the id");
	assert.equal(existsSync(brainDir(dir, "alpha")), false, "never under the name");
	// Renamed: the same id, a new name. The brain is found by the id, with no move.
	const beta = brainRef("beta", [{ id: ALPHA, name: "beta" }]);
	assert.deepEqual(beta, { key: ALPHA, name: "beta" });
	const back = await switchBrain(hero, "main", beta);
	assert.deepEqual([back.source, brainOf(dir)], ["local", "alpha's brain\n"]);
	assert.deepEqual(listBrains(hero, [{ id: ALPHA, name: "beta" }]).map(({ key, effortId, effort, current, orphaned }) => ({ key, effortId, effort, current, orphaned })), [
		{ key: ALPHA, effortId: ALPHA, effort: "beta", current: true, orphaned: false },
		{ key: "hero", effortId: null, effort: "hero", current: false, orphaned: false },
	]);
});

test("a switch reads the tree before it parks BRAIN.md: an edit the pilot saves while the tree is read is parked, never lost", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	writeBrain(dir, "the hero's brain\n");
	const tree: EffortTree = {
		at: "2026-12-11T10:00:00.000Z",
		root: { id: ALPHA, name: "alpha", path: `kb/${ALPHA}.md`, gist: "Alpha", stage: "design", branch: "nosedive/katy/effort/alpha", heroPr: null },
		feats: [],
		dives: [],
		questions: [],
		next: null,
		names: new Map(),
	};
	const out = await switchBrain(hero, "hero", { key: ALPHA, name: "alpha" }, {
		// The pilot saves BRAIN.md while the tree (and `next`) is read.
		tree: async () => {
			writeBrain(dir, "the hero's brain\nthe pilot's edit, saved mid-switch\n");
			return tree;
		},
	});
	assert.deepEqual([out.swapped, out.tree], [true, "summary"]);
	assert.equal(readFileSync(join(brainDir(dir, "hero"), "BRAIN.md"), "utf8"), "the hero's brain\nthe pilot's edit, saved mid-switch\n", "the edit is parked");
	assert.match(brainOf(dir), /alpha: what katy read on the switch/);
	const back = await switchBrain(hero, { key: ALPHA, name: "alpha" }, "hero");
	assert.equal(back.source, "local");
	assert.equal(brainOf(dir), "the hero's brain\nthe pilot's edit, saved mid-switch\n");
});

test("a new brain links the brain it replaced and carries its Waiting on the pilot, marked as carried", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	writeBrain(dir, "2026-12-10: katy.\n\n## Open with these\n\n- the deploy\n\n## Waiting on the pilot\n\n- Merge #12?\n- Pick a name for the flag.\n\n## Log\n\n- old\n");
	const out = await switchBrain(hero, { key: ALPHA, name: "alpha" }, "main");
	assert.deepEqual([out.source, out.replaced], ["new", ALPHA]);
	const text = brainOf(dir);
	assert.match(text, /katy started this brain for the hero\./);
	assert.ok(text.includes(`Replaced effort alpha's brain, parked at \`katy/efforts/${ALPHA}/BRAIN.md\``), text);
	assert.ok(text.includes(`\`katy:brain ${ALPHA}\` reads it`), text);
	assert.equal(waitingOnPilot(text), "Carried from effort alpha's brain: still open there until settled.\n\n- Merge #12?\n- Pick a name for the flag.");
	assert.doesNotMatch(text, /the deploy|## Log/, "only the waiting list is carried");
	// A brain with no waiting list is still linked; none is carried. A failed switch putting the brain back links nothing.
	assert.doesNotMatch(freshBrain({ key: "hero", name: "hero" }, { ref: { key: ALPHA, name: "alpha" }, text: "# no list\n" }), /Waiting on the pilot/);
	await switchBrain(hero, "main", { key: "x1", name: "x1" }, { link: false });
	assert.doesNotMatch(brainOf(dir), /Replaced/);
});

test("a carried list carried again keeps one Carried from line, naming the brain it was carried from last (#234)", () => {
	const at = new Date("2026-01-01");
	const alpha = "## Waiting on the pilot\n\n- Merge #12?\n";
	const hero = freshBrain("hero", { ref: { key: "id-alpha", name: "alpha" }, text: alpha }, at);
	const beta = freshBrain({ key: "id-beta", name: "beta" }, { ref: { key: "hero", name: "hero" }, text: hero }, at);
	const gamma = freshBrain({ key: "id-gamma", name: "gamma" }, { ref: { key: "id-beta", name: "beta" }, text: beta }, at);
	assert.equal(waitingOnPilot(gamma), "Carried from effort beta's brain: still open there until settled.\n\n- Merge #12?");
	assert.equal(gamma.match(/Carried from/g)?.length, 1, gamma);
	const carry = (text: string) => waitingOnPilot(freshBrain("hero", { ref: { key: "id-beta", name: "beta" }, text }, at));
	const line = (label: string) => `Carried from ${label}'s brain: still open there until settled.`;
	// Only katy's own labels are dropped: a line naming a brain katy never labels is the pilot's, and is kept.
	assert.equal(carry(`## Waiting on the pilot\n\n${line("Monday")}\n`), `${line("effort beta")}\n\n${line("Monday")}`);
	// The rest keeps its indentation (an indented code block after a carried line stays one).
	assert.equal(carry(`## Waiting on the pilot\n\n${line("effort alpha")}\n\n    example\n- Merge #12?\n`), `${line("effort beta")}\n\n    example\n- Merge #12?`);
	// A list that was only carried lines carries nothing: no empty section.
	assert.equal(carry(`## Waiting on the pilot\n\n${line("effort alpha")}\n\n${line("the hero")}\n`), null);
});

test("three switches through fresh brains carry the list once, under one Carried from line, and a failed one still rolls back", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const alpha = { key: ALPHA, name: "alpha" };
	const main = { key: "hero", name: "hero" };
	const beta = { key: "id-beta", name: "beta" };
	const gamma = { key: "id-gamma", name: "gamma" };
	writeBrain(dir, "2026-12-10: katy, on alpha.\n\n## Waiting on the pilot\n\n- Merge #12?\n- Pick a name for the flag.\n");
	await switchBrain(hero, alpha, main);
	await switchBrain(hero, main, beta);
	const betaText = brainOf(dir);
	await switchBrain(hero, beta, gamma);
	const text = brainOf(dir);
	assert.equal(text.match(/Carried from/g)?.length, 1, text);
	assert.equal(waitingOnPilot(text), "Carried from effort beta's brain: still open there until settled.\n\n- Merge #12?\n- Pick a name for the flag.");
	assert.equal(text.match(/Merge #12\?/g)?.length, 1, text);
	assert.equal(text.match(/Pick a name for the flag\./g)?.length, 1, text);
	// The third switch fails and is put back: its fresh brain is recognised and dropped, beta's is live again.
	await switchBrain(hero, gamma, beta, { link: false });
	assert.equal(brainOf(dir), betaText);
	assert.equal(existsSync(brainDir(dir, gamma.key)), false, "gamma's fresh brain is not parked");
});

test("a failed switch putting the brain back parks nothing new: the fresh brain it started (link, carried list) is dropped", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const alpha = { key: ALPHA, name: "alpha" };
	const main = { key: "hero", name: "hero" };
	const alphaText = "2026-12-10: katy, on alpha.\n\n## Waiting on the pilot\n\n- Merge #12?\n";
	writeBrain(dir, alphaText);
	// The switch to main starts a fresh brain, linking alpha's and carrying its list; then it fails and is put back.
	const out = await switchBrain(hero, alpha, main);
	assert.deepEqual([out.source, out.replaced], ["new", ALPHA]);
	assert.match(brainOf(dir), /Replaced effort alpha's brain[^]*Carried from effort alpha's brain/);
	await switchBrain(hero, main, alpha, { link: false });
	assert.equal(brainOf(dir), alphaText, "alpha's brain is back");
	assert.equal(existsSync(brainDir(dir, "hero")), false, "no brain parked for main that claims to have replaced alpha's");
	assert.equal(existsSync(brainDir(dir, ALPHA)), false);
	assert.deepEqual(listBrains(hero, [{ id: ALPHA, name: "alpha" }]).map((one) => one.key), [ALPHA]);
	// One with no brain to link (the incoming side had none) is dropped the same way.
	rmSync(local(dir, "BRAIN.md"));
	await switchBrain(hero, alpha, main);
	assert.doesNotMatch(brainOf(dir), /Replaced/);
	await switchBrain(hero, main, alpha, { link: false });
	assert.equal(existsSync(brainDir(dir, "hero")), false);
	// A brain the pilot already wrote in is kept, as always.
	writeBrain(dir, alphaText);
	await switchBrain(hero, alpha, main);
	writeBrain(dir, `${brainOf(dir)}\n- a note from main mode\n`);
	await switchBrain(hero, main, alpha, { link: false });
	assert.match(readFileSync(join(brainDir(dir, "hero"), "BRAIN.md"), "utf8"), /a note from main mode/);
	assert.equal(brainOf(dir), alphaText);
});

test("listing brains is read only: a name-keyed folder is listed under its effort's id, a leftover and an orphan named, nothing moved", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const BETA = "01a26000-0000-7000-8000-00000000000b";
	const efforts = [{ id: ALPHA, name: "alpha" }, { id: BETA, name: "beta" }];
	writeBrain(dir, "beta's live brain\n");
	park(dir, "alpha", "alpha's, by name\n");
	park(dir, "gone", "a retired effort's\n");
	park(dir, BETA, "beta's, by id\n");
	park(dir, "beta", "beta's, by name, older\n");
	mkdirSync(local(dir, "katy"), { recursive: true });
	const marker = JSON.stringify({ effort: "beta" });
	writeFileSync(local(dir, "katy", "brain.json"), marker);
	const view = () => listBrains(hero, efforts).map(({ key, effortId, effort, current, orphaned, leftover, legacy, path }) => ({ key, effortId, effort, current, orphaned, leftover, legacy, path }));
	const before = view();
	for (let i = 0; i < 3; i++) assert.deepEqual(view(), before, "the same each time");
	const byPath = new Map(before.map((one) => [one.path, one]));
	assert.deepEqual(before[0], { key: BETA, effortId: BETA, effort: "beta", current: true, orphaned: false, leftover: false, legacy: false, path: local(dir, "BRAIN.md") });
	assert.deepEqual(byPath.get(join(brainDir(dir, "alpha"), "BRAIN.md")), { key: ALPHA, effortId: ALPHA, effort: "alpha", current: false, orphaned: false, leftover: false, legacy: true, path: join(brainDir(dir, "alpha"), "BRAIN.md") });
	assert.deepEqual(byPath.get(join(brainDir(dir, "beta"), "BRAIN.md")), { key: "beta", effortId: BETA, effort: "beta", current: false, orphaned: false, leftover: true, legacy: false, path: join(brainDir(dir, "beta"), "BRAIN.md") });
	assert.deepEqual(byPath.get(join(brainDir(dir, "gone"), "BRAIN.md")), { key: "gone", effortId: null, effort: null, current: false, orphaned: true, leftover: false, legacy: false, path: join(brainDir(dir, "gone"), "BRAIN.md") });
	assert.ok(existsSync(join(brainDir(dir, "alpha"), "BRAIN.md")), "the name folder stays");
	assert.equal(existsSync(brainDir(dir, ALPHA)), false, "nothing moved to the id");
	assert.equal(readFileSync(local(dir, "katy", "brain.json"), "utf8"), marker, "the marker is not rewritten");
	// A folder a switch moves away between the listing's readdir and its stat is skipped, never an error.
	const raced = listBrains({ ...hero, local: join(dir, "no-such-dir") }, efforts);
	assert.deepEqual(raced, []);
});

test("a leftover name folder stays a leftover once its effort's id brain is the live one: never listed under the id, never moved onto it", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const BETA = "01a26000-0000-7000-8000-00000000000b";
	const efforts = [{ id: BETA, name: "beta" }];
	const main = { key: "hero", name: "hero" };
	const beta = brainRef("beta", efforts);
	writeBrain(dir, "main mode's brain\n");
	mkdirSync(local(dir, "katy"), { recursive: true });
	writeFileSync(local(dir, "katy", "brain.json"), JSON.stringify({ effort: "main" }));
	park(dir, BETA, "beta's, by id\n");
	park(dir, "beta", "beta's, by name, older\n");
	const row = (key: string) => listBrains(hero, efforts).filter((one) => !one.current && one.key === key).map(({ key, effort, leftover, legacy }) => ({ key, effort, leftover, legacy }));
	assert.deepEqual(row("beta"), [{ key: "beta", effort: "beta", leftover: true, legacy: false }]);
	// Into beta (as a switch does it): its id folder becomes the live BRAIN.md and goes.
	assert.deepEqual(migrateBrains(hero, efforts, "main"), []);
	await switchBrain(hero, main, beta);
	assert.equal(brainOf(dir), "beta's, by id\n");
	assert.equal(existsSync(brainDir(dir, BETA)), false);
	assert.deepEqual(row("beta"), [{ key: "beta", effort: "beta", leftover: true, legacy: false }], "still a leftover, by its own name");
	assert.deepEqual(row(BETA), [], "nothing listed under the live brain's id");
	const stateNow = new Map([["katy/efforts/beta/BRAIN.md", "beta's, by name, older\n"]]);
	assert.deepEqual(migrateBrainPaths(stateNow, efforts, [BETA]), stateNow, "a save leaves the state's name path too");
	// Back to main: the name folder is not moved onto the id, so parking the live brain there loses nothing.
	assert.deepEqual(migrateBrains(hero, efforts, "beta"), []);
	await switchBrain(hero, beta, main);
	assert.equal(readFileSync(join(brainDir(dir, "beta"), "BRAIN.md"), "utf8"), "beta's, by name, older\n");
	assert.equal(readFileSync(join(brainDir(dir, BETA), "BRAIN.md"), "utf8"), "beta's, by id\n");
	assert.equal(brainOf(dir), "main mode's brain\n");
});

test("a name-keyed brain migrates to its effort's id (on a switch or a save); an unmatched folder is kept and listed as orphaned", async () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const BETA = "01a26000-0000-7000-8000-00000000000b";
	const efforts = [{ id: ALPHA, name: "alpha" }, { id: BETA, name: "beta" }];
	writeBrain(dir, "beta's live brain\n");
	park(dir, "alpha", "alpha's, by name\n");
	park(dir, "gone", "a retired effort's\n");
	park(dir, BETA, "beta's, by id\n");
	park(dir, "beta", "beta's, by name, older\n");
	// An older katy's marker names the effort.
	mkdirSync(local(dir, "katy"), { recursive: true });
	writeFileSync(local(dir, "katy", "brain.json"), JSON.stringify({ effort: "beta" }));
	assert.deepEqual(migrateBrains(hero, efforts), [{ from: "alpha", to: ALPHA }]);
	assert.equal(readFileSync(join(brainDir(dir, ALPHA), "BRAIN.md"), "utf8"), "alpha's, by name\n");
	assert.equal(existsSync(brainDir(dir, "alpha")), false);
	assert.equal(currentBrainEffort(hero), BETA, "the marker moves to the id");
	const list = listBrains(hero, efforts);
	assert.equal(list[0]!.key, BETA);
	assert.equal(list[0]!.current, true);
	const byKey = new Map(list.slice(1).map((one) => [one.key, one]));
	assert.deepEqual([...byKey.keys()].sort(), [ALPHA, BETA, "beta", "gone"].sort());
	assert.deepEqual([byKey.get("gone")!.orphaned, byKey.get("gone")!.leftover, byKey.get("gone")!.effort, byKey.get("gone")!.effortId], [true, false, null, null]);
	assert.deepEqual([byKey.get("beta")!.orphaned, byKey.get("beta")!.leftover, byKey.get("beta")!.effort], [false, true, "beta"], "a name whose id has a brain already stays, never merged: a leftover, not an orphan");
	assert.equal(byKey.get(ALPHA)!.legacy, false, "moved: no longer legacy");
	assert.equal(existsSync(join(brainDir(dir, "gone"), "BRAIN.md")), true, "kept");
	assert.deepEqual(list.slice(1).map((one) => one.changedAt), list.slice(1).map((one) => one.changedAt).sort().reverse(), "newest first after the live one");
	for (const one of list) assert.equal(one.bytes, readFileSync(one.path).length);
	// The state's paths move the same way; a name whose id's copy differs stays.
	const moved = migrateBrainPaths(new Map([["katy/efforts/alpha/BRAIN.md", "a"], ["katy/efforts/beta/BRAIN.md", "b-old"], [`katy/efforts/${BETA}/BRAIN.md`, "b"], ["katy/efforts/gone/BRAIN.md", "g"]]), efforts);
	assert.deepEqual([...moved.keys()].sort(), [`katy/efforts/${ALPHA}/BRAIN.md`, `katy/efforts/${BETA}/BRAIN.md`, "katy/efforts/beta/BRAIN.md", "katy/efforts/gone/BRAIN.md"].sort());
});

test("a save moves a name-keyed brain on the state ref to the effort's id, one another machine's older katy saved too", async () => {
	const { remote, a, b, on } = machines();
	// Machine b, before the effort's doc reached it, saved a brain by the effort's name.
	park(b, "alpha", "alpha's brain\n");
	await on.b("state", { step: "save" });
	assert.ok(files(remote).includes("katy/efforts/alpha/BRAIN.md"));
	// Machine a has the effort's doc.
	const path = `efforts/alpha/${ALPHA}.md`;
	mkdirSync(join(a, "efforts", "alpha"), { recursive: true });
	writeFileSync(join(a, path), effortDoc({ id: ALPHA, name: "alpha", lead: "test-pilot", branch: "nosedive/katy/effort/alpha", gist: "Alpha" }));
	writeFileSync(join(a, ".nosedive", "config.yaml"), addRootsLine(readFileSync(join(a, ".nosedive", "config.yaml"), "utf8"), path));
	sh(a, "add", "-A");
	sh(a, "commit", "-qm", "alpha");
	await on.a("state", { step: "save" });
	assert.deepEqual(files(remote).filter((p) => p.startsWith("katy/efforts/")), [`katy/efforts/${ALPHA}/BRAIN.md`]);
	assert.equal(show(remote, `katy/efforts/${ALPHA}/BRAIN.md`), "alpha's brain");
	assert.equal(readFileSync(join(brainDir(a, ALPHA), "BRAIN.md"), "utf8"), "alpha's brain\n");
	assert.equal(existsSync(brainDir(a, "alpha")), false);
});

test("a save keeps a leftover name path on the state ref while its effort's id brain is live, and after it is parked again", async () => {
	const { remote, a, on } = machines();
	const BETA = "01a26000-0000-7000-8000-00000000000b";
	const path = `efforts/beta/${BETA}.md`;
	mkdirSync(join(a, "efforts", "beta"), { recursive: true });
	writeFileSync(join(a, path), effortDoc({ id: BETA, name: "beta", lead: "test-pilot", branch: "nosedive/katy/effort/beta", gist: "Beta" }));
	writeFileSync(join(a, ".nosedive", "config.yaml"), addRootsLine(readFileSync(join(a, ".nosedive", "config.yaml"), "utf8"), path));
	sh(a, "add", "-A");
	sh(a, "commit", "-qm", "beta");
	const hero = findHero(a, { NOSEDIVE_HERO: "" });
	const efforts = [{ id: BETA, name: "beta" }];
	const main = { key: "hero", name: "hero" };
	const beta = brainRef("beta", efforts);
	const recheck = () => rmSync(local(a, "katy", "brain-keys.json"), { force: true });
	writeBrain(a, "main mode's brain\n");
	mkdirSync(local(a, "katy"), { recursive: true });
	writeFileSync(local(a, "katy", "brain.json"), JSON.stringify({ effort: "main" }));
	park(a, BETA, "beta's, by id\n");
	park(a, "beta", "beta's, by name, older\n");
	await on.a("state", { step: "save" });
	// Into beta and back, each switch saving after it, as katy:effort does.
	for (const [from, to] of [[main, beta], [beta, main]]) {
		migrateBrains(hero, efforts, from!.key);
		await switchBrain(hero, from!, to!);
		recheck();
		await on.a("state", { step: "save" });
		assert.equal(show(remote, "katy/efforts/beta/BRAIN.md"), "beta's, by name, older", `the leftover is on the state after the switch to ${to!.name}`);
	}
	assert.equal(show(remote, `katy/efforts/${BETA}/BRAIN.md`), "beta's, by id");
	assert.equal(readFileSync(join(brainDir(a, "beta"), "BRAIN.md"), "utf8"), "beta's, by name, older\n");
	assert.equal(readFileSync(join(brainDir(a, BETA), "BRAIN.md"), "utf8"), "beta's, by id\n");
});

test("a save reads the efforts for a name-keyed brain once: an orphan it left is recorded, and the next saves skip it for a day", async () => {
	const { a, on } = machines();
	const hero = findHero(a, { NOSEDIVE_HERO: "" });
	const checked = local(a, "katy", "brain-keys.json");
	// No name-like folder: nothing is read or recorded.
	writeBrain(a, "main's brain\n");
	await on.a("state", { step: "save" });
	assert.equal(existsSync(checked), false);
	// An orphan (matches no effort): the first save checks it and records it.
	park(a, "gone", "a retired effort's\n");
	await on.a("state", { step: "save" });
	assert.deepEqual(checkedBrainKeys(hero), new Set(["gone"]));
	const first = readFileSync(checked, "utf8");
	// The next save finds only keys it checked: it neither reads the efforts nor records again.
	writeBrain(a, "main's brain, edited\n");
	await on.a("state", { step: "save" });
	assert.equal(readFileSync(checked, "utf8"), first, "not checked again");
	// A new name-like folder is checked (and the orphan is still recorded with it).
	park(a, "gone2", "another\n");
	await on.a("state", { step: "save" });
	assert.deepEqual(checkedBrainKeys(hero), new Set(["gone", "gone2"]));
	// After a day, the record lapses, so an effort doc that arrives late is still matched.
	recordCheckedBrainKeys(hero, ["gone", "gone2"], Date.now() - 25 * 60 * 60 * 1000);
	assert.deepEqual(checkedBrainKeys(hero), new Set());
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
