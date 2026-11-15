import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	heroOf,
	i01a1335482f876d6808aec457f512e80 as readKbDoc,
	userDir,
	type Args,
	type Ctx,
} from "nosedive-core";
import { findReachedRepos, type ReachedRepo, type ReachedRepos } from "./id6650520aeb8502795ba88127efcdab1.ts";

const STOP_WORDS = new Set([
	"a", "an", "and", "are", "as", "at", "be", "by", "did", "do", "does", "for", "from", "has", "have", "how", "i", "in", "is", "it", "me", "my", "of", "on", "or", "our", "the", "this", "to", "was", "we", "what", "when", "where", "which", "who", "why", "with",
]);
const QUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SCHEMA_VERSION = 1;

export type IndexRepoSummary = { name: string; quid: string; docs: number; links: number };
export type IndexSummary = { path: string; repos: IndexRepoSummary[] };
export type RefreshSummary = { added: number; changed: number; removed: number; unchanged: number };
export type IndexReadOptions = { refresh?: boolean };
export type SearchOptions = IndexReadOptions & { repo?: string; limit?: number };
export type SearchResult = {
	repo: string;
	repoQuid: string;
	quid: string;
	path: string;
	kind: string;
	name: string;
	gist: string;
	title: string;
	excerpt: string;
};
export type LinkDocument = Omit<SearchResult, "excerpt">;
export type LinkEdge = LinkDocument & { rel: string };
export type LinkEdges = { doc: LinkDocument; outgoing: LinkEdge[]; incoming: LinkEdge[] };

type IndexedSource = {
	rowid: number;
	repoQuid: string;
	path: string;
	absolutePath: string;
	frontLinks: { target: string; rel: string }[];
	body: string;
};

type ParsedDocument = {
	quid: string;
	kind: string;
	name: string;
	gist: string;
	title: string;
	body: string;
	frontLinks: { target: string; rel: string }[];
};

type RememberedRepo = {
	quid: string;
	name: string;
	directory: string;
	directories: string[];
};

type FileRow = {
	rowid: number;
	repo_quid: string;
	path: string;
	absolute_path: string;
	size: number;
	mtime_ns: string;
	content_hash: string;
	doc_rowid: number | null;
};

type Candidate = {
	absolutePath: string;
	size: number;
	mtimeNs: string;
	hash: string;
	doc: ParsedDocument | null;
};

type DocumentRow = {
	repo_name: string;
	repo_quid: string;
	doc_quid: string;
	path: string;
	kind: string;
	name: string;
	gist: string;
	title: string;
};

type SearchRow = DocumentRow & { excerpt: string | null };

const forward = (path: string) => path.split(sep).join("/");
const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const absoluteKey = (path: string) => (process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path));
const pathKey = (repoQuid: string, path: string) => `${repoQuid}:${forward(path).replace(/^\.\//, "")}`;

/** The disposable index file for the hero Katy is running from. */
export function indexPath(ctx: Ctx): string {
	const id = heroOf(ctx).id;
	if (!id) throw new Error("the hero has no id");
	return join(userDir(), "katy", id, "index.sqlite");
}

/** Opens the index for one process among several: waits for a lock held by another, and keeps readers and the one writer out of each other's way (WAL). @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md */
function openIndex(path: string): DatabaseSync {
	const db = new DatabaseSync(path);
	db.exec("PRAGMA busy_timeout = 15000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
	return db;
}

function schema(db: DatabaseSync): void {
	db.exec(`
		DROP TABLE IF EXISTS links;
		DROP TABLE IF EXISTS files;
		DROP TABLE IF EXISTS docs_fts;
		DROP TABLE IF EXISTS docs;
		DROP TABLE IF EXISTS repos;
		CREATE TABLE repos (
			repo_quid TEXT PRIMARY KEY,
			repo_name TEXT NOT NULL,
			ordinal INTEGER NOT NULL UNIQUE,
			directory TEXT NOT NULL,
			roots_json TEXT NOT NULL,
			repos_directory TEXT,
			kinds_directory TEXT
		);
		CREATE TABLE docs (
			rowid INTEGER PRIMARY KEY,
			repo_quid TEXT NOT NULL REFERENCES repos(repo_quid),
			repo_name TEXT NOT NULL,
			doc_quid TEXT NOT NULL,
			path TEXT NOT NULL,
			kind TEXT NOT NULL,
			name TEXT NOT NULL,
			gist TEXT NOT NULL,
			title TEXT NOT NULL,
			body TEXT NOT NULL,
			front_links_json TEXT NOT NULL,
			UNIQUE(repo_quid, doc_quid),
			UNIQUE(repo_quid, path)
		);
		CREATE TABLE files (
			rowid INTEGER PRIMARY KEY,
			repo_quid TEXT NOT NULL REFERENCES repos(repo_quid),
			path TEXT NOT NULL,
			absolute_path TEXT NOT NULL,
			size INTEGER NOT NULL,
			mtime_ns TEXT NOT NULL,
			content_hash TEXT NOT NULL,
			doc_rowid INTEGER UNIQUE REFERENCES docs(rowid) ON DELETE SET NULL,
			UNIQUE(repo_quid, path)
		);
		CREATE VIRTUAL TABLE docs_fts USING fts5(
			name, title, gist, body,
			tokenize = 'porter unicode61 remove_diacritics 2'
		);
		CREATE TABLE links (
			source_rowid INTEGER NOT NULL REFERENCES docs(rowid) ON DELETE CASCADE,
			target_rowid INTEGER NOT NULL REFERENCES docs(rowid) ON DELETE CASCADE,
			rel TEXT NOT NULL,
			PRIMARY KEY(source_rowid, target_rowid, rel)
		);
		CREATE INDEX links_target ON links(target_rowid);
		PRAGMA user_version = ${SCHEMA_VERSION};
	`);
}

function schemaVersion(db: DatabaseSync): number {
	const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
	return Number(row?.user_version ?? 0);
}

function markdownFiles(directory: string, found: Set<string>): void {
	if (!existsSync(directory)) return;
	for (const entry of readdirSync(directory, { withFileTypes: true }).sort((left, right) => compare(left.name, right.name))) {
		if (entry.name === ".git") continue;
		const path = join(directory, entry.name);
		if (entry.isDirectory()) markdownFiles(path, found);
		else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) found.add(resolve(path));
	}
}

function documentFiles(repo: ReachedRepo): string[] {
	const found = new Set<string>();
	for (const directory of [
		...repo.roots.map((root) => root.directory),
		...(repo.reposDirectory ? [repo.reposDirectory] : []),
		...(repo.kindsDirectory ? [repo.kindsDirectory] : []),
	]) markdownFiles(directory, found);
	return [...found].sort((left, right) => compare(forward(relative(repo.directory, left)), forward(relative(repo.directory, right))));
}

function rememberedDocumentFiles(repo: RememberedRepo): string[] {
	const found = new Set<string>();
	for (const directory of repo.directories) markdownFiles(directory, found);
	return [...found].sort((left, right) => compare(forward(relative(repo.directory, left)), forward(relative(repo.directory, right))));
}

function text(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function titleOf(body: string, name: string): string {
	return /^#\s+(.+)$/m.exec(body)?.[1]?.trim() || name;
}

function frontMatterLinks(fm: Record<string, unknown>): { target: string; rel: string }[] {
	if (!Array.isArray(fm.links)) return [];
	return fm.links.flatMap((item) => {
		if (item === null || typeof item !== "object" || Array.isArray(item)) return [];
		return Object.entries(item as Record<string, unknown>).map(([target, value]) => ({
			target,
			rel: value !== null && typeof value === "object" && !Array.isArray(value) ? text((value as Record<string, unknown>).rel) : "",
		}));
	});
}

function parseDocument(raw: string, absolutePath: string): ParsedDocument | null {
	let doc;
	try {
		doc = readKbDoc(raw, absolutePath);
	} catch {
		return null;
	}
	const quid = text(doc.fm.id);
	if (!quid) return null;
	const name = text(doc.fm.name);
	return {
		quid,
		kind: text(doc.fm.kind),
		name,
		gist: text(doc.fm.gist),
		title: titleOf(doc.body, name),
		body: doc.body,
		frontLinks: frontMatterLinks(doc.fm),
	};
}

function candidate(absolutePath: string): Candidate {
	const bytes = readFileSync(absolutePath);
	const stats = statSync(absolutePath, { bigint: true });
	const raw = bytes.toString("utf8");
	return {
		absolutePath,
		size: Number(stats.size),
		mtimeNs: stats.mtimeNs.toString(),
		hash: createHash("sha256").update(bytes).digest("hex"),
		doc: parseDocument(raw, absolutePath),
	};
}

function fileMetadata(absolutePath: string): { size: number; mtimeNs: string } {
	const stats = statSync(absolutePath, { bigint: true });
	return { size: Number(stats.size), mtimeNs: stats.mtimeNs.toString() };
}

function markdownLinks(body: string): string[] {
	const targets: string[] = [];
	let fence: string | undefined;
	for (const line of body.split(/\r?\n/)) {
		const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (fence) {
			if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = undefined;
			continue;
		}
		if (mark) {
			fence = mark;
			continue;
		}
		const withoutCode = line.replace(/`+[^`]*`+/g, "");
		const definition = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]+>|\S+)/.exec(withoutCode)?.[1];
		if (definition) targets.push(definition);
		for (const match of withoutCode.matchAll(/!?\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+[^)]*)?\)/g)) targets.push(match[1]!);
	}
	return targets;
}

function bodyTarget(source: IndexedSource, target: string, byAbsolute: Map<string, number>): number | undefined {
	let raw = target.startsWith("<") && target.endsWith(">") ? target.slice(1, -1) : target;
	if (!raw || raw.startsWith("#") || raw.startsWith("/") || raw.startsWith("\\") || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return undefined;
	raw = raw.split("#", 1)[0]!.split("?", 1)[0]!;
	try {
		raw = decodeURIComponent(raw);
	} catch {
		return undefined;
	}
	return byAbsolute.get(absoluteKey(resolve(dirname(source.absolutePath), raw)));
}

function frontMatterTarget(source: IndexedSource, target: string, repos: Set<string>, byPath: Map<string, number>, byQuid: Map<string, number>): number | undefined {
	const colon = target.indexOf(":");
	if (colon > 0 && repos.has(target.slice(0, colon))) {
		const repoQuid = target.slice(0, colon);
		const path = target.slice(colon + 1).split("#", 1)[0]!;
		const quid = QUID.exec(path)?.[0];
		return byPath.get(pathKey(repoQuid, path)) ?? (quid ? byQuid.get(pathKey(repoQuid, quid)) : undefined);
	}
	const path = target.split("#", 1)[0]!;
	const quid = QUID.exec(path)?.[0];
	return byPath.get(pathKey(source.repoQuid, path))
		?? byPath.get(pathKey(source.repoQuid, forward(join(dirname(source.path), path))))
		?? (quid ? byQuid.get(pathKey(source.repoQuid, quid)) : undefined);
}

function recomputeLinks(db: DatabaseSync): void {
	db.exec("DELETE FROM links");
	const rows = db.prepare(`
		SELECT d.rowid, d.repo_quid, d.path, d.body, d.front_links_json, f.absolute_path
		FROM docs d JOIN files f ON f.doc_rowid = d.rowid
		ORDER BY d.repo_name, d.path
	`).all() as unknown as { rowid: number; repo_quid: string; path: string; body: string; front_links_json: string; absolute_path: string }[];
	const sources: IndexedSource[] = rows.map((row) => ({
		rowid: Number(row.rowid),
		repoQuid: row.repo_quid,
		path: row.path,
		absolutePath: row.absolute_path,
		frontLinks: JSON.parse(row.front_links_json) as { target: string; rel: string }[],
		body: row.body,
	}));
	const repos = new Set((db.prepare("SELECT repo_quid FROM repos").all() as unknown as { repo_quid: string }[]).map((row) => row.repo_quid));
	const byPath = new Map(sources.map((source) => [pathKey(source.repoQuid, source.path), source.rowid]));
	const byQuid = new Map((db.prepare("SELECT repo_quid, doc_quid, rowid FROM docs").all() as unknown as { repo_quid: string; doc_quid: string; rowid: number }[])
		.map((row) => [pathKey(row.repo_quid, row.doc_quid), Number(row.rowid)] as const));
	const byAbsolute = new Map(sources.map((source) => [absoluteKey(source.absolutePath), source.rowid]));
	const insertLink = db.prepare("INSERT OR IGNORE INTO links(source_rowid, target_rowid, rel) VALUES (?, ?, ?)");
	for (const source of sources) {
		for (const link of source.frontLinks) {
			const target = frontMatterTarget(source, link.target, repos, byPath, byQuid);
			if (target !== undefined) insertLink.run(source.rowid, target, link.rel);
		}
		for (const link of markdownLinks(source.body)) {
			const target = bodyTarget(source, link, byAbsolute);
			if (target !== undefined) insertLink.run(source.rowid, target, "");
		}
	}
}

function indexSummary(db: DatabaseSync, path: string): IndexSummary {
	const counts = db.prepare(`
		SELECT r.repo_name, r.repo_quid, count(DISTINCT d.rowid) AS docs, count(l.target_rowid) AS links
		FROM repos r LEFT JOIN docs d ON d.repo_quid = r.repo_quid
		LEFT JOIN links l ON l.source_rowid = d.rowid
		GROUP BY r.repo_quid ORDER BY r.ordinal
	`).all() as unknown as { repo_name: string; repo_quid: string; docs: number; links: number }[];
	return { path, repos: counts.map((row) => ({ name: row.repo_name, quid: row.repo_quid, docs: Number(row.docs), links: Number(row.links) })) };
}

/**
 * Rebuilds Katy's full-text index from every reached repo.
 *
 * The tables are replaced inside one transaction, never the file: a reader sees the old index or the new, and a failed build leaves the old one. Documents are read with core's KB reader, then inserted in stable repo/path order before links are resolved across the complete set.
 *
 * @param ctx The hero Katy runs in and core's IO context.
 * @param reached The repos to index, when the caller has just docked them.
 * @returns The index path and per-repo document/link counts.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function buildIndex(ctx: Ctx, reached?: ReachedRepos): Promise<IndexSummary> {
	const path = indexPath(ctx);
	const found = reached ?? await findReachedRepos(ctx);
	mkdirSync(dirname(path), { recursive: true });
	const fresh = !existsSync(path);
	const db = openIndex(path);
	let complete = false;
	try {
		db.exec("BEGIN IMMEDIATE");
		schema(db);
		const insertRepo = db.prepare(`
			INSERT INTO repos(repo_quid, repo_name, ordinal, directory, roots_json, repos_directory, kinds_directory)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`);
		const insertDoc = db.prepare(`
			INSERT INTO docs(repo_quid, repo_name, doc_quid, path, kind, name, gist, title, body, front_links_json)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`);
		const insertFile = db.prepare(`
			INSERT INTO files(repo_quid, path, absolute_path, size, mtime_ns, content_hash, doc_rowid)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`);
		const insertFts = db.prepare("INSERT INTO docs_fts(rowid, name, title, gist, body) VALUES (?, ?, ?, ?, ?)");

		for (const [ordinal, repo] of found.reached.entries()) {
			insertRepo.run(
				repo.quid,
				repo.name,
				ordinal,
				repo.directory,
				JSON.stringify(repo.roots),
				repo.reposDirectory ?? null,
				repo.kindsDirectory ?? null,
			);
			for (const absolutePath of documentFiles(repo)) {
				const file = candidate(absolutePath);
				const relativePath = forward(relative(repo.directory, absolutePath));
				let docRowid: number | null = null;
				if (file.doc) {
					const result = insertDoc.run(
						repo.quid, repo.name, file.doc.quid, relativePath, file.doc.kind, file.doc.name,
						file.doc.gist, file.doc.title, file.doc.body, JSON.stringify(file.doc.frontLinks),
					);
					docRowid = Number(result.lastInsertRowid);
					insertFts.run(docRowid, file.doc.name, file.doc.title, file.doc.gist, file.doc.body);
				}
				insertFile.run(repo.quid, relativePath, absolutePath, file.size, file.mtimeNs, file.hash, docRowid);
			}
		}
		recomputeLinks(db);
		db.exec("COMMIT");
		complete = true;
		return indexSummary(db, path);
	} catch (error) {
		try {
			db.exec("ROLLBACK");
		} catch {
			// The schema or transaction may not have opened yet.
		}
		throw error;
	} finally {
		db.close();
		if (!complete && fresh) rmSync(path, { force: true });
	}
}

function builtRefreshSummary(summary: IndexSummary): RefreshSummary {
	return {
		added: summary.repos.reduce((total, repo) => total + repo.docs, 0),
		changed: 0,
		removed: 0,
		unchanged: 0,
	};
}

function rememberedRepos(db: DatabaseSync): RememberedRepo[] {
	const rows = db.prepare(`
		SELECT repo_quid, repo_name, directory, roots_json, repos_directory, kinds_directory
		FROM repos ORDER BY ordinal
	`).all() as unknown as {
		repo_quid: string;
		repo_name: string;
		directory: string;
		roots_json: string;
		repos_directory: string | null;
		kinds_directory: string | null;
	}[];
	return rows.map((row) => {
		const roots = JSON.parse(row.roots_json) as { directory?: unknown }[];
		const directories = [
			...roots.flatMap((root) => typeof root.directory === "string" ? [root.directory] : []),
			...(row.repos_directory ? [row.repos_directory] : []),
			...(row.kinds_directory ? [row.kinds_directory] : []),
		];
		return { quid: row.repo_quid, name: row.repo_name, directory: row.directory, directories: [...new Set(directories)] };
	});
}

/**
 * Refreshes an existing Katy index from its remembered repo directories.
 *
 * Existing caches are scanned without repo discovery or docking. Size and nanosecond mtime avoid reading unchanged files; SHA-256 settles metadata-only changes. Any document change rebuilds all link edges from stored document data so links from unchanged documents remain exact.
 * A missing or obsolete cache is replaced through the full build path.
 *
 * @param ctx The hero whose cache to refresh.
 * @returns Counts of indexed documents added, changed, removed and unchanged.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function refreshIndex(ctx: Ctx): Promise<RefreshSummary> {
	const summary = await refreshIndexFiles(ctx);
	writeFileSync(refreshedAtPath(ctx), new Date().toISOString());
	return summary;
}

async function refreshIndexFiles(ctx: Ctx): Promise<RefreshSummary> {
	const path = indexPath(ctx);
	if (!existsSync(path)) return builtRefreshSummary(await buildIndex(ctx));

	const db = openIndex(path);
	try {
		if (schemaVersion(db) !== SCHEMA_VERSION) {
			db.close();
			return builtRefreshSummary(await buildIndex(ctx));
		}
		// One writer at a time reads the old state and changes it; readers are not held up by it.
		db.exec("BEGIN IMMEDIATE");
		const repos = rememberedRepos(db);
		const oldFiles = db.prepare(`
			SELECT rowid, repo_quid, path, absolute_path, size, mtime_ns, content_hash, doc_rowid
			FROM files ORDER BY repo_quid, path
		`).all() as unknown as FileRow[];
		const oldByPath = new Map(oldFiles.map((file) => [pathKey(file.repo_quid, file.path), file]));
		const current = new Map<string, { repo: RememberedRepo; path: string; absolutePath: string; size: number; mtimeNs: string }>();
		for (const repo of repos) {
			for (const absolutePath of rememberedDocumentFiles(repo)) {
				const relativePath = forward(relative(repo.directory, absolutePath));
				const metadata = fileMetadata(absolutePath);
				current.set(pathKey(repo.quid, relativePath), { repo, path: relativePath, absolutePath, ...metadata });
			}
		}

		const removedFiles = oldFiles.filter((file) => !current.has(pathKey(file.repo_quid, file.path)));
		const metadataOnly: { old: FileRow; file: Candidate }[] = [];
		const changedFiles: { old: FileRow; file: Candidate; repo: RememberedRepo }[] = [];
		const newFiles: { path: string; file: Candidate; repo: RememberedRepo }[] = [];
		let added = 0;
		let changed = 0;
		let removed = removedFiles.filter((file) => file.doc_rowid !== null).length;
		let unchanged = 0;

		for (const [key, value] of current) {
			const old = oldByPath.get(key);
			if (!old) {
				const file = candidate(value.absolutePath);
				newFiles.push({ path: value.path, file, repo: value.repo });
				if (file.doc) added++;
				continue;
			}
			if (Number(old.size) === value.size && old.mtime_ns === value.mtimeNs) {
				if (old.doc_rowid !== null) unchanged++;
				continue;
			}
			const file = candidate(value.absolutePath);
			if (file.hash === old.content_hash) {
				metadataOnly.push({ old, file });
				if (old.doc_rowid !== null) unchanged++;
				continue;
			}
			changedFiles.push({ old, file, repo: value.repo });
			if (old.doc_rowid !== null && file.doc) changed++;
			else if (old.doc_rowid !== null) removed++;
			else if (file.doc) added++;
		}

		const documentsChanged = added + changed + removed > 0;
		const hasWrites = documentsChanged || metadataOnly.length > 0
			|| newFiles.length > 0 || removedFiles.length > 0 || changedFiles.length > 0;
		if (!hasWrites) {
			db.exec("COMMIT");
			return { added, changed, removed, unchanged };
		}

		try {
			if (documentsChanged) db.exec("DELETE FROM links");
			const deleteFts = db.prepare("DELETE FROM docs_fts WHERE rowid = ?");
			const deleteDoc = db.prepare("DELETE FROM docs WHERE rowid = ?");
			const deleteFile = db.prepare("DELETE FROM files WHERE rowid = ?");
			for (const file of removedFiles) {
				if (file.doc_rowid !== null) {
					deleteFts.run(file.doc_rowid);
					deleteDoc.run(file.doc_rowid);
				}
				deleteFile.run(file.rowid);
			}
			for (const item of changedFiles) {
				if (item.old.doc_rowid !== null && !item.file.doc) {
					deleteFts.run(item.old.doc_rowid);
					deleteDoc.run(item.old.doc_rowid);
				}
			}
			const temporaryQuid = db.prepare("UPDATE docs SET doc_quid = ? WHERE rowid = ?");
			for (const item of changedFiles) {
				if (item.old.doc_rowid !== null && item.file.doc) temporaryQuid.run(`__refresh__${item.old.doc_rowid}`, item.old.doc_rowid);
			}

			const updateFile = db.prepare(`
				UPDATE files SET absolute_path = ?, size = ?, mtime_ns = ?, content_hash = ?, doc_rowid = ? WHERE rowid = ?
			`);
			const updateDoc = db.prepare(`
				UPDATE docs SET repo_name = ?, doc_quid = ?, kind = ?, name = ?, gist = ?, title = ?, body = ?, front_links_json = ?
				WHERE rowid = ?
			`);
			const insertDoc = db.prepare(`
				INSERT INTO docs(repo_quid, repo_name, doc_quid, path, kind, name, gist, title, body, front_links_json)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`);
			const insertFts = db.prepare("INSERT INTO docs_fts(rowid, name, title, gist, body) VALUES (?, ?, ?, ?, ?)");
			const insertFile = db.prepare(`
				INSERT INTO files(repo_quid, path, absolute_path, size, mtime_ns, content_hash, doc_rowid)
				VALUES (?, ?, ?, ?, ?, ?, ?)
			`);
			for (const item of metadataOnly) {
				updateFile.run(item.file.absolutePath, item.file.size, item.file.mtimeNs, item.file.hash, item.old.doc_rowid, item.old.rowid);
			}
			for (const item of changedFiles) {
				let docRowid = item.old.doc_rowid;
				if (item.file.doc && docRowid !== null) {
					const doc = item.file.doc;
					updateDoc.run(item.repo.name, doc.quid, doc.kind, doc.name, doc.gist, doc.title, doc.body, JSON.stringify(doc.frontLinks), docRowid);
					deleteFts.run(docRowid);
					insertFts.run(docRowid, doc.name, doc.title, doc.gist, doc.body);
				} else if (item.file.doc) {
					const doc = item.file.doc;
					const result = insertDoc.run(item.repo.quid, item.repo.name, doc.quid, item.old.path, doc.kind, doc.name, doc.gist, doc.title, doc.body, JSON.stringify(doc.frontLinks));
					docRowid = Number(result.lastInsertRowid);
					insertFts.run(docRowid, doc.name, doc.title, doc.gist, doc.body);
				} else {
					docRowid = null;
				}
				updateFile.run(item.file.absolutePath, item.file.size, item.file.mtimeNs, item.file.hash, docRowid, item.old.rowid);
			}
			for (const item of newFiles) {
				let docRowid: number | null = null;
				if (item.file.doc) {
					const doc = item.file.doc;
					const result = insertDoc.run(item.repo.quid, item.repo.name, doc.quid, item.path, doc.kind, doc.name, doc.gist, doc.title, doc.body, JSON.stringify(doc.frontLinks));
					docRowid = Number(result.lastInsertRowid);
					insertFts.run(docRowid, doc.name, doc.title, doc.gist, doc.body);
				}
				insertFile.run(item.repo.quid, item.path, item.file.absolutePath, item.file.size, item.file.mtimeNs, item.file.hash, docRowid);
			}
			if (documentsChanged) recomputeLinks(db);
			db.exec("COMMIT");
		} catch (error) {
			db.exec("ROLLBACK");
			throw error;
		}
		return { added, changed, removed, unchanged };
	} catch (error) {
		try {
			db.exec("ROLLBACK");
		} catch {
			// The transaction already ended.
		}
		throw error;
	} finally {
		try {
			db.close();
		} catch {
			// A schema rebuild closes the old database before awaiting the full build.
		}
	}
}

function queryTokens(query: string): string[] {
	const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
	const unique = [...new Set(words)];
	const useful = unique.filter((word) => word.length > 1 && !STOP_WORDS.has(word));
	return useful.length ? useful : unique;
}

function ftsQuery(query: string): string {
	return queryTokens(query).map((word) => `"${word}"*`).join(" OR ");
}

function compact(value: string): string {
	return value.replace(/\s+/g, " ").trim().slice(0, 360);
}

function asDocument(row: DocumentRow): LinkDocument {
	return {
		repo: row.repo_name,
		repoQuid: row.repo_quid,
		quid: row.doc_quid,
		path: row.path,
		kind: row.kind,
		name: row.name,
		gist: row.gist,
		title: row.title,
	};
}

async function ensureIndex(ctx: Ctx, refresh: boolean): Promise<string> {
	const path = indexPath(ctx);
	if (refresh || !existsSync(path)) await refreshIndex(ctx);
	else {
		const db = openIndex(path);
		let current = false;
		try {
			current = schemaVersion(db) === SCHEMA_VERSION;
		} finally {
			db.close();
		}
		if (!current) await refreshIndex(ctx);
	}
	return path;
}

export type IndexedRepo = { name: string; quid: string; directory: string; docs: number };

const refreshedAtPath = (ctx: Ctx) => join(dirname(indexPath(ctx)), "refreshed-at");

/** When the index was last refreshed, even by a refresh that changed nothing; undefined before the first, or while another process is writing the stamp. */
export function indexRefreshedAt(ctx: Ctx): Date | undefined {
	const path = refreshedAtPath(ctx);
	const at = existsSync(path) ? new Date(readFileSync(path, "utf8")) : undefined;
	return at && !Number.isNaN(at.getTime()) ? at : undefined;
}

/** The repos the index was last built from, in the form findReachedRepos gives them; undefined when there is no index of this schema. */
export function indexedReachedRepos(ctx: Ctx): ReachedRepo[] | undefined {
	const path = indexPath(ctx);
	if (!existsSync(path)) return undefined;
	const db = openIndex(path);
	try {
		if (schemaVersion(db) !== SCHEMA_VERSION) return undefined;
		const rows = db.prepare("SELECT repo_quid, repo_name, directory, roots_json, repos_directory, kinds_directory FROM repos ORDER BY ordinal").all() as unknown as {
			repo_quid: string;
			repo_name: string;
			directory: string;
			roots_json: string;
			repos_directory: string | null;
			kinds_directory: string | null;
		}[];
		return rows.map((row) => ({
			name: row.repo_name,
			quid: row.repo_quid,
			directory: row.directory,
			roots: JSON.parse(row.roots_json) as ReachedRepo["roots"],
			...(row.repos_directory ? { reposDirectory: row.repos_directory } : {}),
			...(row.kinds_directory ? { kindsDirectory: row.kinds_directory } : {}),
		}));
	} finally {
		db.close();
	}
}

/**
 * Lists the repos the index holds with their directories and document counts.
 *
 * @param ctx The hero whose cache to use; a missing index is built first.
 * @param options Set refresh false only when the caller has just refreshed this index.
 * @returns Indexed repos in index order.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function indexedRepos(ctx: Ctx, options: IndexReadOptions = {}): Promise<IndexedRepo[]> {
	const path = await ensureIndex(ctx, options.refresh !== false);
	const db = openIndex(path);
	try {
		const rows = db.prepare(`
			SELECT r.repo_name, r.repo_quid, r.directory, (SELECT count(*) FROM docs d WHERE d.repo_quid = r.repo_quid) AS docs
			FROM repos r ORDER BY r.ordinal
		`).all() as unknown as { repo_name: string; repo_quid: string; directory: string; docs: number }[];
		return rows.map((row) => ({ name: row.repo_name, quid: row.repo_quid, directory: row.directory, docs: Number(row.docs) }));
	} finally {
		db.close();
	}
}

/**
 * Finds every indexed document with a quid; a quid can be held by more than one repo.
 *
 * @param ctx The hero whose cache to use; a missing index is built first.
 * @param quid The document's quid.
 * @param options Set refresh false only when the caller has just refreshed this index.
 * @returns The documents in repo and path order.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function findIndexedDocs(ctx: Ctx, quid: string, options: IndexReadOptions = {}): Promise<LinkDocument[]> {
	const path = await ensureIndex(ctx, options.refresh !== false);
	const db = openIndex(path);
	try {
		const rows = db.prepare(`
			SELECT repo_name, repo_quid, doc_quid, path, kind, name, gist, title FROM docs
			WHERE doc_quid = ? ORDER BY repo_name, path
		`).all(quid) as unknown as DocumentRow[];
		return rows.map(asDocument);
	} finally {
		db.close();
	}
}

/**
 * Searches Katy's index and returns one ranked result per document.
 *
 * @param ctx The hero whose cache to use; a missing index is built first.
 * @param query Plain words from a person.
 * @param options An optional repo name or quid, result limit, and refresh flag. Refresh defaults to true.
 * @returns Ranked plain document objects.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function searchIndex(ctx: Ctx, query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
	if (!query.trim()) throw new Error("query must not be empty");
	const path = await ensureIndex(ctx, options.refresh !== false);
	const match = ftsQuery(query);
	if (!match) return [];
	const db = openIndex(path);
	try {
		const repo = options.repo?.trim() ?? "";
		const limit = Math.max(1, Math.min(Math.trunc(options.limit ?? 8) || 8, 100));
		const rows = db.prepare(`
			SELECT d.repo_name, d.repo_quid, d.doc_quid, d.path, d.kind, d.name, d.gist, d.title,
				snippet(docs_fts, -1, '[', ']', ' … ', 32) AS excerpt
			FROM docs_fts JOIN docs d ON d.rowid = docs_fts.rowid
			WHERE docs_fts MATCH ?
				AND (? = '' OR lower(d.repo_name) = lower(?) OR lower(d.repo_quid) = lower(?))
			ORDER BY bm25(docs_fts, 12.0, 9.0, 7.0, 1.0), d.repo_name, d.path
			LIMIT ?
		`).all(match, repo, repo, repo, limit) as unknown as SearchRow[];
		return rows.map((row) => ({ ...asDocument(row), excerpt: compact(row.excerpt || row.gist || row.title) }));
	} finally {
		db.close();
	}
}

/**
 * Reads the resolved outgoing and incoming link edges of an indexed document.
 *
 * @param ctx The hero whose cache to use; a missing index is built first.
 * @param docQuid The indexed document's quid.
 * @param repoQuid An optional repo quid when callers want to disambiguate malformed data that reused a doc quid.
 * @param options Set refresh false only when the caller has just refreshed this index.
 * @returns The document and both directions of its stored graph edges.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function readLinkEdges(ctx: Ctx, docQuid: string, repoQuid = "", options: IndexReadOptions = {}): Promise<LinkEdges> {
	const path = await ensureIndex(ctx, options.refresh !== false);
	const db = openIndex(path);
	try {
		const doc = db.prepare(`
			SELECT repo_name, repo_quid, doc_quid, path, kind, name, gist, title FROM docs
			WHERE doc_quid = ? AND (? = '' OR repo_quid = ?) ORDER BY repo_name, path LIMIT 1
		`).get(docQuid, repoQuid, repoQuid) as unknown as DocumentRow | undefined;
		if (!doc) throw new Error(`no indexed doc ${docQuid}${repoQuid ? ` in repo ${repoQuid}` : ""}`);
		const outgoing = db.prepare(`
			SELECT d.repo_name, d.repo_quid, d.doc_quid, d.path, d.kind, d.name, d.gist, d.title, l.rel
			FROM links l JOIN docs s ON s.rowid = l.source_rowid JOIN docs d ON d.rowid = l.target_rowid
			WHERE s.repo_quid = ? AND s.doc_quid = ? ORDER BY l.rel, d.repo_name, d.path
		`).all(doc.repo_quid, doc.doc_quid) as unknown as (DocumentRow & { rel: string })[];
		const incoming = db.prepare(`
			SELECT d.repo_name, d.repo_quid, d.doc_quid, d.path, d.kind, d.name, d.gist, d.title, l.rel
			FROM links l JOIN docs t ON t.rowid = l.target_rowid JOIN docs d ON d.rowid = l.source_rowid
			WHERE t.repo_quid = ? AND t.doc_quid = ? ORDER BY l.rel, d.repo_name, d.path
		`).all(doc.repo_quid, doc.doc_quid) as unknown as (DocumentRow & { rel: string })[];
		return {
			doc: asDocument(doc),
			outgoing: outgoing.map((row) => ({ ...asDocument(row), rel: row.rel })),
			incoming: incoming.map((row) => ({ ...asDocument(row), rel: row.rel })),
		};
	} finally {
		db.close();
	}
}

export function indexLines(summary: IndexSummary): string[] {
	return summary.repos.flatMap((repo) => [`repo ${repo.name}`, `  quid ${repo.quid}`, `  docs ${repo.docs}`, `  links ${repo.links}`]);
}

/**
 * Builds Katy's disposable search index
 *
 * Removes any prior index, indexes every document in every reached repo, resolves stored links, and prints stable per-repo totals.
 *
 * @param args What the usage matched: nothing to bind.
 * @param ctx Where it runs, and how it reads and prints.
 * @returns Nothing; it throws to fail.
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 */
export async function i8e9b8ed7bb20515aad7cbbe70544e1a7(args: Args, ctx: Ctx): Promise<void> {
	void args;
	for (const line of indexLines(await buildIndex(ctx))) ctx.out(line);
}
