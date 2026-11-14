import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { i01a1336a958f71c7beec4db3195c7966 as launch, i01a135419cdf7f3ba72a31c4092c5bb5 as loadSourceCape, type Ctx } from "nosedive-core";
import { buildIndex, indexPath, readLinkEdges, refreshIndex, searchIndex } from "./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts";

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

function generatedId(index: number): string {
	return `01a1dbd6-0000-7000-8000-${String(index).padStart(12, "0")}`;
}

function indexSnapshot(path: string): { docs: unknown[]; links: unknown[] } {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const docs = db.prepare(`
			SELECT repo_name, repo_quid, doc_quid, path, kind, name, gist, title, body, front_links_json
			FROM docs ORDER BY repo_name, path
		`).all();
		const links = db.prepare(`
			SELECT sr.repo_quid AS source_repo, s.doc_quid AS source_quid,
				tr.repo_quid AS target_repo, t.doc_quid AS target_quid, l.rel
			FROM links l
			JOIN docs s ON s.rowid = l.source_rowid JOIN repos sr ON sr.repo_quid = s.repo_quid
			JOIN docs t ON t.rowid = l.target_rowid JOIN repos tr ON tr.repo_quid = t.repo_quid
			ORDER BY source_repo, source_quid, rel, target_repo, target_quid
		`).all();
		return { docs, links };
	} finally {
		db.close();
	}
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

test("refresh follows reached-repo changes cheaply without docking", async (t) => {
	const temp = mkdtempSync(join(tmpdir(), "katy-refresh-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const user = join(temp, "user");
	const previousUser = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = user;
	t.after(() => {
		if (previousUser === undefined) delete process.env.NOSEDIVE_USER_DIR;
		else process.env.NOSEDIVE_USER_DIR = previousUser;
	});

	const source = generatedId(10);
	const future = generatedId(900);
	const addedDoc = generatedId(901);
	const mixedDoc = generatedId(902);
	const seededFiles: Record<string, string> = {
		".nosedive/config.yaml": `id: ${SEEDED_ROOT}\nworkspace: ./workspace\nroots:\n  - kb/${SEEDED_ROOT}.md\n`,
		[`.nosedive/kinds/.keep`]: "",
		[`.nosedive/repos/.keep`]: "",
		[`kb/${SEEDED_ROOT}.md`]: rootDoc(SEEDED_ROOT, "hero", "seeded-home"),
	};
	for (let index = 0; index < 320; index++) {
		const id = generatedId(index);
		seededFiles[`kb/${id}.md`] = doc(id, "memo", `generated-${index}`, `Generated record ${index}`, `Stable generated body number ${index}.`);
	}
	seededFiles[`kb/${generatedId(1)}.md`] = doc(generatedId(1), "memo", "rename-record", "Rename test record", "A unique amberrename marker.");
	seededFiles[`kb/${generatedId(2)}.md`] = doc(generatedId(2), "memo", "remove-record", "Remove test record", "A unique scarletremove marker.");
	seededFiles[`kb/${source}.md`] = doc(source, "memo", "link-source", "Links to future records", `The [future record](${future}.md) may arrive later.`);
	const origin = bareOrigin(temp, seededFiles);
	const hero = gitRepo(join(temp, "hero"), {
		".nosedive/config.yaml": `id: ${HERO}\nworkspace: ./workspace\nroots:\n  - self/${HERO}.md\n`,
		[`.nosedive/repos/${SEEDED_REPO}.md`]: repoDoc(SEEDED_REPO, "seeded", origin),
		[`self/${HERO}.md`]: rootDoc(HERO, "hero", "test-hero"),
	});
	const ctx = context(hero);
	await buildIndex(ctx);
	const index = indexPath(ctx);
	const dock = join(user, "docks", "test-hero", "seeded");

	const beforeDb = new DatabaseSync(index, { readOnly: true });
	const beforeRow = beforeDb.prepare("SELECT rowid, repo_quid, doc_quid, path, gist, body FROM docs WHERE doc_quid = ?").get(generatedId(3));
	beforeDb.close();
	const beforeMtime = statSync(index, { bigint: true }).mtimeNs;
	const started = performance.now();
	const unchanged = await refreshIndex(ctx);
	const elapsed = performance.now() - started;
	t.diagnostic(`no-change refresh of 323 docs: ${elapsed.toFixed(1)}ms`);
	assert.deepEqual(unchanged, { added: 0, changed: 0, removed: 0, unchanged: 323 });
	assert.ok(elapsed < 750, `expected a well-under-one-second refresh, got ${elapsed.toFixed(1)}ms`);
	assert.equal(statSync(index, { bigint: true }).mtimeNs, beforeMtime, "an unchanged refresh does not write the database");
	const afterDb = new DatabaseSync(index, { readOnly: true });
	assert.deepEqual(afterDb.prepare("SELECT rowid, repo_quid, doc_quid, path, gist, body FROM docs WHERE doc_quid = ?").get(generatedId(3)), beforeRow);
	afterDb.close();

	const addedPath = join(dock, "kb", `${addedDoc}.md`);
	writeFileSync(addedPath, doc(addedDoc, "memo", "arrival", "Fresh apricot signal", "A newly added apricot document."));
	assert.equal((await searchIndex(ctx, "apricot"))[0]?.quid, addedDoc, "search refreshes an added document");

	const editedPath = join(dock, "kb", `${generatedId(3)}.md`);
	writeFileSync(editedPath, doc(generatedId(3), "memo", "generated-3", "Edited cobalt gist", "The body now carries a cobalt beacon."));
	const edited = await searchIndex(ctx, "cobalt");
	assert.equal(edited[0]?.quid, generatedId(3));
	assert.equal(edited[0]?.gist, "Edited cobalt gist");

	const renamedDirectory = join(dock, "kb", "renamed");
	mkdirSync(renamedDirectory, { recursive: true });
	const renamedPath = join(renamedDirectory, `${generatedId(1)}.md`);
	renameSync(join(dock, "kb", `${generatedId(1)}.md`), renamedPath);
	assert.equal((await searchIndex(ctx, "amberrename"))[0]?.path, `kb/renamed/${generatedId(1)}.md`);

	rmSync(join(dock, "kb", `${generatedId(2)}.md`));
	assert.deepEqual(await searchIndex(ctx, "scarletremove"), []);

	const futurePath = join(dock, "kb", `${future}.md`);
	writeFileSync(futurePath, doc(future, "memo", "future-record", "Future link target", "The target has arrived."));
	assert.deepEqual((await readLinkEdges(ctx, source)).outgoing.map(({ quid, rel }) => ({ quid, rel })), [{ quid: future, rel: "" }], "an unchanged source gains an edge into an added doc");
	rmSync(futurePath);
	assert.deepEqual((await readLinkEdges(ctx, source)).outgoing, [], "an unchanged source loses its edge when the target is removed");

	const sourcePath = join(dock, "kb", `${source}.md`);
	writeFileSync(sourcePath, doc(source, "memo", "link-source", "Links to existing records", `See [generated seven](${generatedId(7)}.md).`));
	assert.deepEqual((await readLinkEdges(ctx, source)).outgoing.map(({ quid, rel }) => ({ quid, rel })), [{ quid: generatedId(7), rel: "" }]);
	writeFileSync(sourcePath, doc(source, "memo", "link-source", "No current links", "The link was removed."));
	assert.deepEqual((await readLinkEdges(ctx, source)).outgoing, []);

	writeFileSync(join(dock, "kb", `${mixedDoc}.md`), doc(mixedDoc, "memo", "mixed-add", "Mixed batch addition", "Mixed batch saffron phrase."));
	writeFileSync(join(dock, "kb", `${generatedId(4)}.md`), doc(generatedId(4), "memo", "generated-4", "Mixed batch edit", "Mixed batch indigo phrase."));
	renameSync(join(dock, "kb", `${generatedId(5)}.md`), join(renamedDirectory, `${generatedId(5)}.md`));
	rmSync(join(dock, "kb", `${generatedId(6)}.md`));
	writeFileSync(sourcePath, doc(source, "memo", "link-source", "Mixed batch link", `See [generated seven](${generatedId(7)}.md).`));
	git(["add", "-A"], dock);
	git(["-c", "user.name=Katy Test", "-c", "user.email=katy@example.test", "commit", "-q", "-m", "mixed changes"], dock);
	const mixed = await refreshIndex(ctx);
	assert.deepEqual({ added: mixed.added, changed: mixed.changed, removed: mixed.removed }, { added: 2, changed: 2, removed: 2 });
	assert.ok(mixed.unchanged > 300);
	const incremental = indexSnapshot(index);
	await buildIndex(ctx);
	assert.deepEqual(indexSnapshot(index), incremental, "incremental rows and edges equal a fresh rebuild");

	const oldSchema = new DatabaseSync(index);
	oldSchema.exec("PRAGMA user_version = 0");
	oldSchema.close();
	const rebuilt = await refreshIndex(ctx);
	assert.ok(rebuilt.added > 300, "an older schema is replaced by a full build");
	assert.equal(rebuilt.changed, 0);

	rmSync(origin, { recursive: true, force: true });
	const offlinePath = join(dock, "kb", `${generatedId(8)}.md`);
	writeFileSync(offlinePath, doc(generatedId(8), "memo", "generated-8", "Offline refresh", "The originless refresh finds a vermilion signal."));
	assert.equal((await searchIndex(ctx, "vermilion"))[0]?.quid, generatedId(8), "refresh succeeds after the origin is deleted");
	writeFileSync(offlinePath, doc(generatedId(8), "memo", "generated-8", "Skipped refresh", "The body now carries a heliotrope signal."));
	assert.deepEqual(await searchIndex(ctx, "heliotrope", { refresh: false }), [], "a caller that just refreshed can explicitly skip another refresh");
	assert.equal((await searchIndex(ctx, "heliotrope"))[0]?.quid, generatedId(8));
	renameSync(dock, `${dock}-gone`);
	const gone = await refreshIndex(ctx);
	assert.ok(gone.removed > 300, "a remembered repo directory that disappeared removes its docs without error");
});
