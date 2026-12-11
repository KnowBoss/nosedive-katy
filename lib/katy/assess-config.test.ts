import assert from "node:assert/strict";
import { test } from "node:test";
import { addReport, branchName, configText, findSection, parseBudget, parseCadence, parseConfig, parseReports, TEMPLATE } from "./assess-config.ts";
import { parseRules } from "./pilot-rules.ts";

const cfg = (text: string) => parseConfig(findSection(text)!);

test("no section, no opt-in: a heading by another name, or one inside a code fence, isn't it", () => {
	assert.equal(findSection(null), null);
	assert.equal(findSection("# KATY\n\n## Pushes\n\n- never force\n"), null);
	assert.equal(findSection("# KATY\n\n```\n## Quality assessment\n```\n"), null);
	assert.ok(findSection("# KATY\n\n## quality ASSESSMENT ##\n"), "any case");
	assert.equal(findSection("# KATY\n\n### Quality assessment\n"), null, "level 2 only");
});

test("the template parses with every parameter and no warning", () => {
	const c = cfg(TEMPLATE);
	assert.deepEqual(c, { repos: ["app", "api"], adopted: "2026-11-01", cadenceDays: 14, reportsTo: "quality", budgetMs: 8 * 60_000, warnings: [] });
});

test("parameters are read robustly: bold or not, any case, aliases, backticks, and defaults when left out", () => {
	const c = cfg([
		"# KATY", "", "## Quality assessment", "",
		"Katy assesses our product repos.", "",
		"- repos: `example-clients`,  example-services;0193-id",
		"- **Adoption date:** 2026-10-15 (the day we started)",
		"* Every = 2w",
		"- __Reports to__: `nosedive/effort/quality`",
		"- Time budget: 20 minutes",
		"", "## Pushes", "", "- **Repos**: not this section's",
	].join("\n"));
	assert.deepEqual(c, { repos: ["example-clients", "example-services", "0193-id"], adopted: "2026-10-15", cadenceDays: 14, reportsTo: "nosedive/effort/quality", budgetMs: 20 * 60_000, warnings: [] });
	assert.deepEqual(cfg("## Quality assessment\n"), { repos: null, adopted: null, cadenceDays: 14, reportsTo: null, budgetMs: 8 * 60_000, warnings: [] });
	assert.equal(cfg("## Quality assessment\n\n- Repos: all\n- Reports to: trunk\n").repos, null);
	assert.equal(cfg("## Quality assessment\n\n- Reports to: the trunk\n").reportsTo, null);
});

test("a bad value is a warning and its default stands; an unknown key is named", () => {
	const c = cfg("## Quality assessment\n\n- Adopted: last spring\n- Cadence: fortnightly\n- Budget: 3h59m\n- Reports to: ../../etc\n- Colour: blue\n- Repos:\n");
	assert.equal(c.adopted, null);
	assert.equal(c.cadenceDays, 14);
	assert.equal(c.budgetMs, 8 * 60_000);
	assert.equal(c.reportsTo, null);
	assert.equal(c.warnings.length, 6);
	assert.match(c.warnings.join("\n"), /Colour: blue: katy reads no parameter "colour"/);
});

test("cadence, budget and branch values", () => {
	assert.deepEqual(["14d", "2w", "7 days", "30", "1 week", "0", "400d", "1.5d"].map(parseCadence), [14, 14, 7, 30, 7, null, null, null]);
	assert.deepEqual(["8m", "90s", "1h", "20 minutes", "8", "5s", "5h"].map(parseBudget), [480_000, 90_000, 3_600_000, 1_200_000, 480_000, null, null]);
	assert.deepEqual(["quality", "refs/heads/reports/q", "a..b", "x.lock", "-x", "a b", "a/"].map(branchName), ["quality", "reports/q", null, null, null, null, null]);
});

test("past reports: the Reports subheading's items with a day and a .md link, newest first as listed; nothing outside the hero", () => {
	const text = [
		"## Quality assessment", "", "- Repos: app", "",
		"### Reports", "",
		"- 2026-12-10: [quality-2026-12-10](kb/01a2.md), 3 merged PRs",
		"- 2026-11-26: [quality-2026-11-26](./kb/01a1.md)",
		"- no day here [x](kb/x.md)",
		"- 2026-11-12: [up](../other/kb/x.md)",
		"- 2026-11-01: [web](https://example.com/x.md)",
		"", "## Next", "- 2026-10-01: [not ours](kb/y.md)",
	].join("\n");
	const reports = parseReports(findSection(text));
	assert.deepEqual(reports.map((r) => [r.assessed, r.path]), [["2026-12-10", "kb/01a2.md"], ["2026-11-26", "kb/01a1.md"]]);
	assert.deepEqual(cfg(text).warnings, [], "the Reports list holds no parameter");
	// A `- **Reports**:` item with the list nested under it reads the same.
	const nested = parseReports(findSection("## Quality assessment\n\n- Repos: app\n- **Reports**:\n  - 2026-12-10: [q](kb/a.md)\n  - 2026-11-26: [q](kb/b.md)\n"));
	assert.deepEqual(nested.map((r) => r.path), ["kb/a.md", "kb/b.md"]);
});

test("adding a report: first in Reports, a new Reports subheading when there is none, the trunk's section copied when the branch has none", () => {
	const withList = "# KATY\n\n## Quality assessment\n\n- Repos: app\n\n### Reports\n\n- 2026-11-26: [old](kb/old.md)\n\n## Pushes\n\n- never force\n";
	const a = addReport(withList, "2026-12-10: [new](kb/new.md)", null)!;
	assert.match(a, /### Reports\n\n- 2026-12-10: \[new\]\(kb\/new\.md\)\n- 2026-11-26: \[old\]\(kb\/old\.md\)\n\n## Pushes\n/);
	const noList = "# KATY\n\n## Quality assessment\n\n- Repos: app\n\n## Pushes\n\n- never force\n";
	const b = addReport(noList, "2026-12-10: [new](kb/new.md)", null)!;
	assert.match(b, /- Repos: app\n\n### Reports\n\n- 2026-12-10: \[new\]\(kb\/new\.md\)\n\n## Pushes\n\n- never force\n$/);
	const emptyList = "## Quality assessment\n\n- Repos: app\n\n### Reports\n";
	assert.equal(addReport(emptyList, "2026-12-10: [n](kb/n.md)", null), "## Quality assessment\n\n- Repos: app\n\n### Reports\n\n- 2026-12-10: [n](kb/n.md)\n");
	const nested = "## Quality assessment\n\n- **Reports**:\n  - 2026-11-26: [o](kb/o.md)\n";
	assert.match(addReport(nested, "2026-12-10: [n](kb/n.md)", null)!, /- \*\*Reports\*\*:\n {2}- 2026-12-10: \[n\]\(kb\/n\.md\)\n {2}- 2026-11-26/);
	// The target branch's KATY.md lacks the section (or KATY.md): the trunk's config is copied there, then linked.
	const trunkSection = configText(findSection(withList)!);
	assert.doesNotMatch(trunkSection, /old\.md/, "the config, not the trunk's own report links");
	assert.equal(addReport("# KATY\n\n- a rule\n", "2026-12-10: [n](kb/n.md)", trunkSection), "# KATY\n\n- a rule\n\n## Quality assessment\n\n- Repos: app\n\n### Reports\n\n- 2026-12-10: [n](kb/n.md)\n");
	assert.equal(addReport(null, "2026-12-10: [n](kb/n.md)", trunkSection), "## Quality assessment\n\n- Repos: app\n\n### Reports\n\n- 2026-12-10: [n](kb/n.md)\n");
	assert.equal(addReport("# KATY\n", "x", null), null, "no section and no config: nothing to link from");
	assert.deepEqual(parseReports(findSection(addReport(a, "2026-12-24: [newer](kb/newer.md)", null)!)).map((r) => r.path), ["kb/newer.md", "kb/new.md", "kb/old.md"]);
});

test("the section is configuration, not rules: the rules fold leaves it out, so a report link landing re-asks nothing", () => {
	const before = "# KATY\n\n## Pushes\n\n- never force\n\n## Quality assessment\n\n- Repos: app\n\n### Reports\n\n## Merges\n\n- squash\n";
	const after = addReport(before, "2026-12-10: [n](kb/n.md)", null)!;
	const texts = (md: string) => parseRules(md, "hero").map((r) => r.text);
	assert.deepEqual(texts(before), ["never force", "squash"]);
	assert.deepEqual(texts(after), texts(before));
	assert.ok(parseRules("## Quality assessment\n\n- never push\n", "pilot").length, "a pilot's own KATY.md is read whole, as ever");
});

test("only a level-2 heading is the section, and it ends at the next level 1 or 2: an H1 can't hide the rules after it", () => {
	const md = "# Quality assessment\n\n## Pushes\n\n- Never push to main without the pilot's word.\n";
	assert.equal(findSection(md), null);
	assert.deepEqual(parseRules(md, "hero").map((r) => r.text), ["Never push to main without the pilot's word."]);
	const two = "## Quality assessment\n\n- Repos: app\n\n# Rules\n\n- never force\n";
	assert.deepEqual(parseRules(two, "hero").map((r) => r.text), ["never force"]);
	// An unclosed fence is plain text to both readers, so they agree on which headings are real.
	const unclosed = "## Pushes\n\n```\n- never force\n\n## Quality assessment\n\n- Repos: app\n";
	assert.ok(findSection(unclosed));
	assert.deepEqual(parseRules(unclosed, "hero").map((r) => r.text), ["```", "never force"]);
});

test("fenced lines inside the section are neither parameters, subheadings nor the Reports list", () => {
	const md = "## Quality assessment\n\n```sh\n# a comment\n### Reports\n- Cadence: 1d\n```\n\n- Cadence: 7d\n\n### Reports\n\n- 2026-12-10: [r](kb/r.md)\n";
	const s = findSection(md)!;
	assert.equal(parseConfig(s).cadenceDays, 7);
	assert.deepEqual(parseReports(s).map((r) => r.path), ["kb/r.md"]);
	assert.match(addReport(md, "2026-12-24: [n](kb/n.md)", null)!, /### Reports\n\n- 2026-12-24: \[n\]\(kb\/n\.md\)\n- 2026-12-10/);
});

test("HEAD, full refs and impossible days are refused; a CRLF KATY.md stays CRLF", () => {
	assert.deepEqual(["HEAD", "refs/tags/v1", "refs/heads/q"].map(branchName), [null, null, "q"]);
	const c = cfg("## Quality assessment\n\n- Adopted: 2026-02-30\n");
	assert.deepEqual([c.adopted, c.warnings.length], [null, 1]);
	const crlf = "# KATY\r\n\r\n## Quality assessment\r\n\r\n- Repos: app\r\n";
	assert.equal(addReport(crlf, "2026-12-10: [n](kb/n.md)", null), "# KATY\r\n\r\n## Quality assessment\r\n\r\n- Repos: app\r\n\r\n### Reports\r\n\r\n- 2026-12-10: [n](kb/n.md)\r\n");
});
