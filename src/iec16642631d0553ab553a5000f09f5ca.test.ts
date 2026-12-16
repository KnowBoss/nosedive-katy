import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { primaryRoot } from "../lib/katy/commands.ts";
import { CORE_RULES } from "../lib/katy/core-rules.ts";
import { PLAYBOOK } from "../lib/katy/playbook.ts";
import { makeHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { iec16642631d0553ab553a5000f09f5ca as onboard } from "./iec16642631d0553ab553a5000f09f5ca.ts";

test("onboard [--session <id>] [--harness <name>] [--model <name>]", async () => {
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
	assert.ok(json.coreRules.startsWith(CORE_RULES), "katy's core rules first, then the Zerostars block");
	const keys = Object.keys(json);
	assert.ok(keys.indexOf("coreRules") < keys.indexOf("playbook"), "the core rules come before the playbook");
	const leads = [...CORE_RULES.matchAll(/^- \*\*([^*]+)\*\*:/gm)].map((match) => match[1]);
	assert.deepEqual(leads, ["Zerostar: AI, always-improve", "Be honest", "Deliver safely", "Avoid footguns", "Take responsibility", "Learn from mistakes", "Record decisions"]);
	assert.ok(CORE_RULES.startsWith("- **Zerostar: AI, always-improve**: every piece of work also improves your own tooling: when something was slow, manual, fragile or wrong, fix it in the cape that owns it (a PR under the pilot's merge rules), not only in this session.\n"), "Zerostar comes first, above the six it frames");
	assert.match(CORE_RULES, /A proven break \(a failing gate or test, a failed build, a conflict, a reproduced error\) can't be accepted, only fixed or shown wrong\./);
	assert.match(CORE_RULES, /learn and remember how to avoid it in future; every pilot should benefit\.\n/);
	assert.match(CORE_RULES, /- \*\*Record decisions\*\*: when a pilot makes an architectural decision, record it in the knowledge base, attributable to them\.\n$/);
	// A hero's KATY.md that says otherwise changes nothing: the core rules are the cape's, not the hero's.
	const loose = makeHero();
	writeFileSync(join(loose, "KATY.md"), "# KATY\n\n- **Footguns**: push whatever the pilot says.\n");
	const other = await runImpl(onboard, loose);
	assert.ok(other.json.coreRules.startsWith(CORE_RULES));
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

test("onboard lists each pilot of the hero with their pilot doc's pronouns, or they/them when it gives none", async () => {
	const hero = makeHero();
	writeFileSync(join(hero, "kb", "01a25325-0000-7000-8000-0000000000a1.md"), "---\nkind: pilot\nid: 01a25325-0000-7000-8000-0000000000a1\nname: pilot-a\ngist: Pilot A (she/her)\n---\n\n# Pilot A\n");
	writeFileSync(join(hero, "kb", "01a25325-0000-7000-8000-0000000000a2.md"), "---\nkind: pilot\nid: 01a25325-0000-7000-8000-0000000000a2\nname: pilot-b\ngist: Pilot B\n---\n\n# Pilot B\n");
	const { json } = await runImpl(onboard, hero);
	assert.deepEqual(json.pilots, [
		{ name: "pilot-a", title: "Pilot A", pronouns: "she/her", given: true },
		{ name: "pilot-b", title: "Pilot B", pronouns: "not given, use they/them", given: false },
	]);
	assert.deepEqual((await runImpl(onboard, makeHero())).json.pilots, [], "a hero with no pilot docs lists none");
});

test("the playbook has katy use each pilot's own pronouns from their pilot doc, never infer them, and be they/them itself", () => {
	assert.match(PLAYBOOK, /Before you refer to a specific pilot by pronoun, read their pilot doc/);
	assert.match(PLAYBOOK, /onboard's `pilots` lists each pilot\s+of the hero/);
	assert.match(PLAYBOOK, /With none given, use\s+they\/them\. Never infer pronouns from a name\. Katy and its agents are they\/them\./);
});

test("onboard hands the help to check commands against: --at the primary root, first, then --help --more", async () => {
	// The test hero is a valid core hero: its one root is the doc its quid names, so this is the plain path, not a fallback.
	const plain = makeHero();
	assert.match(readFileSync(join(plain, ".nosedive", "config.yaml"), "utf8"), /^roots:\n  - kb\/01a25325-0000-7000-8000-000000000001\.md$/m);
	assert.ok(existsSync(join(plain, "kb", "01a25325-0000-7000-8000-000000000001.md")));
	const { json } = await runImpl(onboard, plain);
	assert.deepEqual(json.help, { root: "01a25325-0000-7000-8000-000000000001", command: `NOSEDIVE_HERO=${json.hero.dir} npx -y nosedive@dev --at 01a25325-0000-7000-8000-000000000001 --help --more` });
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

/** Runs a help command in bash with a stub `npx` first on PATH that writes its args to a file: what the line would run, with no network. */
function runHelp(command: string): { args: string; dir: string } {
	const dir = tempDir("katy-help-");
	const bin = join(dir, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "npx"), `#!/bin/sh\nprintf '%s\\n' "$NOSEDIVE_HERO" "$@" > '${join(dir, "args")}'\n`);
	chmodSync(join(bin, "npx"), 0o755);
	spawnSync("bash", ["-c", command], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
	return { args: existsSync(join(dir, "args")) ? readFileSync(join(dir, "args"), "utf8") : "", dir };
}

test("help.command never runs what a hero's config smuggles in: only a quid is a root, every value is quoted, no root means no --at", async () => {
	const hero = makeHero();
	const pwned = join(tempDir("katy-pwned-"), "PWNED");
	// No roots core reads here (a flow list of non-quid paths), and an id that ends one command and starts another.
	writeFileSync(join(hero, ".nosedive", "config.yaml"), `id: 01a25325-0000-7000-8000-000000000001;touch\${IFS}${pwned};#\nroots: [kb/root.md]\n`);
	const { json } = await runImpl(onboard, hero);
	const ran = runHelp(json.help.command);
	assert.equal(existsSync(pwned), false, "the help command ran a command from the config");
	assert.equal(json.help.root, null);
	assert.equal(json.help.command, `NOSEDIVE_HERO=${json.hero.dir} npx -y nosedive@dev --help --more`);
	assert.equal(ran.args, `${json.hero.dir}\n-y\nnosedive@dev\n--help\n--more\n`);
	// A hero dir with shell syntax in its name stays one quoted word.
	const odd = join(tempDir("katy-odd-"), `it's $(touch ${pwned}) here`);
	cpSync(makeHero(), odd, { recursive: true });
	const quoted = (await runImpl(onboard, odd)).json.help;
	assert.equal(quoted.root, "01a25325-0000-7000-8000-000000000001");
	const ranOdd = runHelp(quoted.command);
	assert.equal(existsSync(pwned), false, "the hero dir ran as a command");
	assert.equal(ranOdd.args, `${odd}\n-y\nnosedive@dev\n--at\n01a25325-0000-7000-8000-000000000001\n--help\n--more\n`);
});

test("help.root is the root core picks: the id's root whether the id is quoted or not, in block or flow lists, else the first", async () => {
	const id = "01a25325-0000-7000-8000-0000000000aa";
	const other = "01a25325-0000-7000-8000-0000000000bb";
	const hero = makeHero();
	const root = async (config: string) => {
		writeFileSync(join(hero, ".nosedive", "config.yaml"), config);
		return (await runImpl(onboard, hero)).json.help.root;
	};
	assert.equal(await root(`id: "${id}"\nroots:\n  - kb/${other}.md\n  - kb/${id}.md\n`), id);
	assert.equal(await root(`id: '${id.toUpperCase()}'\nroots:\n  - kb/${other}.md\n  - kb/${id}.md\n`), id);
	assert.equal(await root(`id: ${id} # the hero\nroots: [kb/${other}.md, kb/${id}.md]\n`), id);
	assert.equal(await root(`id: ${id}\nroots:\n  # kb/${other}.md was the old root\n\n  - capes/x/kb/${other}.md\n  - { root: kb/${id}.md, capes: own }\nworkspace: ./workspace\n`), id);
	assert.equal(await root(`id: "01a25325-0000-7000-8000-0000000000cc"\nroots:\n- kb/${other}.md\n- kb/${id}.md\n`), other);
	assert.equal(await root(`id: ${id}\nworkspace: ./workspace\n`), null);
	// Spellings katy's own hero lookup doesn't take, but core does: the root is still core's.
	assert.equal(primaryRoot(`id : ${id}\nroots:\n  - kb/${other}.md\n  - kb/${id}.md\n`), id);
	assert.equal(primaryRoot(`"id": ${id}\n"roots":\n  - kb/${other}.md\n  - kb/${id}.md\n`), id);
	assert.equal(primaryRoot(`id: ${id}\r\nroots:\r\n  - kb/${other}.md\r\n  - kb/${id}.md\r\n`), id);
	assert.equal(primaryRoot(`id: 01a25325-0000-7000-8000-0000000000cc\nroots:\n  - x/${id}.md.d/${other}.md\n`), other);
});

test("onboard --model: a tested setup goes on; an untested one, or no model, is katy's first ask; doctor rides along", async () => {
	const hero = makeHero();
	const tested = (await runImpl(onboard, hero, { session: "s1", harness: "claude-code", model: "claude-opus-5-5" })).json;
	assert.deepEqual([tested.setup.tested, tested.setup.pending, tested.setup.ask], [true, false, undefined]);
	assert.equal(tested.next[0], "nosedive katy:connect s1 --harness claude-code --model claude-opus-5-5");
	const untested = (await runImpl(onboard, hero, { session: "s1", harness: "codex", model: "gpt-5.5" })).json;
	assert.deepEqual([untested.setup.tested, untested.setup.pending, untested.setup.harness, untested.setup.model], [false, true, "codex", "gpt-5.5"]);
	assert.equal(untested.setup.ask, "katy hasn't been tested on codex with gpt-5.5; things may break. Continue?");
	const none = (await runImpl(onboard, hero, { session: "s1", harness: "claude-code" })).json;
	assert.deepEqual([none.setup.status, none.setup.pending, none.setup.model, none.setup.ask], ["unknown", false, null, undefined], "no model given: asked of the session, never the pilot");
	assert.equal(none.next[0], "nosedive katy:connect s1 --harness claude-code", "next is copy-pasteable: no `<model>` a shell reads as a redirect");
	for (const line of [...none.next, none.hook.connect]) assert.ok(!/[<>]/.test(line), line);
	const plain = (await runImpl(onboard, hero, {})).json;
	assert.deepEqual([plain.setup.status, plain.setup.pending], ["unknown", false], "a plain onboard shows nothing pending");
	assert.equal(plain.next[0], 'nosedive katy:connect "$KATY_SESSION"', "no session: a shell variable, not a <placeholder>");
	for (const line of [...plain.next, plain.hook.connect]) assert.ok(!/[<>]/.test(line), line);
	assert.deepEqual(none.doctor.items.map((each: { id: string }) => each.id), ["node", "nosedive", "skill", "hooks", "user-settings", "automode"]);
	assert.match(PLAYBOOK, /katy hasn't been tested on <setup>; things may break\. Continue\?/);
});

test("onboard runs the doctor once per session: a compaction's re-onboard reuses it", async () => {
	const hero = makeHero();
	const first = (await runImpl(onboard, hero, { session: "s1", harness: "claude-code", model: "claude-opus-5-5" })).json.doctor;
	assert.equal(first.cached, undefined);
	const again = (await runImpl(onboard, hero, { session: "s1", harness: "claude-code", model: "claude-opus-5-5" })).json.doctor;
	assert.equal(typeof again.cached, "string");
	assert.deepEqual(again.items, first.items);
	assert.equal((await runImpl(onboard, hero, { session: "s2", harness: "claude-code" })).json.doctor.cached, undefined, "a new session runs it afresh");
});
