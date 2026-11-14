import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { i01a1336a958f71c7beec4db3195c7966 as launch, i01a135419cdf7f3ba72a31c4092c5bb5 as loadSourceCape, type Ctx } from "nosedive-core";
import { findReachedRepos } from "./id6650520aeb8502795ba88127efcdab1.ts";

const CAPE = resolve(import.meta.dirname, "..");
const CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";
const CORE = "01a1336b-c0b8-7cde-b7c6-285196062297";
const HERO = "01a1dbc7-f791-7fd4-8437-5a4ed896ebc3";
const SEEDED_ROOT = "01a1dbc7-f792-793b-836c-30726cb7938e";
const SEEDED_SECOND = "01a1dbc7-f793-7656-adb4-2c11b950e549";
const SEEDED_REPO = "01a1dbc7-f794-7287-974f-845cb81b85ad";
const PLAIN_REPO = "01a1dbc7-f795-753c-8cdc-39596cbe4117";
const MISSING_REPO = "01a1dbc7-f796-74b9-8941-c2b33489bb7a";

function git(args: string[], cwd: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${(result.stderr || result.stdout).trim()}`);
	return result.stdout.trim();
}

function writeTree(dir: string, files: Record<string, string>): void {
	for (const [file, text] of Object.entries(files)) {
		const path = join(dir, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	}
}

function commitAll(dir: string, files: Record<string, string>, message = "fixture"): string {
	writeTree(dir, files);
	git(["add", "-A"], dir);
	git(["-c", "user.name=Katy Test", "-c", "user.email=katy@example.test", "commit", "-q", "-m", message], dir);
	return git(["rev-parse", "HEAD"], dir);
}

function gitRepo(dir: string, files: Record<string, string>): string {
	mkdirSync(dir, { recursive: true });
	git(["init", "-q", "-b", "main"], dir);
	commitAll(dir, files);
	return dir;
}

function bareOrigin(root: string, name: string, files: Record<string, string>): { work: string; origin: string } {
	const work = gitRepo(join(root, `${name}-work`), files);
	const origin = join(root, `${name}.git`);
	git(["clone", "-q", "--bare", work, origin], root);
	git(["remote", "add", "origin", origin], work);
	return { work, origin };
}

function rootDoc(id: string, kind: string, name: string): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# ${name}\n`;
}

function repoDoc(id: string, name: string, origin: string): string {
	return `---\nkind: repo\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} test repo`)}\nmeta:\n  trunk: main\n  remotes:\n    origin: ${JSON.stringify(origin)}\n---\n\n# ${name}\n`;
}

test("katy repos docks and lists every reached seeded repo", async (t) => {
	const temp = mkdtempSync(join(tmpdir(), "katy-repos-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const user = join(temp, "user");
	const previousUser = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = user;
	t.after(() => {
		if (previousUser === undefined) delete process.env.NOSEDIVE_USER_DIR;
		else process.env.NOSEDIVE_USER_DIR = previousUser;
	});

	const seeded = bareOrigin(temp, "seeded-origin", {
		".nosedive/config.yaml": `id: ${SEEDED_ROOT}\nworkspace: ./workspace\nroots:\n  - kb/${SEEDED_ROOT}.md\n  - notes/${SEEDED_SECOND}.md\n`,
		[`.nosedive/kinds/.keep`]: "",
		[`.nosedive/repos/.keep`]: "",
		[`kb/${SEEDED_ROOT}.md`]: rootDoc(SEEDED_ROOT, "hero", "seeded-home"),
		[`notes/${SEEDED_SECOND}.md`]: rootDoc(SEEDED_SECOND, "base", "seeded-notes"),
	});
	const plain = bareOrigin(temp, "plain-origin", { "README.md": "plain\n" });
	const missing = join(temp, "missing-origin.git");
	const hero = gitRepo(join(temp, "hero"), {
		".nosedive/config.yaml": `id: ${HERO}\nworkspace: ./workspace\nroots:\n  - self/${HERO}.md\n`,
		[`.nosedive/kinds/.keep`]: "",
		[`.nosedive/repos/${SEEDED_REPO}.md`]: repoDoc(SEEDED_REPO, "seeded", seeded.origin),
		[`.nosedive/repos/${PLAIN_REPO}.md`]: repoDoc(PLAIN_REPO, "plain", plain.origin),
		[`.nosedive/repos/${MISSING_REPO}.md`]: repoDoc(MISSING_REPO, "missing", missing),
		[`self/${HERO}.md`]: rootDoc(HERO, "hero", "test-hero"),
	});
	writeTree(join(hero, "workspace", "seeded"), { "DECOY.md": "Katy must not read this checkout.\n" });

	const ctx: Ctx = { cwd: hero, out: () => undefined, err: () => undefined, stdin: async () => "", capes: [] };
	const dock = join(user, "docks", "test-hero", "seeded");
	const first = await findReachedRepos(ctx);
	assert.deepEqual(first.reached, [
		{
			name: "test-hero",
			quid: HERO,
			directory: hero,
			roots: [{ quid: HERO, path: join(hero, "self", `${HERO}.md`), directory: join(hero, "self") }],
			reposDirectory: join(hero, ".nosedive", "repos"),
			kindsDirectory: join(hero, ".nosedive", "kinds"),
		},
		{
			name: "seeded",
			quid: SEEDED_REPO,
			directory: dock,
			roots: [
				{ quid: SEEDED_ROOT, path: join(dock, "kb", `${SEEDED_ROOT}.md`), directory: join(dock, "kb") },
				{ quid: SEEDED_SECOND, path: join(dock, "notes", `${SEEDED_SECOND}.md`), directory: join(dock, "notes") },
			],
			reposDirectory: join(dock, ".nosedive", "repos"),
			kindsDirectory: join(dock, ".nosedive", "kinds"),
		},
	]);
	const missingReason = first.unreached[0]?.reason;
	assert.match(missingReason ?? "", /cannot fetch missing .*there is no cache of it/);
	assert.deepEqual(first.unreached, [
		{ name: "missing", quid: MISSING_REPO, reason: missingReason },
		{ name: "plain", quid: PLAIN_REPO, reason: "not seeded" },
	]);
	assert.equal(git(["symbolic-ref", "--short", "HEAD"], dock), `${HERO}/dock`, "the seeded repo is a writable hero dock");
	assert.equal(git(["rev-parse", "--abbrev-ref", "HEAD"], join(user, "docks", "test-hero", "plain")), "HEAD", "the unseeded repo is docked read-only");
	assert.equal(first.reached[1]?.directory.startsWith(join(hero, "workspace")), false, "the hero workspace is not used");

	const tip = commitAll(seeded.work, { "later.md": "later\n" }, "later");
	git(["push", "-q", "origin", "main"], seeded.work);
	const second = await findReachedRepos(ctx);
	assert.deepEqual(second, first, "running twice returns the same ordered data");
	assert.equal(git(["rev-parse", "HEAD"], dock), tip, "the existing hero dock fast-forwards to trunk");

	const out: string[] = [];
	const err: string[] = [];
	const cape = await loadSourceCape(CAPE, CAPE_ID, "nosedive-katy");
	const code = await launch(["katy", "repos"], { cwd: hero, capes: [cape], out: (line) => out.push(line), err: (line) => err.push(line), stdin: async () => "" });
	assert.equal(code, 0, err.join("\n"));
	assert.deepEqual(out, [
		"repo test-hero",
		`  quid ${HERO}`,
		`  directory ${hero}`,
		`  root ${HERO} ${join(hero, "self", `${HERO}.md`)} -> ${join(hero, "self")}`,
		`  repos ${join(hero, ".nosedive", "repos")}`,
		`  kinds ${join(hero, ".nosedive", "kinds")}`,
		"repo seeded",
		`  quid ${SEEDED_REPO}`,
		`  directory ${dock}`,
		`  root ${SEEDED_ROOT} ${join(dock, "kb", `${SEEDED_ROOT}.md`)} -> ${join(dock, "kb")}`,
		`  root ${SEEDED_SECOND} ${join(dock, "notes", `${SEEDED_SECOND}.md`)} -> ${join(dock, "notes")}`,
		`  repos ${join(dock, ".nosedive", "repos")}`,
		`  kinds ${join(dock, ".nosedive", "kinds")}`,
		"not reached missing",
		`  quid ${MISSING_REPO}`,
		`  reason ${missingReason}`,
		"not reached plain",
		`  quid ${PLAIN_REPO}`,
		"  reason not seeded",
	]);
});

test("a repo whose primary root is a base is reached, and one whose primary root is a cape is not", async (t) => {
	const temp = mkdtempSync(join(tmpdir(), "katy-reach-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const previousUser = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = join(temp, "user");
	t.after(() => {
		if (previousUser === undefined) delete process.env.NOSEDIVE_USER_DIR;
		else process.env.NOSEDIVE_USER_DIR = previousUser;
	});
	const reachHero = "01a1dc3e-87ff-7d19-b5d1-db80641aaecb";
	const baseRoot = "01a1dc3e-8801-7b16-bc9f-7a19e75b830e";
	const baseRepo = "01a1dc3e-8800-76bd-add5-7506c81f3534";
	const capeRoot = "01a1dc3e-8803-7790-8d7e-fe793fd3adae";
	const capeRepo = "01a1dc3e-8802-763c-9442-120d305f6995";
	const seededOf = (root: string, kind: string, name: string) => bareOrigin(temp, name, {
		".nosedive/config.yaml": `id: ${root}\nworkspace: ./workspace\nroots:\n  - kb/${root}.md\n`,
		".nosedive/kinds/.keep": "",
		".nosedive/repos/.keep": "",
		[`kb/${root}.md`]: rootDoc(root, kind, name),
	});
	const base = seededOf(baseRoot, "base", "a-base");
	const cape = seededOf(capeRoot, "cape", "a-cape");
	const hero = gitRepo(join(temp, "hero"), {
		".nosedive/config.yaml": `id: ${reachHero}\nworkspace: ./workspace\nroots:\n  - self/${reachHero}.md\n`,
		".nosedive/kinds/.keep": "",
		[`.nosedive/repos/${baseRepo}.md`]: repoDoc(baseRepo, "a-base", base.origin),
		[`.nosedive/repos/${capeRepo}.md`]: repoDoc(capeRepo, "a-cape", cape.origin),
		[`self/${reachHero}.md`]: rootDoc(reachHero, "hero", "reach-hero"),
	});
	const found = await findReachedRepos({ cwd: hero, out: () => undefined, err: () => undefined, stdin: async () => "", capes: [] });
	assert.deepEqual(found.reached.map((repo) => repo.name), ["reach-hero", "a-base"]);
	assert.deepEqual(found.unreached, [{ name: "a-cape", quid: capeRepo, reason: "its primary root is a cape, and katy never reaches a cape" }]);
});
