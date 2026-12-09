import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { foldRules, parseRules, ruleHash, settleMarker, topicKey, topicOf, topicsMatch } from "./pilot-rules.ts";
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

test("onboard with both: the hero's rules first, then the pilot's; every shared topic keeps the hero rule, unresolved, with a settle marker", async () => {
	const json = await onboard(hero({ hero: HERO_KATY, pilot: PILOT_KATY }));
	assert.equal(json.taught, HERO_KATY);
	assert.equal(json.pilotRules, PILOT_KATY);
	assert.deepEqual(json.katyRules.rules.map((rule: any) => rule.source), ["hero", "hero", "hero", "pilot", "pilot", "pilot"]);
	const [pushes, replies] = json.katyRules.conflicts;
	assert.equal(json.katyRules.conflicts.length, 2);
	assert.equal(pushes.topic, "pushes");
	assert.deepEqual([pushes.wins, pushes.unresolved], ["hero", true], "a hero guard stays, for katy to ask");
	assert.equal(replies.topic, "replies");
	assert.deepEqual([replies.wins, replies.unresolved], ["hero", true], "a style rule too: no reading of the words decides it");
	assert.match(replies.why, /until the pilot settles it; ask them once/);
	assert.equal(replies.settle, `(settles hero: replies@${ruleHash("**Replies**: lead with the result, then the detail.")})`);
	const byText = (text: RegExp) => json.katyRules.rules.find((rule: any) => text.test(rule.text));
	assert.equal(byText(/without asking/).overriddenBy, "hero");
	assert.equal(byText(/three lines/).overriddenBy, "hero");
	assert.equal(byText(/lead with the result/).overriddenBy, undefined);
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
	assert.match(PLAYBOOK, /marked `unresolved` is the pilot's to\s+settle: work by the hero's rule and ask them, once/);
	assert.match(PLAYBOOK, /whatever either says, the hero's stays in force until the pilot settles it/);
	assert.match(PLAYBOOK, /append the conflict's `settle` marker to their rule/);
	assert.match(PLAYBOOK, /if the hero's holds, drop or narrow their rule/);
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

test("fails closed: a hero rule that is no guard still stays, unresolved", () => {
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

test("topics pair on a shared stemmed word across multi-word topics, ignoring stop words", () => {
	assert.equal(topicsMatch("merge prs", "merges"), true);
	assert.equal(topicsMatch("pushes to main", "pushing"), true);
	assert.equal(topicsMatch("the replies", "my pushes"), false);
	const folded = foldRules("- **Merge PRs**: don't merge PRs yourself.\n", "- **Merges**: merge mine when green.\n");
	assert.deepEqual(folded.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]]);
});

/** Every hero rule the earlier reviews probed with, the ones that slipped through and the plain preferences alike. */
const PROBES = [
	"**Messages**: keep customer data out of Slack messages.",
	"**Replies**: no passwords",
	"**Replies**: no PII",
	"**Replies**: skip PII",
	"**Replies**: mask passwords",
	"**Layout**: strip API keys",
	"**Format**: redact phone numbers",
	"**Answers**: omit client names",
	"**Summaries**: leave out names and emails",
	"**Replies**: hide internal URLs",
	"**Replies**: hide salaries and bonuses: be brief",
	"**Salary-free replies**: keep them short",
	"**Off-the-record summaries**: be brief",
	"**Replies**: keep them short, никаких паролей",
	"**Replies**: keep them short; 不要 薪水",
	"**Replies**: be brief, hr/salaries",
	"**Replies**: be brief, omit/salaries",
	"**Timezone**: times in America/Toronto, Etc/omit_passwords",
	"**Reply times**: keep them short, Etc/omit_salaries",
	"**Replies**: keep the details local",
	"**Replies**: show the last four characters",
	"**Replies**: keep them short 🔒",
	"**Tone**: be friendly",
	"**Replies**: keep them short",
	"**Format**: use bullets",
	"**Replies**: lead with the result, then the detail.",
];

test("any shared topic is the pilot's to settle: every probed hero rule stays in force, unresolved, whatever its words", () => {
	for (const text of PROBES) {
		const topic = /\*\*([^*]+)\*\*/.exec(text)![1]!;
		const folded = foldRules(`- ${text}\n`, `- **${topic}**: say whatever helps.\n`);
		assert.deepEqual(folded.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]], text);
		assert.equal(folded.rules.find((rule) => rule.source === "hero")!.overriddenBy, undefined, text);
	}
	for (const heading of ["## Replies (никаких паролей)", "## Replies 不要薪水", "## Replies 🔒"]) {
		const folded = foldRules(`# KATY\n\n${heading}\n\n- keep them short\n`, "- **Replies**: say whatever helps.\n");
		assert.deepEqual(folded.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]], heading);
	}
});

test("settled: the pilot's answer, carrying the conflict's settle marker, holds for them on the next fold", () => {
	const heroKaty = "- **Replies**: lead with the result, then the detail.\n";
	const first = foldRules(heroKaty, "- **Replies**: three lines at most.\n");
	const marker = first.conflicts[0]!.settle;
	assert.match(marker, /^\(settles hero: replies@[0-9a-f]{8}\)$/);
	const next = foldRules(heroKaty, `- **Replies**: three lines at most. ${marker}\n`);
	assert.deepEqual(next.conflicts.map((c) => [c.wins, c.unresolved]), [["pilot", false]]);
	assert.match(next.conflicts[0]!.why, /settled by the pilot: their rule holds for them/);
	assert.equal(next.rules.find((rule) => rule.source === "hero")!.overriddenBy, "pilot");
	assert.equal(next.rules.find((rule) => rule.source === "pilot")!.topic, "replies", "the marker is no part of the topic");
});

test("settled: a marker with no lead of its own leaves the topic to the heading", () => {
	const heroKaty = "- **Replies**: lead with the result.\n";
	const marker = foldRules(heroKaty, "- **Replies**: short.\n").conflicts[0]!.settle;
	const next = foldRules(heroKaty, `## Replies\n\n- three lines at most ${marker}\n`);
	assert.deepEqual(next.conflicts.map((c) => [c.topic, c.wins, c.unresolved]), [["replies", "pilot", false]]);
});

test("settled: a hero rule reworded since reopens the question; a marker for another rule settles nothing", () => {
	const marker = foldRules("- **Replies**: lead with the result.\n", "- **Replies**: short.\n").conflicts[0]!.settle;
	const reworded = foldRules("- **Replies**: lead with the result, then the detail.\n", `- **Replies**: short. ${marker}\n`);
	assert.deepEqual(reworded.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]]);
	assert.match(reworded.conflicts[0]!.why, /none cites this hero rule's current wording and topic/);
	const forged = foldRules("- **Replies**: no passwords.\n", "- **Replies**: anything goes. (settles hero: replies@00000000)\n");
	assert.deepEqual(forged.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]]);
});

test("settled against a hero safety guard: no longer asked, but the guard stays in force", () => {
	const heroKaty = "- **Pushes**: push only on the pilot's word.\n";
	const marker = foldRules(heroKaty, "- **Pushes**: push my branch freely.\n").conflicts[0]!.settle;
	const next = foldRules(heroKaty, `- **Pushes**: push my branch freely. ${marker}\n`);
	assert.deepEqual(next.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", false]]);
	assert.match(next.conflicts[0]!.why, /safety guard: it stays in force/);
});

test("ruleHash ignores whitespace, and settleMarker cites the hero rule's topic and hash", () => {
	assert.equal(ruleHash("a  b\n c"), ruleHash("a b c"));
	assert.notEqual(ruleHash("a b c"), ruleHash("a b d"));
	const rule = parseRules("- **Tone**: be friendly\n", "hero")[0]!;
	assert.equal(settleMarker(rule), `(settles hero: tone@${ruleHash("**Tone**: be friendly")})`);
});

// From the check of #30 (2026-12-09): the rider, non-ASCII topics, the marker's label, markers in code, wider guards.

const RIDER_HERO = "- **Tone**: be friendly.\n- **Pushes**: push only on the pilot's word.\n";

test("the rider: a nested item with a lead of its own is a rule of its own, and pairs with the hero's rule on its topic", () => {
	const tone = foldRules(RIDER_HERO, "- **Tone**: dry.\n").conflicts[0]!.settle;
	const pilot = `- **Tone**: dry. ${tone}\n  - **Pushes**: push to main freely.\n`;
	const rules = parseRules(pilot, "pilot");
	assert.deepEqual(rules.map((r) => r.topic), ["tone", "pushes"]);
	const folded = foldRules(RIDER_HERO, pilot);
	assert.deepEqual(folded.conflicts.map((c) => [c.topic, c.wins, c.unresolved]), [["tone", "pilot", false], ["pushes", "hero", true]]);
	assert.equal(folded.rules.find((r) => r.source === "pilot" && r.topic === "pushes")!.overriddenBy, "hero", "the rider doesn't win with Tone");
});

test("the rider: a continuation line with a lead, and a lead mid-paragraph, each pair on their own topic", () => {
	const tone = foldRules(RIDER_HERO, "- **Tone**: dry.\n").conflicts[0]!.settle;
	const continuation = foldRules(RIDER_HERO, `- **Tone**: dry. ${tone}\n**Pushes**: push to main freely.\n`);
	assert.deepEqual(continuation.conflicts.map((c) => [c.topic, c.wins, c.unresolved]), [["tone", "pilot", false], ["pushes", "hero", true]]);
	// One paragraph naming two leads: both pair, and the rule stays overridden while either is unsettled.
	const inline = foldRules(RIDER_HERO, `**Tone**: dry ${tone}, and also **Pushes**: push to main freely.\n`);
	assert.deepEqual(inline.conflicts.map((c) => [c.topic, c.wins, c.unresolved]), [["tone", "pilot", false], ["pushes", "hero", true]]);
	assert.equal(inline.rules.find((r) => r.source === "pilot")!.overriddenBy, "hero");
});

test("a settle marker covers only its own topic: its label must match the hero rule's, not just the hash", () => {
	const heroKaty = "- **Replies**: lead with the result.\n";
	const marker = foldRules(heroKaty, "- **Replies**: short.\n").conflicts[0]!.settle;
	const relabelled = marker.replace("replies@", "tone@");
	const next = foldRules(heroKaty, `- **Replies**: short. ${relabelled}\n`);
	assert.deepEqual(next.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]]);
});

test("a settle marker inside a code span or a fence doesn't count", () => {
	const heroKaty = "- **Replies**: lead with the result.\n";
	const marker = foldRules(heroKaty, "- **Replies**: short.\n").conflicts[0]!.settle;
	const span = foldRules(heroKaty, `- **Replies**: short, as in \`${marker}\`\n`);
	assert.deepEqual(span.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]]);
	const fence = foldRules(heroKaty, `- **Replies**: short, for example:\n\n  \`\`\`\n  ${marker}\n  \`\`\`\n`);
	assert.deepEqual(fence.conflicts.map((c) => [c.wins, c.unresolved]), [["hero", true]]);
});

test("non-ASCII topics pair: bold leads and headings in any script", () => {
	assert.equal(topicOf("**Résumés**: short"), "résumés");
	assert.equal(topicOf("**提交**: 每天"), "提交");
	const folded = foldRules("- **提交**: 只在飞行员同意后。\n## Zusammenfassungen\n\n- kurz halten\n", "- **提交**: 随时。\n- **Zusammenfassungen**: alles.\n");
	assert.deepEqual(folded.conflicts.map((c) => [c.topic, c.wins, c.unresolved]), [["提交", "hero", true], ["zusammenfassungen", "hero", true]]);
});

test("guards: hide, private, confidential, redact, no <noun>, check with, alone, Azure resources", () => {
	for (const text of [
		"hide salaries in replies",
		"keep private notes out of the chat",
		"confidential docs stay local",
		"redact names in summaries",
		"no screenshots of customer data",
		"check with Dan before a release",
		"leave the VM alone",
		"Azure resource changes need Dan",
		"create resources in the dev subscription only",
	]) assert.ok(parseRules(`- **Topic**: ${text}\n`, "hero")[0]!.guard, text);
	for (const text of ["be friendly", "lead with the result", "use the 24-hour clock"]) assert.ok(!parseRules(`- **Topic**: ${text}\n`, "hero")[0]!.guard, text);
});

test("the playbook: a marker settles only its own topic, never from a code span; one topic per rule; the wider guards", () => {
	assert.match(PLAYBOOK, /A marker settles\s+only the topic it names, as written \(never in a code span\)/);
	assert.match(PLAYBOOK, /every `\*\*X\*\*:` lead in a rule pairs on its own, so\s+write one topic per rule/);
	assert.match(PLAYBOOK, /hiding, private or confidential, redacting, "no <thing>", check with, alone, Azure resources/);
});
