import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Effort, findWorkFor, findWorkIn, modeOf, parseEffort, STAGES, type Stage } from "./find-work.ts";
import { makeHero } from "./test-hero.ts";

// Ported from an earlier bridge cape (findWorkFor), plus katy's own effort reading.

test("findWorkFor: an effort's own list, its stage's defaults without one, tidy only in main mode, the default six with no effort", () => {
	const e = (findWork: Effort["findWork"], stage: Stage = "design"): Effort => ({ name: "x", lead: "p", branch: "b", heroPr: 5, heroPrUrl: null, stage, findWork });
	const own = [{ key: "a", label: "A", hint: "h" }];
	assert.deepEqual(findWorkFor({ mode: "effort", effort: e(own, "verify"), branch: "b" }), { effort: "x", heroPr: 5, heroPrUrl: null, stage: "verify", mode: "effort", categories: own }, "an own list wins over the stage's");
	const keys = (stage: Stage) => findWorkFor({ mode: "effort", effort: e([], stage), branch: "b" }).categories.map((c) => c.key);
	assert.deepEqual(keys("design"), ["shape", "tidy", "pick"]);
	assert.deepEqual(keys("implement"), ["finish", "bugs", "tests", "tidy", "pick"]);
	assert.deepEqual(keys("verify"), ["live-checks", "review", "gates", "pick"]);
	assert.deepEqual(keys("evaluate"), ["friction", "defects", "tidy", "pick"]);
	for (const s of STAGES) for (const c of findWorkFor({ mode: "effort", effort: e([], s), branch: "b" }).categories) assert.ok(/^[a-z][a-z0-9-]*$/.test(c.key) && c.label && c.hint, `${s}: ${c.key} has a key, label and hint`);
	assert.deepEqual(findWorkFor({ mode: "hero", branch: "main" }), { effort: null, heroPr: null, stage: null, mode: "hero", categories: [{ key: "tidy", label: "Tidy the kb", hint: "Stale docs, Drop-when met, overdue todos, old worktrees" }] });
	assert.deepEqual(findWorkFor({ mode: "none", branch: "x" }).categories.map((c) => c.key), ["finish", "bugs", "shape", "tidy", "tests", "pick"]);
});

const EFFORT = (name: string, stage: string | null, own = "") => `---\nkind: bridge:effort\nid: 01a25720-0000-7000-8000-0000000000ef\nname: ${name}\ngist: "a"\nmeta:\n  pilot: test-pilot\n  branch: nosedive/effort/${name}\n  current-iteration: 1\n  iterations:\n    - n: 1\n      hero-pr: https://github.com/example-owner/example-hero/pull/12\n${stage ? `  stage: ${stage}\n` : ""}${own}---\n\n# ${name}\n`;

test("parseEffort reads an effort root's name, id, branch, stage (design by default) and own find-work list", () => {
	assert.deepEqual(parseEffort(EFFORT("alpha", null)), { name: "alpha", id: "01a25720-0000-7000-8000-0000000000ef", lead: "test-pilot", branch: "nosedive/effort/alpha", heroPr: 12, heroPrUrl: "https://github.com/example-owner/example-hero/pull/12", stage: "design", findWork: [] });
	assert.equal(parseEffort(EFFORT("alpha", "verify"))!.stage, "verify");
	assert.equal(parseEffort(EFFORT("alpha", "nonsense"))!.stage, "design");
	const own = "  find-work:\n    - key: docs\n      label: Docs\n      hint: \"Write the docs\"\n";
	assert.deepEqual(parseEffort(EFFORT("alpha", "implement", own))!.findWork, [{ key: "docs", label: "Docs", hint: "Write the docs" }]);
	assert.equal(parseEffort("---\nkind: goal\nname: x\n---\n"), null);
});

test("the checkout's mode: an effort on its branch (its stage's categories), main mode on the trunk (tidy), none elsewhere (six)", () => {
	const hero = makeHero();
	const git = (...args: string[]) => spawnSync("git", ["-C", hero, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	assert.equal(modeOf({ dir: hero }).mode, "hero");
	assert.deepEqual(findWorkIn({ dir: hero })!.categories.map((c) => c.key), ["tidy"]);
	git("switch", "-q", "-c", "nosedive/effort/alpha");
	mkdirSync(join(hero, "efforts", "alpha"), { recursive: true });
	writeFileSync(join(hero, "efforts", "alpha", "01a25720-0000-7000-8000-0000000000ef.md"), EFFORT("alpha", "implement"));
	appendFileSync(join(hero, ".nosedive", "config.yaml"), "  - efforts/alpha/01a25720-0000-7000-8000-0000000000ef.md\n");
	git("add", "-A");
	git("commit", "-qm", "effort");
	const work = findWorkIn({ dir: hero })!;
	assert.deepEqual([work.mode, work.effort, work.stage, work.heroPr], ["effort", "alpha", "implement", 12]);
	assert.deepEqual(work.categories.map((c) => c.key), ["finish", "bugs", "tests", "tidy", "pick"]);
	// A local branch named otherwise that pushes to the effort's branch is the effort too.
	git("switch", "-q", "-c", "alpha-local");
	git("config", "branch.alpha-local.pushRemote", ".");
	git("config", "push.default", "upstream");
	git("branch", "-q", "--set-upstream-to", "nosedive/effort/alpha");
	assert.equal(modeOf({ dir: hero }).mode, "effort");
	git("switch", "-q", "-c", "elsewhere", "main");
	assert.deepEqual(findWorkIn({ dir: hero })!.categories.length, 6);
	assert.equal(findWorkIn({ dir: hero }, "alpha"), null, "an effort elsewhere's branch is unknown here");
	git("switch", "-q", "nosedive/effort/alpha");
	assert.equal(findWorkIn({ dir: hero }, "main")!.mode, "hero");
	assert.equal(findWorkIn({ dir: hero }, "alpha")!.stage, "implement");
});

test("find work's parseEffort reads hero-branch and the current iteration's PR, and the deprecated branch; never the old hero-pr; lead, else the deprecated pilot", () => {
	const url = "https://github.com/example-owner/example-hero/pull/12";
	const now = parseEffort(EFFORT("alpha", null).replace("  branch:", "  hero-branch:"))!;
	assert.deepEqual([now.branch, now.heroPr, now.heroPrUrl], ["nosedive/effort/alpha", 12, url]);
	const old = parseEffort(EFFORT("alpha", null).replace(/  current-iteration:[\s\S]*?pull\/12\n/, "  hero-pr: 12\n"))!;
	assert.deepEqual([old.branch, old.heroPr, old.heroPrUrl], ["nosedive/effort/alpha", null, null], "the old hero-pr is no longer read");
	assert.equal(findWorkFor({ mode: "effort", effort: now, branch: "b" }).heroPrUrl, url);
	assert.equal(old.lead, "test-pilot", "the deprecated meta.pilot still names the lead");
	assert.equal(parseEffort(EFFORT("alpha", null).replace("  pilot: test-pilot\n", "  lead: sam\n"))!.lead, "sam");
	assert.equal(parseEffort(EFFORT("alpha", null).replace("  pilot: test-pilot\n", "  pilot: test-pilot\n  lead: sam\n"))!.lead, "sam", "lead wins over pilot");
});
