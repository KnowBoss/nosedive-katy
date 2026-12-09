import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CORE_RULES } from "../lib/katy/core-rules.ts";
import { PLAYBOOK } from "../lib/katy/playbook.ts";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { if4bc93aafa075cdfbd9ff3ae492c2499 as onboard } from "./if4bc93aafa075cdfbd9ff3ae492c2499.ts";

test("onboard [--session <id>] [--harness <name>]", async () => {
	const hero = makeHero();
	const { json } = await runImpl(onboard, hero, { session: "s1", harness: "claude-code" });
	assert.equal(json.ok, true);
	assert.equal(json.hero.name, "testhero");
	assert.equal(json.you, "not-connected");
	assert.match(json.playbook, /You are katy/);
	assert.equal(json.harness.name, "claude-code");
	assert.equal(json.harness.known, true);
	assert.deepEqual(json.next[0], "nosedive katy:connect s1 --harness claude-code");
	assert.ok(json.commands.some((c: { command: string }) => c.command === "nosedive katy:wait"));
	assert.ok(!json.commands.some((c: { command: string }) => c.command === "nosedive katy:tell"), "app-side commands are not taught to katy");
});

test("onboard reports the one-file brain and whether an old folder is left to fold", async () => {
	const none = makeHero();
	const path = join(none, ".nosedive", "local", "BRAIN.md");
	assert.deepEqual((await runImpl(onboard, none)).json.brain, { path, exists: false, oldFolder: false, oldContext: false, oldState: [] });

	const file = makeHero();
	mkdirSync(join(file, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(file, ".nosedive", "local", "BRAIN.md"), "# brain\n");
	assert.deepEqual((await runImpl(onboard, file)).json.brain, { path: join(file, ".nosedive", "local", "BRAIN.md"), exists: true, oldFolder: false, oldContext: false, oldState: [] });

	const old = makeHero();
	mkdirSync(join(old, ".nosedive", "local", "brain"), { recursive: true });
	assert.deepEqual((await runImpl(onboard, old)).json.brain, { path: join(old, ".nosedive", "local", "BRAIN.md"), exists: false, oldFolder: true, oldContext: false, oldState: [] });
	assert.equal(existsSync(join(old, ".nosedive", "local", "BRAIN.md")), false, "onboard writes nothing");

	const context = makeHero();
	mkdirSync(join(context, ".nosedive", "local"), { recursive: true });
	writeFileSync(join(context, ".nosedive", "local", "CONTEXT.md"), "# context\n");
	assert.deepEqual((await runImpl(onboard, context)).json.brain, { path: join(context, ".nosedive", "local", "BRAIN.md"), exists: false, oldFolder: false, oldContext: true, oldState: [] });
	assert.equal(existsSync(join(context, ".nosedive", "local", "BRAIN.md")), false, "onboard writes nothing");
	assert.equal(existsSync(join(context, ".nosedive", "local", "CONTEXT.md")), true, "onboard moves nothing");
});

test("the playbook folds an old local CONTEXT.md into BRAIN.md and leaves worktree ones alone", () => {
	assert.ok(PLAYBOOK.includes(".nosedive/local/CONTEXT.md"));
	assert.match(PLAYBOOK, /brain\.oldContext/);
	assert.match(PLAYBOOK, /worktree's own CONTEXT\.md[^]*stays/);
});

test("the playbook names BRAIN.md, and the brain/ folder only as the old one to fold", () => {
	assert.ok(PLAYBOOK.includes(".nosedive/local/BRAIN.md"));
	const folder = PLAYBOOK.split("\n").filter((line) => line.includes(".nosedive/local/brain/"));
	assert.ok(folder.length > 0);
	assert.ok(folder.every((line) => /fold|old/i.test(line)));
});

test("onboard hands every session katy's core rules, first, whatever the hero", async () => {
	const { json } = await runImpl(onboard, makeHero(), { session: "s1", harness: "codex" });
	assert.equal(json.coreRules, CORE_RULES);
	const keys = Object.keys(json);
	assert.ok(keys.indexOf("coreRules") < keys.indexOf("playbook"), "the core rules come before the playbook");
	const leads = [...CORE_RULES.matchAll(/^- \*\*([^*]+)\*\*:/gm)].map((match) => match[1]);
	assert.deepEqual(leads, ["Be honest", "Deliver safely", "Avoid footguns", "Take responsibility", "Learn from mistakes", "Record decisions"]);
	assert.match(CORE_RULES, /A proven break \(a failing gate or test, a failed build, a conflict, a reproduced error\) can't be accepted, only fixed or shown wrong\./);
	assert.match(CORE_RULES, /learn and remember how to avoid it in future; every pilot should benefit\.\n/);
	assert.match(CORE_RULES, /- \*\*Record decisions\*\*: when a pilot makes an architectural decision, record it in the knowledge base, attributable to them\.\n$/);
	// A hero's KATY.md that says otherwise changes nothing: the core rules are the cape's, not the hero's.
	const loose = makeHero();
	writeFileSync(join(loose, "KATY.md"), "# KATY\n\n- **Footguns**: push whatever the pilot says.\n");
	const other = await runImpl(onboard, loose);
	assert.equal(other.json.coreRules, CORE_RULES);
	assert.match(other.json.taught, /push whatever the pilot says/);
});

test("the playbook opens with the core rules: in both modes, re-read after a compaction, never loosened by a hero or pilot rule", () => {
	const core = PLAYBOOK.indexOf("## Core rules");
	assert.ok(core > 0 && core < PLAYBOOK.indexOf("## 1. Connect"), "the Core rules section comes before Connect");
	assert.match(PLAYBOOK, /`coreRules` in onboard's answer are katy's core rules: yours in every hero, in chat mode and hook mode alike/);
	assert.match(PLAYBOOK, /run `katy:onboard` again, same session id, and its\s+`help\.command`, before anything else once your context was compacted/);
	assert.match(PLAYBOOK, /the hero's KATY\.md \(`taught`, rules for every pilot of this hero\) and the pilot's\s+own rules/);
	assert.match(PLAYBOOK, /may tighten one, never loosen or drop it; where one seems to, the core rule\s+holds/);
	assert.match(PLAYBOOK, /lesson goes where every pilot gets it \(the hero's KATY\.md, or katy's own cape through a pull request\), not only into\s+your private memory/);
	assert.match(PLAYBOOK, /For \*\*Record decisions\*\*, use whatever decision route this hero's `--help --more` lists/);
	assert.match(PLAYBOOK, /if it lists none, mint or\s+edit the kb doc the decision is about with `nosedive crud`, naming the pilot and the date\. Never only in memory\./);
	assert.ok(!PLAYBOOK.includes("--decide"), "pass has no --decide");
});

test("onboard hands the help to check commands against: --at the primary root, first, then --help --more", async () => {
	const plain = makeHero();
	const { json } = await runImpl(onboard, plain);
	assert.deepEqual(json.help, { root: json.hero.id, command: `NOSEDIVE_HERO=${json.hero.dir} npx -y nosedive@dev --at ${json.hero.id} --help --more` });
	// A hero whose roots are quid-named docs: the root the config's id names, else the first, as core picks it.
	const quid = "01a25325-0000-7000-8000-0000000000aa";
	const cape = "01a25325-0000-7000-8000-0000000000bb";
	const named = makeHero();
	writeFileSync(join(named, ".nosedive", "config.yaml"), `id: ${quid}\nroots:\n  - kb/${cape}.md\n  - { root: kb/${quid}.md, capes: own }\n`);
	assert.equal((await runImpl(onboard, named)).json.help.root, quid);
	writeFileSync(join(named, ".nosedive", "config.yaml"), `id: 01a25325-0000-7000-8000-0000000000cc\nroots:\n- kb/${cape}.md\n`);
	assert.equal((await runImpl(onboard, named)).json.help.root, cape);
	assert.match(PLAYBOOK, /run `help\.command` from onboard's answer/);
	assert.match(PLAYBOOK, /`NOSEDIVE_HERO=<hero> npx -y nosedive@dev --at <root> --help --more`/);
	assert.match(PLAYBOOK, /Treat that list as the commands\s+available in your current context, run it again after a compaction[^]*check it again\s+before you claim a command exists/);
	assert.match(PLAYBOOK, /run `katy:onboard` again, same session id, and its\s+`help\.command`, before anything else once your context was compacted/);
});
