import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeHero, runImpl, tempDir } from "../lib/katy/test-hero.ts";
import { katyHandle } from "../lib/katy/work-branch.ts";
import { ia5380b7273cef9414790e5775746c6b0 as set } from "./ia5380b7273cef9414790e5775746c6b0.ts";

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

test("work-branch <feat> --repo <repo> --branch <branch>", async () => {
	const dir = hero();
	const r = await runImpl(set, dir, { feat: FEAT, repo: "subject", branch: "nosedive/katy/effort/trading" }, shell);
	assert.deepEqual([r.json.ok, r.json.branch, r.json.source, r.json.written], [true, "nosedive/katy/effort/trading", "feat", true]);
	assert.match(feat(dir), /work-branch: nosedive\/katy\/effort\/trading/);
	const bad = await runImpl(set, dir, { feat: FEAT, repo: "subject", branch: "no good" }, shell);
	assert.deepEqual([bad.failed, bad.json.code], [true, "invalid"]);
});
