import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { katyHandle } from "../lib/katy/work-branch.ts";
import { i6dec0f4dd527af3fc58f704b033e64f4 as land } from "./i6dec0f4dd527af3fc58f704b033e64f4.ts";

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

test("work-branch <feat> --repo <repo> --land <dir>", async () => {
	const dir = hero("  branch-templates:\n    - name: bugfix\n      form: bugfix/{issue}-{slug}\n      when: a defect\n");
	const root = tempDir("katy-land-");
	const remote = join(root, "remote.git");
	spawnSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
	const dive = join(root, "dive");
	spawnSync("git", ["clone", "-q", remote, dive]);
	const g = (...args: string[]) => spawnSync("git", ["-C", dive, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" });
	g("commit", "-q", "--allow-empty", "-m", "init");
	g("push", "-q", "origin", "HEAD:main");
	g("commit", "-q", "--allow-empty", "-m", "fix: the crash");
	const r = await runImpl(land, dir, { feat: FEAT, repo: "subject", land: dive }, shell);
	assert.equal(r.json.ok, true, JSON.stringify(r.json));
	assert.deepEqual([r.json.branch, r.json.landed.created], ["bugfix/123456-fix-issue-123456", true]);
	assert.equal(spawnSync("git", ["--git-dir", remote, "log", "-1", "--format=%s", "bugfix/123456-fix-issue-123456"], { encoding: "utf8" }).stdout.trim(), "fix: the crash");
	// Several templates and none chosen: refused, nothing pushed.
	const two = hero("  branch-templates:\n    - name: a\n      form: a/{slug}\n      when: x\n    - name: b\n      form: b/{slug}\n      when: y\n");
	const refused = await runImpl(land, two, { feat: FEAT, repo: "subject", land: dive }, shell);
	assert.deepEqual([refused.failed, refused.json.code], [true, "choose-template"]);
});
