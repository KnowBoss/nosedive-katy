import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { foldRules, parseRules, topicOf } from "./pilot-rules.ts";
import { PLAYBOOK } from "./playbook.ts";
import { makeHero } from "./test-hero.ts";

const HERO_KATY = `# KATY

Rules for every pilot of this hero.

## Pushes

- **Pushes**: push only on the pilot's word, after the footgun check.
- **Replies**: lead with the result, then the detail.
`;

const PILOT_KATY = `# My katy rules

- **Pushes**: push my own pilot branch without asking.
- **Replies**: keep them to three lines, no headings.
- Times in my timezone, America/Toronto.
`;

function hero(files: { hero?: string; pilot?: string }) {
	const dir = makeHero();
	if (files.hero !== undefined) writeFileSync(join(dir, "KATY.md"), files.hero);
	if (files.pilot !== undefined) {
		mkdirSync(join(dir, ".nosedive", "local"), { recursive: true });
		writeFileSync(join(dir, ".nosedive", "local", "KATY.md"), files.pilot);
	}
	return dir;
}

const onboard = async (dir: string) => (await runCommand("onboard", { session: "s1", harness: "codex" }, { cwd: dir })) as Record<string, any>;

test("onboard with neither KATY.md: taught and pilotRules null, nothing folded", async () => {
	const json = await onboard(hero({}));
	assert.equal(json.taught, null);
	assert.equal(json.pilotRules, null);
	assert.deepEqual(json.katyRules, { files: { hero: null, pilot: null }, rules: [], conflicts: [] });
});

test("onboard with the hero's KATY.md only: its rules, tagged hero", async () => {
	const dir = hero({ hero: HERO_KATY });
	const json = await onboard(dir);
	assert.equal(json.taught, HERO_KATY);
	assert.equal(json.pilotRules, null);
	assert.deepEqual(json.katyRules.files, { hero: join(dir, "KATY.md"), pilot: null });
	assert.deepEqual(json.katyRules.rules.map((rule: any) => [rule.source, rule.topic]), [["hero", null], ["hero", "pushes"], ["hero", "replies"]]);
	assert.equal(json.katyRules.rules[1].section, "Pushes");
	assert.equal(json.katyRules.rules[1].guard, true, "push only on the pilot's word is a safety guard");
	assert.equal(json.katyRules.rules[2].guard, false);
	assert.deepEqual(json.katyRules.conflicts, []);
});

test("onboard with the pilot's .nosedive/local/KATY.md only: pilotRules raw, its rules tagged pilot", async () => {
	const dir = hero({ pilot: PILOT_KATY });
	const json = await onboard(dir);
	assert.equal(json.taught, null);
	assert.equal(json.pilotRules, PILOT_KATY);
	assert.deepEqual(json.katyRules.files, { hero: null, pilot: join(dir, ".nosedive", "local", "KATY.md") });
	assert.deepEqual(json.katyRules.rules.map((rule: any) => rule.source), ["pilot", "pilot", "pilot"]);
	assert.equal(json.katyRules.rules[2].text, "Times in my timezone, America/Toronto.");
	assert.deepEqual(json.katyRules.conflicts, []);
});

test("onboard with both: the hero's rules first, then the pilot's; the pilot's wins a preference, never a hero guard", async () => {
	const json = await onboard(hero({ hero: HERO_KATY, pilot: PILOT_KATY }));
	assert.equal(json.taught, HERO_KATY);
	assert.equal(json.pilotRules, PILOT_KATY);
	assert.deepEqual(json.katyRules.rules.map((rule: any) => rule.source), ["hero", "hero", "hero", "pilot", "pilot", "pilot"]);
	const [pushes, replies] = json.katyRules.conflicts;
	assert.equal(json.katyRules.conflicts.length, 2);
	assert.equal(pushes.topic, "pushes");
	assert.equal(pushes.wins, "hero", "a pilot rule never loosens a hero safety guard");
	assert.match(pushes.why, /safety guard/);
	assert.equal(replies.topic, "replies");
	assert.equal(replies.wins, "pilot", "the pilot's own preference wins");
	assert.match(replies.pilot, /three lines/);
	const byText = (text: RegExp) => json.katyRules.rules.find((rule: any) => text.test(rule.text));
	assert.equal(byText(/without asking/).overriddenBy, "hero");
	assert.equal(byText(/lead with the result/).overriddenBy, "pilot");
	assert.equal(byText(/push only on/).overriddenBy, undefined);
});

test("rules: list items keep what is nested under them, paragraphs stand alone, topics from a bold or short plain lead", () => {
	const rules = parseRules("---\nkind: x\n---\n# T\n\n- one\n  more of one\n\n  still one\n- **Two**: two\n\nA paragraph\nover two lines.\n\nmerges: squash only\n", "hero");
	assert.deepEqual(rules.map((rule) => rule.text), ["one\n  more of one\n\n  still one", "**Two**: two", "A paragraph\nover two lines.", "merges: squash only"]);
	assert.deepEqual(rules.map((rule) => rule.topic), [null, "two", null, "merges"]);
	assert.equal(topicOf("this lead is far too long to be a topic at all: no"), null);
	assert.deepEqual(foldRules(null, null), { files: { hero: null, pilot: null }, rules: [], conflicts: [] });
});

test("the playbook says to read both KATY.md files on onboard and after a compaction, and work by the folded set", () => {
	assert.match(PLAYBOOK, /`taught` is the hero root's KATY\.md/);
	assert.match(PLAYBOOK, /`pilotRules` is the pilot's `\.nosedive\/local\/KATY\.md`/);
	assert.match(PLAYBOOK, /On onboard, and again after a compaction, read the hero's KATY\.md, then the pilot's, and work by\s+`katyRules`/);
	assert.match(PLAYBOOK, /never loosen a hero rule's safety guard/);
	assert.match(PLAYBOOK, /`katyRules\.conflicts`/);
});

test("the playbook settles a hero rule from the pilot's own: commit to the root KATY.md, or write .nosedive/local/KATY.md", () => {
	assert.match(PLAYBOOK, /settle whose rule it is/);
	assert.match(PLAYBOOK, /"my own"/);
	assert.match(PLAYBOOK, /\*\*hero rule\*\* goes in the hero root's KATY\.md: propose the wording and commit it once they agree/);
	assert.match(PLAYBOOK, /\*\*personal rule\*\* goes in the pilot's `\.nosedive\/local\/KATY\.md`: write it there directly, no commit/);
});
