import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { katyHandle } from "../lib/katy/work-branch.ts";
import { i9a4fdb3c2650604b04fe5f81ea056208 as resolve } from "./i9a4fdb3c2650604b04fe5f81ea056208.ts";

const REPO = "01a25000-0000-7000-8000-0000000000a1";
const FEAT = "01a25000-0000-7000-8000-0000000000f1";
const PILOT = "01a25000-0000-7000-8000-0000000000aa";
const shell = { KATY_SESSION: undefined, KATY_TOKEN: undefined, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "test-pilot" };
const hero = (templates = "") => {
	const dir = makeHero();
	mkdirSync(join(dir, ".nosedive", "repos"), { recursive: true });
	writeFileSync(join(dir, ".nosedive", "repos", `${REPO}.md`), `---\nkind: repo\nid: ${REPO}\nname: subject\nmeta:\n  trunk: main\n${templates}---\n`);
	writeFileSync(join(dir, "kb", "pilot.md"), `---\nkind: katy:pilot\nid: ${PILOT}\nname: test-pilot\nmeta:\n  git-name: T\n  git-email: t@example.com\n---\n`);
	writeFileSync(join(dir, "kb", `${FEAT}.md`), `---\nkind: goal\nid: ${FEAT}\nname: fix-issue-123456\ngist: "Fix the crash"\n---\n`);
	return dir;
};
const feat = (dir: string) => readFileSync(join(dir, "kb", `${FEAT}.md`), "utf8");

test("work-branch <feat> --repo <repo> [--template <template>] [--reason <reason>] [--issue <issue>] [--workitem <workitem>] [--dry-run]", async () => {
	// A repo with one template: bugfix/<issue>-<slug>, written to the feat.
	const one = hero("  branch-templates:\n    - name: bugfix\n      form: bugfix/{issue}-{slug}\n      when: fixing a defect\n");
	const r = await runImpl(resolve, one, { feat: FEAT, repo: "subject" }, shell);
	assert.equal(r.json.ok, true, JSON.stringify(r.json));
	assert.deepEqual([r.json.branch, r.json.source, r.json.template, r.json.written], ["bugfix/123456-fix-issue-123456", "template", "bugfix", true]);
	assert.match(feat(one), /work-branch: bugfix\/123456-fix-issue-123456/);
	// No template: katy's fallback, the handle frozen in the pilot doc.
	const none = hero();
	const dry = await runImpl(resolve, none, { feat: FEAT, repo: REPO, dryRun: true }, shell);
	assert.equal(dry.json.written, false);
	assert.doesNotMatch(feat(none), /work-branch/, "--dry-run writes nothing");
	const f = await runImpl(resolve, none, { feat: FEAT, repo: REPO }, shell);
	const h = katyHandle("01a25325-0000-7000-8000-000000000001", PILOT);
	assert.deepEqual([f.json.branch, f.json.source, f.json.handle], [`nosedive/katy.${h}/fix-issue-123456`, "fallback", h]);
	assert.match(readFileSync(join(none, "kb", "pilot.md"), "utf8"), new RegExp(`handle: "?${h}"?`));
	// Several templates: listed, then the pick and reason.
	const two = hero("  branch-templates:\n    - name: bugfix\n      form: bugfix/{issue}-{slug}\n      when: a defect\n    - name: feature\n      form: feature/{slug}\n      when: new behaviour\n");
	const listed = await runImpl(resolve, two, { feat: FEAT, repo: "subject" }, shell);
	assert.deepEqual(listed.json.choose.map((t: { name: string }) => t.name), ["bugfix", "feature"]);
	const picked = await runImpl(resolve, two, { feat: FEAT, repo: "subject", template: "feature", reason: "it adds an export", issue: "9" }, shell);
	assert.deepEqual([picked.json.branch, picked.json.reason], ["feature/fix-issue-123456", "it adds an export"]);
	const unknown = await runImpl(resolve, two, { feat: "01a25000-0000-7000-8000-00000000dead", repo: "subject" }, shell);
	assert.deepEqual([unknown.failed, unknown.json.code], [true, "no-feat"]);
});
