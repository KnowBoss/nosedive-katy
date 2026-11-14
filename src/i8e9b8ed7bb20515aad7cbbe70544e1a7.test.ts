import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { i01a1336a958f71c7beec4db3195c7966 as launch, i01a135419cdf7f3ba72a31c4092c5bb5 as loadSourceCape, type Ctx } from "nosedive-core";
import { buildIndex, indexPath, readLinkEdges, searchIndex } from "./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts";

const CAPE = resolve(import.meta.dirname, "..");
const CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";
const CORE = "01a1336b-c0b8-7cde-b7c6-285196062297";
const HERO = "01a1dbd5-2674-754e-9f1d-6a852d2ddc31";
const SOURCE = "01a1dbd5-2675-71a5-a029-4554525c8479";
const LOCAL = "01a1dbd5-2676-70f4-ba2b-3b4b77ad9e4d";
const SEEDED_ROOT = "01a1dbd5-2677-759f-8568-d82460401730";
const SEEDED_SECOND = "01a1dbd5-2678-79af-bb1d-a9e737020cfe";
const SEEDED_REPO = "01a1dbd5-2679-7fb9-ae63-defd28e17606";
const EQUIPMENT = "01a1dbd5-267a-7742-b8af-90185704e1c2";
const BODY_HEAVY = "01a1dbd5-267b-741e-a348-646ddfa314e7";
const MANUAL = "01a1dbd5-267c-7588-80f3-63ec05e330d6";
const MANAGED_REPO = "01a1dbd5-267d-7e60-af0b-6bd26a24ac82";
const KIND = "01a1dbd5-267e-7ebd-80d3-4600e867b2e8";

function git(args: string[], cwd: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${(result.stderr || result.stdout).trim()}`);
	return result.stdout.trim();
}

function writeTree(dir: string, files: Record<string, string>): void {
	for (const [file, contents] of Object.entries(files)) {
		const path = join(dir, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, contents);
	}
}

function gitRepo(dir: string, files: Record<string, string>): string {
	mkdirSync(dir, { recursive: true });
	git(["init", "-q", "-b", "main"], dir);
	writeTree(dir, files);
	git(["add", "-A"], dir);
	git(["-c", "user.name=Katy Test", "-c", "user.email=katy@example.test", "commit", "-q", "-m", "fixture"], dir);
	return dir;
}

function bareOrigin(root: string, files: Record<string, string>): string {
	const work = gitRepo(join(root, "seeded-work"), files);
	const origin = join(root, "seeded.git");
	git(["clone", "-q", "--bare", work, origin], root);
	return origin;
}

function doc(id: string, kind: string, name: string, gist: string, body: string, links = ""): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(gist)}\n${links}---\n\n# ${name}\n\n${body}\n`;
}

function rootDoc(id: string, kind: string, name: string): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} root`)}\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# ${name}\n`;
}

function repoDoc(id: string, name: string, origin: string): string {
	return `---\nkind: repo\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} test repo`)}\nmeta:\n  trunk: main\n  remotes:\n    origin: ${JSON.stringify(origin)}\n---\n\n# ${name}\n`;
}

function context(cwd: string): Ctx {
	return { cwd, out: () => undefined, err: () => undefined, stdin: async () => "", capes: [] };
}

test("katy builds and deterministically searches every reached repo with resolved links", async (t) => {
	const temp = mkdtempSync(join(tmpdir(), "katy-index-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const user = join(temp, "user");
	const previousUser = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = user;
	t.after(() => {
		if (previousUser === undefined) delete process.env.NOSEDIVE_USER_DIR;
		else process.env.NOSEDIVE_USER_DIR = previousUser;
	});

	const origin = bareOrigin(temp, {
		".nosedive/config.yaml": `id: ${SEEDED_ROOT}\nworkspace: ./workspace\nroots:\n  - kb/${SEEDED_ROOT}.md\n  - notes/${SEEDED_SECOND}.md\n`,
		[`.nosedive/kinds/${KIND}.md`]: doc(KIND, "kind", "supply", "A supply document", "Supply schema."),
		[`.nosedive/repos/${MANAGED_REPO}.md`]: doc(MANAGED_REPO, "repo", "catalog", "The catalog repository", "Catalog registration."),
		[`kb/${SEEDED_ROOT}.md`]: rootDoc(SEEDED_ROOT, "hero", "seeded-home"),
		[`kb/${EQUIPMENT}.md`]: doc(EQUIPMENT, "supply", "repair-kit", "Repair kits are shelf ready above the workbench", `Use the labeled case. See the [maintenance manual](../notes/nested/${MANUAL}.md).`),
		[`kb/${BODY_HEAVY}.md`]: doc(BODY_HEAVY, "memo", "workbench-notes", "Miscellaneous bench notes", "Repair kit repair kit repair kit repair kit repair kit procedures are repeated here."),
		[`notes/${SEEDED_SECOND}.md`]: rootDoc(SEEDED_SECOND, "base", "seeded-notes"),
		[`notes/nested/${MANUAL}.md`]: doc(MANUAL, "memo", "maintenance-manual", "How equipment is maintained", "Inspection schedule and spare parts."),
	});
	const sourceLinks = `links:\n  - self/${LOCAL}.md:\n      rel: supports\n  - ${JSON.stringify(`${SEEDED_REPO}:kb/${EQUIPMENT}.md`)}:\n      rel: cross\n`;
	const hero = gitRepo(join(temp, "hero"), {
		".nosedive/config.yaml": `id: ${HERO}\nworkspace: ./workspace\nroots:\n  - self/${HERO}.md\n`,
		[`.nosedive/repos/${SEEDED_REPO}.md`]: repoDoc(SEEDED_REPO, "seeded", origin),
		[`self/${HERO}.md`]: rootDoc(HERO, "hero", "test-hero"),
		[`self/${SOURCE}.md`]: doc(SOURCE, "memo", "source-map", "Links the local and reached records", `The [local record](${LOCAL}.md) explains this.`, sourceLinks),
		[`self/${LOCAL}.md`]: doc(LOCAL, "memo", "local-record", "A local target", "Local details."),
	});
	const ctx = context(hero);

	const summary = await buildIndex(ctx);
	assert.equal(summary.path, join(user, "katy", HERO, "index.sqlite"));
	assert.deepEqual(summary.repos, [
		{ name: "test-hero", quid: HERO, docs: 4, links: 3 },
		{ name: "seeded", quid: SEEDED_REPO, docs: 7, links: 1 },
	]);
	assert.ok(existsSync(indexPath(ctx)));

	const ranked = await searchIndex(ctx, "repair kits");
	assert.equal(ranked[0]?.quid, EQUIPMENT, "name and gist outweigh repeated body matches");
	assert.match(ranked[0]?.excerpt ?? "", /repair/i);
	assert.ok((await searchIndex(ctx, `repair-kit's: "shelf-ready"`)).length > 0, "punctuation is harmless");
	assert.equal((await searchIndex(ctx, "repai kit", { limit: 1 }))[0]?.quid, EQUIPMENT, "prefixes and Porter stems match");
	assert.ok((await searchIndex(ctx, "repair", { repo: "seeded" })).every((result) => result.repoQuid === SEEDED_REPO));
	assert.deepEqual(await searchIndex(ctx, "repair", { repo: "test-hero" }), []);

	const sourceEdges = await readLinkEdges(ctx, SOURCE);
	assert.deepEqual(sourceEdges.outgoing.map(({ quid, rel }) => ({ quid, rel })), [
		{ quid: LOCAL, rel: "" },
		{ quid: EQUIPMENT, rel: "cross" },
		{ quid: LOCAL, rel: "supports" },
	]);
	assert.deepEqual((await readLinkEdges(ctx, EQUIPMENT)).incoming.map(({ quid, rel }) => ({ quid, rel })), [{ quid: SOURCE, rel: "cross" }]);
	assert.deepEqual((await readLinkEdges(ctx, MANUAL)).incoming.map(({ quid, rel }) => ({ quid, rel })), [{ quid: EQUIPMENT, rel: "" }]);

	const beforeSearch = await searchIndex(ctx, "repair kits");
	const beforeEdges = await readLinkEdges(ctx, SOURCE);
	rmSync(indexPath(ctx), { force: true });
	assert.deepEqual(await searchIndex(ctx, "repair kits"), beforeSearch, "search rebuilds a missing index identically");
	assert.deepEqual(await readLinkEdges(ctx, SOURCE), beforeEdges);

	const cape = await loadSourceCape(CAPE, CAPE_ID, "nosedive-katy");
	const indexOut: string[] = [];
	const indexErr: string[] = [];
	const indexCode = await launch(["katy", "index"], { ...context(hero), capes: [cape], out: (line) => indexOut.push(line), err: (line) => indexErr.push(line) });
	assert.equal(indexCode, 0, indexErr.join("\n"));
	assert.deepEqual(indexOut, [
		"repo test-hero", `  quid ${HERO}`, "  docs 4", "  links 3",
		"repo seeded", `  quid ${SEEDED_REPO}`, "  docs 7", "  links 1",
	]);
	const out: string[] = [];
	const err: string[] = [];
	const code = await launch(["katy", "search", "repair", "kits"], { ...context(hero), capes: [cape], out: (line) => out.push(line), err: (line) => err.push(line) });
	assert.equal(code, 0, err.join("\n"));
	assert.deepEqual(out.slice(0, 4), [
		`repo seeded (${SEEDED_REPO})`,
		`quid ${EQUIPMENT}`,
		`path kb/${EQUIPMENT}.md`,
		"gist Repair kits are shelf ready above the workbench",
	]);
	assert.match(out[4] ?? "", /^excerpt .*repair/i);
});
