import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { findHero } from "./hero.ts";
import { AGENT_NAME, assign, configFile, ensureRoster, fire, hire, lastActivity, parseRoster, randomNames, release, rosterView, withRoster, worktreeAgent } from "./roster.ts";
import { rosterHero } from "./test-hero.ts";

// Ported from team-nosedive's bridge roster tests (capes/bridge/src/i6f9168f…, ibc2a2a0…, ia37c2c0…).

const FEAT = "01a24214-83bf-7339-a6c1-1f5480329875";
const DIVE = "01a24214-83bf-7339-a6c1-1f54803298d1";

test("roster names are random, unique, lowercase first-last", () => {
	const names = randomNames(30);
	assert.equal(new Set(names).size, 30);
	for (const n of names) assert.match(n, AGENT_NAME);
});

test("roster: parsed from a block or flow orchestrator entry, with concurrent-subagents as the fallback count", () => {
	assert.deepEqual(parseRoster("orchestrator:\n  subagents: [ada-voss, milo-hart]\n"), { names: ["ada-voss", "milo-hart"], concurrent: null });
	assert.deepEqual(parseRoster("orchestrator:\n  subagents:\n    - ada-voss\n    - 'milo-hart'\nbridge:\n  port: 1\n"), { names: ["ada-voss", "milo-hart"], concurrent: null });
	assert.deepEqual(parseRoster("orchestrator: { subagents: [ada-voss], concurrent-subagents: 3 }\n"), { names: ["ada-voss"], concurrent: 3 });
	assert.deepEqual(parseRoster("orchestrator:\n  concurrent-subagents: 4\n"), { names: null, concurrent: 4 });
	assert.deepEqual(parseRoster(null), { names: null, concurrent: null });
});

test("roster: written under orchestrator, replacing concurrent-subagents, the rest of the file kept", () => {
	assert.equal(withRoster("orchestrator:\n  concurrent-subagents: 4\n", ["a-b", "c-d"]), "orchestrator:\n  subagents: [a-b, c-d]\n");
	assert.equal(withRoster("bridge:\n  port: 5\norchestrator:\n  other: x\n  subagents:\n    - a-b\n# end\n", ["c-d"]), "bridge:\n  port: 5\norchestrator:\n  other: x\n  subagents: [c-d]\n# end\n");
	assert.equal(withRoster("orchestrator: { concurrent-subagents: 2, other: x }\n", ["a-b"]), "orchestrator:\n  other: x\n  subagents: [a-b]\n");
	assert.equal(withRoster("bridge:\n  port: 5", ["a-b"]), "bridge:\n  port: 5\norchestrator:\n  subagents: [a-b]\n");
	assert.equal(withRoster(null, ["a-b"]), "orchestrator:\n  subagents: [a-b]\n");
	assert.deepEqual(parseRoster(withRoster("orchestrator:\n  concurrent-subagents: 4\n", ["a-b", "c-d"])).names, ["a-b", "c-d"], "round trip");
});

test("roster: made when missing (concurrent-subagents names, else 4), kept once there; hire adds, fire removes an idle one, never the last", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "bridge:\n  port: 47001\norchestrator:\n  concurrent-subagents: 2\n");
		const made = ensureRoster(hero);
		assert.equal(made.names.length, 2);
		assert.deepEqual(made.generated, made.names);
		assert.match(readFileSync(configFile(hero), "utf8"), /^bridge:\n {2}port: 47001\norchestrator:\n {2}subagents: \[/);
		assert.deepEqual(ensureRoster(hero), { names: made.names, generated: [] }, "kept");
		const n = hire(hero);
		assert.ok(!made.names.includes(n));
		assert.deepEqual(ensureRoster(hero).names, [...made.names, n]);
		assert.throws(() => hire(hero, n), /already on the roster/);
		assert.equal(hire(hero, "zed-zed"), "zed-zed", "a named hire");
		fire(hero, "zed-zed");
		fire(hero, made.names[0]!);
		assert.deepEqual(ensureRoster(hero).names, [made.names[1], n]);
		assign(hero, n, h.a);
		assert.throws(() => fire(hero, n), (e: { code?: string }) => e.code === "busy");
		assert.throws(() => fire(hero, "no-one"), /isn't on the roster/);
		release(hero, n);
		fire(hero, n);
		assert.throws(() => fire(hero, made.names[1]!), /at least one/);
		rmSync(configFile(hero));
		assert.equal(ensureRoster(hero).names.length, 4, "no config: 4");
	} finally {
		h.done();
	}
});

test("assign and release set and unset the worktree's own git config, validating the name, worktree, feat and dive", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "orchestrator:\n  subagents: [ada-voss, milo-hart]\n");
		const before = h.git(h.dir, "config", "--local", "--list").stdout;
		const w = assign(hero, "ada-voss", h.a, { feat: FEAT, dive: DIVE });
		assert.deepEqual([w.agent, w.feat, w.dive, w.branch], ["ada-voss", FEAT, DIVE, "a"]);
		const since = worktreeAgent(h.a).since!;
		assert.ok(Math.abs(Date.parse(since) - Date.now()) < 60_000, "the assignment time is recorded (nosedive.agentSince)");
		assert.deepEqual(worktreeAgent(h.a), { agent: "ada-voss", feat: FEAT, dive: DIVE, since });
		assert.deepEqual(worktreeAgent(h.b), { agent: null, feat: null, dive: null, since: null }, "only that worktree");
		assert.equal(h.git(h.dir, "config", "--local", "--list").stdout, before, "no repo-level config changed");
		const code = (want: string) => (e: { code?: string }) => e.code === want;
		assert.throws(() => assign(hero, "zed-zed", h.b), code("missing"), "off the roster");
		assert.throws(() => assign(hero, "ada-voss", h.b), code("busy"), "busy elsewhere");
		assert.throws(() => assign(hero, "milo-hart", h.a), code("taken"), "a taken worktree");
		assert.throws(() => assign(hero, "milo-hart", h.dir), code("not-a-worktree"), "the main checkout is katy's");
		assert.throws(() => assign(hero, "milo-hart", join(h.dir, "..")), code("not-a-worktree"), "not a hero worktree");
		assert.throws(() => assign(hero, "milo-hart", h.b, { feat: "feat-name" }), /feat doc's id/, "a bad feat");
		assert.throws(() => assign(hero, "milo-hart", h.b, { dive: "x" }), /dive doc's id/, "a bad dive");
		assert.equal(assign(hero, "ada-voss", h.a).agent, "ada-voss", "assigning again is fine");
		assert.equal(worktreeAgent(h.a).since, since, "and keeps its assignment time");
		const view = rosterView(hero);
		assert.deepEqual(view.roster.map((r) => [r.name, r.busy, r.worktree?.feat ?? null]), [["ada-voss", true, FEAT], ["milo-hart", false, null]]);
		assert.ok(view.roster[0]!.activeAt, "a busy name has a last activity");
		assert.equal(release(hero, "ada-voss")!.path, h.a);
		assert.deepEqual(worktreeAgent(h.a), { agent: null, feat: FEAT, dive: DIVE, since: null }, "the feat and dive stay");
		assert.equal(h.git(h.a, "config", "--worktree", "--get", "nosedive.agentSince").status, 1, "its assignment time goes with it");
		assert.equal(release(hero, "ada-voss"), null, "idle: a no-op");
		assert.throws(() => release(hero, "zed-zed"), /isn't on the roster/);
	} finally {
		h.done();
	}
});

test("assign refuses without extensions.worktreeConfig, and never sets it", () => {
	const h = rosterHero(false);
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "orchestrator:\n  subagents: [ada-voss]\n");
		assert.throws(() => assign(hero, "ada-voss", h.a), (e: { code?: string }) => e.code === "no-worktree-config");
		assert.equal(h.git(h.dir, "config", "--get", "extensions.worktreeConfig").stdout, "");
		assert.equal(h.git(h.dir, "config", "--get", "nosedive.agent").stdout, "");
		assert.equal(rosterView(hero).roster[0]!.busy, false);
		assert.equal(rosterView(hero).worktreeConfig, false);
	} finally {
		h.done();
	}
});

test("busy names come first, the most recently active on top, then idle ones by name", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "orchestrator:\n  subagents: [zed-moss, ada-voss, milo-hart]\n");
		assign(hero, "milo-hart", h.a);
		assign(hero, "zed-moss", h.b);
		// zed-moss's worktree changed a moment ago: it was active last.
		writeFileSync(join(h.b, "new.txt"), "x");
		const order = rosterView(hero).roster.map((r) => r.name);
		assert.deepEqual(order, ["zed-moss", "milo-hart", "ada-voss"]);
		assert.ok(Date.parse(lastActivity(h.b)!) >= Date.parse(lastActivity(h.a)!));
	} finally {
		h.done();
	}
});

test("an app's resent hire (the same rpc key) adds one name to the roster, and answers with the first", async () => {
	const { runCommand } = await import("./commands.ts");
	const h = rosterHero();
	try {
		const env = { cwd: h.dir };
		const first = await runCommand("hire", { pilot: "dan", via: "brij", key: "hire-1" }, env);
		const again = await runCommand("hire", { pilot: "dan", via: "brij", key: "hire-1" }, env);
		assert.equal(again.duplicate, true);
		assert.equal(again.id, first.id);
		assert.deepEqual(ensureRoster(findHero(h.dir, {})).names, ["ada-stone", first.name]);
	} finally {
		h.done();
	}
});
