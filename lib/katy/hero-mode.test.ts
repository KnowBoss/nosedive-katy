import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { spawnSync } from "node:child_process";
import { addRootsLine, BRAIN_MIGRATION, createEffort, effortDoc, effortName, markerFile, readMarker, switchingFile, takeSwitching } from "./efforts.ts";
import { reapSwitch } from "./switchover.ts";
import { findHero, heroChannel } from "./hero.ts";
import { HERO_MODE, heroModeName, isHeroMode, OLD_HERO_MODE } from "./hero-mode.ts";
import { brainRef, currentBrainEffort, HERO_BRAIN_KEY, listBrains, migrateBrainPaths, migrateBrains, migrateHeroBrain } from "./live-state.ts";
import { newByEffort } from "./team.ts";
import { makeHero } from "./test-hero.ts";
import { commit, PILOT, sh, team } from "./test-team.ts";

// The mode with no effort is called hero (katy-rpc 1.26.22): `hero` focuses on the hero, `main` stays an alias wherever
// a mode is given or read, answers say `hero`, an older katy's `main` brain and marker move to `hero`, and `hero` is a
// reserved effort name.

type Thread = { id: string; title?: string; effort: string | null };
type Item = { kind: string; thread?: string; text?: string };
const threads = async (cwd: string) => (await runCommand("thread", {}, { cwd })) as { items: Item[]; threads: Thread[]; newByEffort: Record<string, number> };
const local = (dir: string, ...path: string[]) => join(dir, ".nosedive", "local", ...path);
const park = (dir: string, key: string, text: string) => {
	mkdirSync(local(dir, "katy", "efforts", key), { recursive: true });
	writeFileSync(local(dir, "katy", "efforts", key, "BRAIN.md"), text);
};
const parked = (dir: string, key: string) => (existsSync(local(dir, "katy", "efforts", key, "BRAIN.md")) ? readFileSync(local(dir, "katy", "efforts", key, "BRAIN.md"), "utf8") : null);
const brainMarker = (dir: string, effort: string) => {
	mkdirSync(local(dir, "katy"), { recursive: true });
	writeFileSync(local(dir, "katy", "brain.json"), JSON.stringify({ effort, name: effort, at: new Date().toISOString() }));
};

test("hero names the mode with no effort; main is its alias, read as hero", () => {
	assert.equal(HERO_MODE, "hero");
	assert.equal(OLD_HERO_MODE, "main");
	assert.deepEqual([isHeroMode("hero"), isHeroMode("main"), isHeroMode("alpha"), isHeroMode(null)], [true, true, false, false]);
	assert.deepEqual([heroModeName("main"), heroModeName("hero"), heroModeName("alpha"), heroModeName(null)], ["hero", "hero", "alpha", null]);
	assert.deepEqual(brainRef("main", []), { key: "hero", name: "hero" });
	assert.deepEqual(brainRef("hero", []), { key: "hero", name: "hero" });
	assert.equal(HERO_BRAIN_KEY, "hero");
	// An app's badge counts: untagged threads are the hero's.
	assert.deepEqual(newByEffort([{ new: true, state: "open", effort: null }, { new: true, state: "open", effort: "alpha" }]), { hero: 1, alpha: 1 });
});

test("katy:effort hero and katy:effort main both focus on the hero; the switch, efforts and find work answer hero", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const env = { cwd: o.main };
		await createEffort(o, "alpha");
		for (const name of ["hero", "main"]) {
			const there = await runCommand("effort", { name: "alpha" }, env);
			assert.deepEqual([there.state, sh(o.main, "branch", "--show-current")], ["ready", "alpha"]);
			const back = await runCommand("effort", { name }, env);
			assert.deepEqual([back.state, back.to, back.from, back.branch, sh(o.main, "branch", "--show-current")], ["ready", "hero", "alpha", "main", "main"], `katy:effort ${name}`);
			assert.equal(readMarker(o.main)!.effort, null, "the effort marker: no effort");
			const { items, threads: all } = await threads(o.main);
			const thread = all.find((one) => one.id === back.thread)!;
			assert.deepEqual([thread.title, thread.effort], ["Switching to hero", null]);
			const said = items.filter((one) => one.thread === back.thread && one.kind === "message").map((one) => one.text!);
			assert.match(said[0]!, /^Please stand by while your environment is prepared for the hero \(no effort and no PR in context, on the trunk\)/);
			assert.match(said[1]!, /^Ready: you're on \*\*the hero\*\* \(no effort or PR in context, on the trunk\), on `main`/);
		}
		const efforts = await runCommand("efforts", {}, env);
		assert.deepEqual([efforts.mode, efforts.effort, efforts.at, (efforts.findWork as { mode: string }).mode], ["hero", null, null, "hero"]);
		assert.match(String(efforts.markdown), /^- \*\*hero\*\* \(current\): Focus on the hero, no effort and no PR in context, on the trunk; kb cleanup only \(`katy:effort hero`; `main` still works\)$/m);
		for (const effort of ["hero", "main"]) {
			const work = await runCommand("find-work-categories", { effort }, env);
			assert.deepEqual([work.mode, (work.categories as { key: string }[]).map((one) => one.key)], ["hero", ["tidy"]], `--effort ${effort}`);
		}
		const status = await runCommand("status", {}, env);
		assert.deepEqual([status.effort, status.at], [null, null]);
		const live = (status.brains as { key: string; effort: string; current: boolean }[]).find((one) => one.current)!;
		assert.deepEqual([live.key, live.effort], ["hero", "hero"], "status's live brain is the hero's");
		const pr = await runCommand("pr", {}, env);
		assert.equal(pr.mode, "hero");
	} finally {
		t.done();
	}
});

test("an older app's effort-switch to main still works, answered as hero; an older app's main tags and retags to the hero", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const env = { cwd: o.main };
		await createEffort(o, "alpha");
		await runCommand("effort-switch", { to: "alpha", pilot: PILOT, via: "brij" }, env);
		const back = await runCommand("effort-switch", { to: "main", pilot: PILOT, via: "brij" }, env);
		assert.deepEqual([back.state, back.to, back.from, sh(o.main, "branch", "--show-current")], ["ready", "hero", "alpha", "main"]);
		const again = await runCommand("effort-switch", { to: "alpha", pilot: PILOT }, env);
		assert.equal(again.from, "hero", "from says hero too");
		// A thread an older app starts with `effort: main` is the hero's (null), as is one retagged to main or hero.
		const said = await runCommand("tell", { text: "hello", pilot: PILOT, effort: "main" }, env);
		const tagged = () => threads(o.main).then(({ threads: all }) => all.find((one) => one.id === said.thread)!.effort);
		assert.equal(await tagged(), null);
		const channel = heroChannel(findHero(o.main, { ...process.env, NOSEDIVE_HERO: "" }));
		await channel.tag(said.thread, "alpha", { by: "katy" });
		assert.equal(await tagged(), "alpha");
		await channel.tag(said.thread, "main", { by: "katy" });
		assert.equal(await tagged(), null, "main is the hero");
		await channel.tag(said.thread, "alpha", { by: "katy" });
		await channel.tag(said.thread, "hero", { by: "katy" });
		assert.equal(await tagged(), null, "hero is the hero");
		// An older katy's effort marker saying main reads as no effort.
		writeFileSync(markerFile(o.main), JSON.stringify({ effort: "main", branch: "main", at: new Date().toISOString() }));
		assert.equal(readMarker(o.main)!.effort, null);
	} finally {
		t.done();
	}
});

test("hero is a reserved effort name: never minted, and an effort that took it first is refused by name", async () => {
	assert.match(effortName("hero")!, /"hero" can't be an effort name: it names the hero mode/);
	assert.match(effortName("main")!, /"main" can't be an effort name/);
	assert.equal(effortName("heroic"), null);
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const env = { cwd: o.main };
		await assert.rejects(createEffort(o, "hero"), /"hero" can't be an effort name/);
		await assert.rejects(runCommand("effort", { new: "hero" }, env), /"hero" can't be an effort name/);
		// An effort an older katy let take the name: katy:effort hero names it and refuses; main still reaches the hero.
		const id = "01a26000-0000-7000-8000-0000000000e0";
		const path = `efforts/hero/${id}.md`;
		commit(o.main, "an older katy's effort named hero", {
			[path]: effortDoc({ id, name: "hero", pilot: PILOT, branch: "nosedive/effort/hero", gist: "An effort named hero" }),
			".nosedive/config.yaml": addRootsLine(readFileSync(join(o.main, ".nosedive", "config.yaml"), "utf8"), path),
		});
		await createEffort(o, "alpha");
		await runCommand("effort", { name: "alpha" }, env);
		const refused = await runCommand("effort", { name: "hero" }, env).then(() => null, (error: { code?: string; message: string }) => error);
		assert.equal(refused?.code, "reserved");
		assert.match(refused!.message, /An effort is named hero, a name katy now reserves for the hero mode .* katy:effort main focuses on the hero/);
		assert.equal(sh(o.main, "branch", "--show-current"), "alpha", "nothing moved");
		assert.equal((await threads(o.main)).threads.filter((one) => one.title === "Switching to hero").length, 0, "no thread opened");
		assert.match(String((await runCommand("efforts", {}, env)).markdown), /An effort is named hero, a name katy now reserves/);
		const back = await runCommand("effort", { name: "main" }, env);
		assert.deepEqual([back.state, back.to, sh(o.main, "branch", "--show-current")], ["ready", "hero", "main"]);
	} finally {
		t.done();
	}
});

test("a read resolves an older katy's main brain and marker to hero in memory, moving nothing; a switch or save moves them; both kept when they differ", async () => {
	const env = { ...process.env, NOSEDIVE_HERO: "" };
	// Read only: status and katy:brain list and read the main folder as the hero's, and move nothing, the marker included.
	const a = makeHero();
	const heroA = findHero(a, { NOSEDIVE_HERO: "" });
	writeFileSync(local(a, "BRAIN.md"), "alpha's live brain\n");
	brainMarker(a, "alpha");
	park(a, "main", "main mode's brain\n");
	const listed = listBrains(heroA, [{ id: "alpha", name: "alpha" }], "alpha");
	assert.deepEqual(listed.filter((one) => !one.current).map(({ key, effort, legacy, leftover, orphaned }) => ({ key, effort, legacy, leftover, orphaned })), [{ key: "hero", effort: "hero", legacy: true, leftover: false, orphaned: false }], "listed in memory as the hero's before it moves");
	const status = await runCommand("status", {}, { cwd: a, env });
	assert.deepEqual([parked(a, "hero"), parked(a, "main")], [null, "main mode's brain\n"], "status moved nothing");
	const brains = status.brains as { key: string; effort: string; legacy: boolean }[];
	assert.deepEqual(brains.filter((one) => one.key === "hero").map(({ effort, legacy }) => ({ effort, legacy })), [{ effort: "hero", legacy: true }]);
	const read = await runCommand("brain", { brain: "main" }, { cwd: a, env });
	assert.deepEqual([read.key, read.effort, read.text], ["hero", "hero", "main mode's brain\n"], "katy:brain main reads the hero's");
	assert.equal((await runCommand("brain", { brain: "hero" }, { cwd: a, env })).text, "main mode's brain\n");
	assert.deepEqual([parked(a, "hero"), parked(a, "main")], [null, "main mode's brain\n"], "katy:brain moved nothing");
	const marked = makeHero();
	writeFileSync(local(marked, "BRAIN.md"), "the hero's brain\n");
	brainMarker(marked, "main");
	const before = readFileSync(local(marked, "katy", "brain.json"), "utf8");
	const live = ((await runCommand("status", {}, { cwd: marked, env })).brains as { key: string; current: boolean }[]).find((one) => one.current)!;
	assert.equal(live.key, "hero", "a marker saying main reads as the hero's");
	assert.equal(readFileSync(local(marked, "katy", "brain.json"), "utf8"), before, "the marker is left as it was");
	// Under the lock (a switch or a save, through migrateBrains), it moves.
	assert.deepEqual(migrateBrains(heroA, [{ id: "alpha", name: "alpha" }], "alpha"), [{ from: "main", to: "hero" }]);
	assert.deepEqual([parked(a, "hero"), parked(a, "main")], ["main mode's brain\n", null]);
	assert.deepEqual(migrateBrains(heroA, [{ id: "alpha", name: "alpha" }], "alpha"), [], "nothing left to move");
	// A hero folder with no BRAIN.md in it (a failed write's leftover) takes main's file.
	const e = makeHero();
	const heroE = findHero(e, { NOSEDIVE_HERO: "" });
	brainMarker(e, "alpha");
	park(e, "main", "main mode's brain\n");
	mkdirSync(local(e, "katy", "efforts", "hero", "stray"), { recursive: true });
	assert.deepEqual(migrateHeroBrain(heroE), { moved: true, dropped: false, kept: false, marker: false });
	assert.deepEqual([parked(e, "hero"), existsSync(local(e, "katy", "efforts", "main"))], ["main mode's brain\n", false]);

	// A marker saying main: the live brain is the hero's. Its parked main copy with the same text is dropped; the marker says hero.
	const b = makeHero();
	const heroB = findHero(b, { NOSEDIVE_HERO: "" });
	writeFileSync(local(b, "BRAIN.md"), "the hero's brain\n");
	brainMarker(b, "main");
	park(b, "main", "the hero's brain\n");
	assert.deepEqual(migrateHeroBrain(heroB), { moved: false, dropped: true, kept: false, marker: true });
	assert.equal(currentBrainEffort(heroB), "hero");
	assert.equal(parked(b, "main"), null);

	// Both there with other text: both kept, the main copy listed as the hero's leftover.
	const c = makeHero();
	const heroC = findHero(c, { NOSEDIVE_HERO: "" });
	writeFileSync(local(c, "BRAIN.md"), "alpha's live brain\n");
	brainMarker(c, "alpha");
	park(c, "hero", "the hero's brain\n");
	park(c, "main", "an older katy's main brain\n");
	assert.deepEqual(migrateHeroBrain(heroC), { moved: false, dropped: false, kept: true, marker: false });
	assert.deepEqual([parked(c, "hero"), parked(c, "main")], ["the hero's brain\n", "an older katy's main brain\n"]);
	const both = listBrains(heroC, [{ id: "alpha", name: "alpha" }]).filter((one) => !one.current).map(({ key, effort, leftover, orphaned }) => ({ key, effort, leftover, orphaned }));
	assert.deepEqual(both.sort((x, y) => x.key.localeCompare(y.key)), [{ key: "hero", effort: "hero", leftover: false, orphaned: false }, { key: "main", effort: "hero", leftover: true, orphaned: false }]);

	// The state ref's paths, the same way: moved, or both kept when they differ.
	assert.deepEqual([...migrateBrainPaths(new Map([["katy/efforts/main/BRAIN.md", "m"]]), []).entries()], [["katy/efforts/hero/BRAIN.md", "m"]]);
	assert.deepEqual([...migrateBrainPaths(new Map([["katy/efforts/main/BRAIN.md", "m"], ["katy/efforts/hero/BRAIN.md", "m"]]), []).keys()], ["katy/efforts/hero/BRAIN.md"]);
	assert.deepEqual([...migrateBrainPaths(new Map([["katy/efforts/main/BRAIN.md", "m"], ["katy/efforts/hero/BRAIN.md", "h"]]), []).keys()].sort(), ["katy/efforts/hero/BRAIN.md", "katy/efforts/main/BRAIN.md"]);
	assert.deepEqual([...migrateBrainPaths(new Map([["katy/efforts/main/BRAIN.md", "m"]]), [], ["hero"]).keys()], ["katy/efforts/main/BRAIN.md"], "kept while the hero's brain is live here and not saved yet");
});

test("a switch back to the hero takes an older katy's parked main brain", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const env = { cwd: o.main };
		await createEffort(o, "alpha");
		await runCommand("effort", { name: "alpha" }, env);
		// The switch into alpha parked the hero's own brain: an older katy left its main one instead.
		rmSync(local(o.main, "katy", "efforts", "hero"), { recursive: true, force: true });
		park(o.main, "main", "an older katy's main mode brain\n");
		const back = await runCommand("effort", { name: "hero" }, env);
		assert.equal(back.state, "ready");
		assert.equal(readFileSync(local(o.main, "BRAIN.md"), "utf8"), "an older katy's main mode brain\n");
		assert.deepEqual([parked(o.main, "main"), parked(o.main, "hero")], [null, null], "taken into BRAIN.md, nothing left parked");
		assert.equal(currentBrainEffort(findHero(o.main, { ...process.env, NOSEDIVE_HERO: "" })), "hero");
	} finally {
		t.done();
	}
});

test("a save moves an older katy's main brain on the state ref to hero", async () => {
	const remote = mkdtempSync(join(tmpdir(), "katy-remote-"));
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	sh(a, "config", "user.email", "pilot@example.com");
	sh(a, "config", "user.name", "Pilot");
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot", NOSEDIVE_USER_DIR: mkdtempSync(join(tmpdir(), "katy-home-")) };
	const ref = "refs/nosedive/pilot/test-pilot/state";
	const files = () => sh(remote, "ls-tree", "-r", "--name-only", ref).split("\n").filter((path) => path.startsWith("katy/efforts/"));
	writeFileSync(local(a, "BRAIN.md"), "alpha's live brain\n");
	brainMarker(a, "alpha");
	park(a, "main", "main mode's brain\n");
	await runCommand("state", { step: "save" }, { cwd: a, env });
	assert.deepEqual(files(), ["katy/efforts/hero/BRAIN.md"]);
	assert.equal(sh(remote, "show", `${ref}:katy/efforts/hero/BRAIN.md`), "main mode's brain");
	assert.deepEqual([parked(a, "hero"), parked(a, "main")], ["main mode's brain\n", null]);
});

test("an older app's find-work with effort main asks in the hero: its request, title and categories say hero", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const env = { cwd: o.main };
		const roster = (await runCommand("agents", {}, env)) as { roster: { name: string }[] };
		const [one, two] = roster.roster.map((a) => a.name);
		const asked = await runCommand("find-work", { agents: [one, two], category: "tidy", effort: "main", pilot: PILOT }, env);
		const { items, threads: all } = await threads(o.main);
		assert.equal(all.find((x) => x.id === asked.thread)!.title, "Find work for 2 idle agents (hero)");
		const request = items.find((x) => x.kind === "request" && (x as { id?: string }).id === asked.thread) as { data?: Record<string, string> } | undefined;
		assert.equal(request?.data?.effort, "hero");
		assert.equal(all.find((x) => x.id === asked.thread)!.effort, null, "tagged with the hero (no effort)");
	} finally {
		t.done();
	}
});

test("an effort an older katy let take the name hero never takes the hero mode's parked brain, here or on the state ref", () => {
	const dir = makeHero();
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const ID = "01a26000-0000-7000-8000-0000000000e1";
	const efforts = [{ id: ID, name: "hero" }];
	writeFileSync(local(dir, "BRAIN.md"), "alpha's live brain\n");
	brainMarker(dir, "alpha");
	park(dir, "hero", "the hero mode's brain\n");
	assert.deepEqual(migrateBrains(hero, efforts, "alpha"), []);
	assert.deepEqual([parked(dir, "hero"), parked(dir, ID)], ["the hero mode's brain\n", null], "the hero folder stays the hero mode's");
	assert.deepEqual(listBrains(hero, efforts, "alpha").filter((one) => !one.current).map(({ key, effort, effortId }) => ({ key, effort, effortId })), [{ key: "hero", effort: "hero", effortId: null }]);
	const state = new Map([["katy/efforts/hero/BRAIN.md", "h"]]);
	assert.deepEqual([...migrateBrainPaths(state, efforts).keys()], ["katy/efforts/hero/BRAIN.md"]);
});

test("a save migrates the brains only under the switch lock: while a switch holds it, the save moves nothing; the lock is released after", async () => {
	const remote = mkdtempSync(join(tmpdir(), "katy-remote-"));
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	sh(a, "config", "user.email", "pilot@example.com");
	sh(a, "config", "user.name", "Pilot");
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot", NOSEDIVE_USER_DIR: mkdtempSync(join(tmpdir(), "katy-home-")) };
	writeFileSync(local(a, "BRAIN.md"), "alpha's live brain\n");
	brainMarker(a, "alpha");
	park(a, "main", "main mode's brain\n");
	// A switch in flight (a live process holds the lock): the save leaves the brains to it.
	const held = JSON.stringify({ pid: process.pid, to: "alpha", since: new Date().toISOString() });
	writeFileSync(switchingFile(a), held);
	await runCommand("state", { step: "save" }, { cwd: a, env });
	assert.deepEqual([parked(a, "hero"), parked(a, "main")], [null, "main mode's brain\n"], "nothing moved under another's lock");
	assert.equal(readFileSync(switchingFile(a), "utf8"), held, "the switch's lock untouched");
	rmSync(switchingFile(a));
	// No switch: the save takes the lock, moves them, and lets it go.
	await runCommand("state", { step: "save" }, { cwd: a, env });
	assert.deepEqual([parked(a, "hero"), parked(a, "main")], ["main mode's brain\n", null]);
	assert.equal(existsSync(switchingFile(a)), false, "the lock is released");
});

/** A pid no process has any more: a child that has exited. */
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;

test("a save leaves a dead switch's record to reapSwitch and migrates nothing; a dead save's own record is reaped as no switch", async () => {
	const remote = mkdtempSync(join(tmpdir(), "katy-remote-"));
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const a = makeHero();
	sh(a, "remote", "add", "origin", remote);
	sh(a, "push", "-q", "origin", "main");
	sh(a, "config", "user.email", "pilot@example.com");
	sh(a, "config", "user.name", "Pilot");
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot", NOSEDIVE_USER_DIR: mkdtempSync(join(tmpdir(), "katy-home-")) };
	writeFileSync(local(a, "BRAIN.md"), "alpha's live brain\n");
	brainMarker(a, "alpha");
	park(a, "main", "main mode's brain\n");
	// A switch whose process died mid-way: its record is reapSwitch's (its thread told, the checkout put back), never a save's.
	const dead = JSON.stringify({ pid: deadPid(), to: "alpha", since: new Date().toISOString(), thread: "t1", fromBranch: "main" });
	writeFileSync(switchingFile(a), dead);
	await runCommand("state", { step: "save" }, { cwd: a, env });
	assert.equal(readFileSync(switchingFile(a), "utf8"), dead, "the dead switch's record survives the save");
	assert.deepEqual([parked(a, "hero"), parked(a, "main")], [null, "main mode's brain\n"], "and the save migrated nothing");
	// A save's own record whose process died: reapSwitch says nothing and moves nothing; the next taker clears it.
	const hero = findHero(a, { NOSEDIVE_HERO: "" });
	const lost = JSON.stringify({ pid: deadPid(), to: BRAIN_MIGRATION, since: new Date().toISOString() });
	writeFileSync(switchingFile(a), lost);
	const before = (await threads(a)).items.length;
	assert.equal(await reapSwitch(hero, heroChannel(hero)), null);
	assert.equal(readFileSync(switchingFile(a), "utf8"), lost, "left for the next taker");
	assert.equal((await threads(a)).items.length, before, "nothing said in the conversation");
	const next = takeSwitching(a, "alpha");
	assert.equal(JSON.parse(readFileSync(switchingFile(a), "utf8")).to, "alpha", "the next taker cleared it as stale");
	next.release();
	// With it gone, a save migrates under the lock again.
	await runCommand("state", { step: "save" }, { cwd: a, env });
	assert.deepEqual([parked(a, "hero"), parked(a, "main")], ["main mode's brain\n", null]);
});
