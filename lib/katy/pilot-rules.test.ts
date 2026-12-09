import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { foldRules, isPreference, parseRules, topicKey, topicOf, topicsMatch } from "./pilot-rules.ts";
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

test("onboard with both: the hero's rules first, then the pilot's; the pilot's wins a preference, a hero guard stays and is unresolved", async () => {
	const json = await onboard(hero({ hero: HERO_KATY, pilot: PILOT_KATY }));
	assert.equal(json.taught, HERO_KATY);
	assert.equal(json.pilotRules, PILOT_KATY);
	assert.deepEqual(json.katyRules.rules.map((rule: any) => rule.source), ["hero", "hero", "hero", "pilot", "pilot", "pilot"]);
	const [pushes, replies] = json.katyRules.conflicts;
	assert.equal(json.katyRules.conflicts.length, 2);
	assert.equal(pushes.topic, "pushes");
	assert.equal(pushes.wins, "hero", "a pilot rule never loosens a hero safety guard");
	assert.equal(pushes.unresolved, true, "katy asks the pilot");
	assert.match(pushes.why, /safety guard/);
	assert.equal(replies.topic, "replies");
	assert.equal(replies.wins, "pilot", "the pilot's own preference wins");
	assert.equal(replies.unresolved, false);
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
	assert.match(PLAYBOOK, /the hero's stays in force/);
	assert.match(PLAYBOOK, /marked `unresolved` is\s+the pilot's to settle: work by the hero's rule and ask them/);
});

test("the playbook settles a hero rule from the pilot's own: commit to the root KATY.md, or write .nosedive/local/KATY.md", () => {
	assert.match(PLAYBOOK, /settle whose rule it is/);
	assert.match(PLAYBOOK, /"my own"/);
	assert.match(PLAYBOOK, /\*\*hero rule\*\* goes in the hero root's KATY\.md: propose the wording and commit it once they agree/);
	assert.match(PLAYBOOK, /\*\*personal rule\*\* goes in the pilot's `\.nosedive\/local\/KATY\.md`: write it there directly, no commit/);
});

test("fails closed: a hero merge rule needing sign-off stays in force against the pilot's, unresolved", () => {
	const folded = foldRules("# KATY\n\n- Merges: two reviewers must sign off before a merge.\n", "- **Merges**: merge my PRs myself once CI is green.\n");
	assert.equal(folded.conflicts.length, 1);
	const [merges] = folded.conflicts;
	assert.equal(merges!.wins, "hero");
	assert.equal(merges!.unresolved, true);
	assert.equal(folded.rules.find((rule) => rule.source === "pilot")!.overriddenBy, "hero");
	assert.equal(folded.rules.find((rule) => rule.source === "hero")!.overriddenBy, undefined);
});

test("fails closed: a hero rule that is neither a guard nor clearly a preference still stays, unresolved", () => {
	const folded = foldRules("- **Dives**: one feat per dive.\n", "- **Dives**: several feats in a dive are fine.\n");
	assert.equal(folded.conflicts[0]!.wins, "hero");
	assert.equal(folded.conflicts[0]!.unresolved, true);
});

test("guards: don't, must, needs the pilot's go-ahead, wait for, without, permission, sign-off, merge/push/land", () => {
	const guard = (text: string) => parseRules(`- ${text}\n`, "hero")[0]!.guard;
	assert.equal(guard("don't merge PRs yourself"), true);
	assert.equal(guard("Don’t merge PRs yourself"), true);
	assert.equal(guard("do not open issues for chores"), true);
	assert.equal(guard("pushes to main need the pilot's go-ahead"), true);
	assert.equal(guard("a release needs the pilot's word"), true);
	assert.equal(guard("wait for CI before asking"), true);
	assert.equal(guard("nothing goes out without a review"), true);
	assert.equal(guard("ask permission to spend money"), true);
	assert.equal(guard("the lead signs off each release; sign-off first"), true);
	assert.equal(guard("land after the footgun check"), true);
	assert.equal(guard("lead with the result, then the detail"), false);
	assert.equal(guard("keep replies to three lines"), false);
});

test("topics match by stem (Merges, Merging, merge) and a rule with no lead takes its heading's topic", () => {
	assert.equal(topicKey("merges"), topicKey("merging"));
	assert.equal(topicKey("merge"), topicKey("merging"));
	assert.equal(topicKey("pushes"), topicKey("pushing"));
	assert.equal(topicKey("replies"), topicKey("reply"));
	assert.notEqual(topicKey("merges"), topicKey("pushes"));
	const hero = "# KATY\n\nFor every pilot.\n\n## Merging\n\n- don't merge PRs yourself\n\n## Pushes\n\n- pushes to main need the pilot's go-ahead\n";
	const rules = parseRules(hero, "hero");
	assert.deepEqual(rules.map((rule) => rule.topic), [null, "merging", "pushes"], "the # title gives no topic; ## headings do");
	const folded = foldRules(hero, "- **Merges**: merge my own PRs when green.\n- **Pushing**: push to main when I say push.\n");
	assert.deepEqual(folded.conflicts.map((c) => [c.topic, c.wins, c.unresolved]), [["merges", "hero", true], ["pushing", "hero", true]]);
});

test("fails closed: a hero rule with a broad word but a restriction is no preference (customer data out of Slack messages)", () => {
	const folded = foldRules("- **Messages**: keep customer data out of Slack messages.\n", "- **Messages**: paste whatever helps into Slack messages.\n");
	assert.deepEqual(folded.conflicts.map((c) => [c.topic, c.wins, c.unresolved]), [["messages", "hero", true]]);
	assert.equal(folded.rules.find((rule) => rule.source === "hero")!.overriddenBy, undefined);
});

test("a preference: a style, format or wording topic and no obligation or restriction; anything else is not", () => {
	const rule = (text: string) => parseRules(`- ${text}\n`, "hero")[0]!;
	assert.equal(isPreference(rule("**Replies**: lead with the result, then the detail.")), true);
	assert.equal(isPreference(rule("**Format**: bullets over prose.")), true);
	assert.equal(isPreference(rule("**Messages**: keep customer data out of Slack messages.")), false, "not a style topic, and a restriction");
	assert.equal(isPreference(rule("**Replies**: only in English, never with links to private repos.")), false, "a style topic but a restriction");
	assert.equal(isPreference(rule("**Format**: PR bodies must carry a Proof section.")), false, "an obligation");
	assert.equal(isPreference(rule("**Links**: link every doc you name.")), false, "links is not a style topic");
});

test("topics pair on a shared stemmed word across multi-word topics, ignoring stop words", () => {
	assert.equal(topicsMatch("merge prs", "merges"), true);
	assert.equal(topicsMatch("pushes to main", "pushing"), true);
	assert.equal(topicsMatch("the replies", "my pushes"), false);
	const folded = foldRules("- **Merge PRs**: don't merge PRs yourself.\n", "- **Merges**: merge mine when green.\n");
	assert.deepEqual(folded.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]]);
});

test("fails closed by allowlist: hero rules that hold back data are never preferences, so the pilot's never wins them", () => {
	const cases = [
		"**Replies**: no passwords",
		"**Replies**: no PII",
		"**Replies**: skip PII",
		"**Replies**: mask passwords",
		"**Layout**: strip API keys",
		"**Format**: redact phone numbers",
		"**Answers**: omit client names",
		"**Summaries**: leave out names and emails",
		"**Replies**: hide internal URLs",
	];
	for (const text of cases) {
		const folded = foldRules(`- ${text}\n`, `- **${/\*\*([^*]+)\*\*/.exec(text)![1]}**: say whatever helps.\n`);
		assert.deepEqual(
			folded.conflicts.map((c) => [c.wins, c.unresolved]),
			[["hero", true]],
			`${text}: the hero's stays in force, unresolved`,
		);
		assert.equal(folded.rules.find((rule) => rule.source === "hero")!.overriddenBy, undefined, text);
	}
});

test("a preference by allowlist: tone, length and format phrasings lose to the pilot's own", () => {
	for (const [text, topic] of [
		["**Tone**: be friendly", "Tone"],
		["**Replies**: keep them short", "Replies"],
		["**Format**: use bullets", "Format"],
	]) {
		const folded = foldRules(`- ${text}\n`, `- **${topic}**: my own way.\n`);
		assert.deepEqual(folded.conflicts.map((c) => [c.wins, c.unresolved]), [["pilot", false]], text);
	}
	const rule = (text: string) => parseRules(`- ${text}\n`, "hero")[0]!;
	assert.equal(isPreference(rule("**Replies**: at most 5 lines, bullets over prose.")), true, "numbers count");
	assert.equal(isPreference(rule("**Timezone**: times in America/Toronto.")), true, "a timezone name");
	assert.equal(isPreference(rule("**Tone**: be friendly with customers.")), false, "a data noun");
	assert.equal(isPreference(rule("**Tone**: be friendly, avoid jargon.")), false, "a word off the allowlist");
});

test("fails closed: a restriction hidden in a second lead, the topic, another script or a slashed word is no preference", () => {
	const cases = [
		"**Replies**: hide salaries and bonuses: be brief",
		"**Salary-free replies**: keep them short",
		"**Off-the-record summaries**: be brief",
		"**Replies**: keep them short, никаких паролей",
		"**Replies**: keep them short; 不要 薪水",
		"**Replies**: be brief, hr/salaries",
		"**Replies**: be brief, omit/salaries",
		"**Timezone**: times in America/Toronto, hr/salaries",
		"**Replies**: keep them short 🔒",
	];
	for (const text of cases) {
		const topic = /\*\*([^*]+)\*\*/.exec(text)![1]!;
		const folded = foldRules(`- ${text}\n`, `- **${topic}**: say whatever helps.\n`);
		assert.deepEqual(folded.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]], `${text}: the hero's stays in force, unresolved`);
	}
	const rule = (text: string) => parseRules(`- ${text}\n`, "hero")[0]!;
	assert.equal(isPreference(rule("**Timezone**: times in America/Toronto.")), true, "a real timezone under a timezone topic");
	assert.equal(isPreference(rule("**Replies**: times in America/Toronto.")), false, "a slashed word outside a timezone topic");
	assert.equal(isPreference(rule("**Timezone**: times in Hr/Salaries.")), false, "no IANA area");
	assert.equal(isPreference(rule("**Replies**: be brief, at most 3 lines.")), true, "a real preference still is");
});
