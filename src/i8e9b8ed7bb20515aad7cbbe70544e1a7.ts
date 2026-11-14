import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	heroOf,
	i01a1335482f876d6808aec457f512e80 as readKbDoc,
	userDir,
	type Args,
	type Ctx,
} from "nosedive-core";
import { findReachedRepos, type ReachedRepo } from "./id6650520aeb8502795ba88127efcdab1.ts";

const STOP_WORDS = new Set([
	"a", "an", "and", "are", "as", "at", "be", "by", "did", "do", "does", "for", "from", "has", "have", "how", "i", "in", "is", "it", "me", "my", "of", "on", "or", "our", "the", "this", "to", "was", "we", "what", "when", "where", "which", "who", "why", "with",
]);
const QUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

export type IndexRepoSummary = { name: string; quid: string; docs: number; links: number };
export type IndexSummary = { path: string; repos: IndexRepoSummary[] };
export type SearchOptions = { repo?: string; limit?: number };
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
	fm: Record<string, unknown>;
	body: string;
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

function schema(db: DatabaseSync): void {
	db.exec(`
		PRAGMA foreign_keys = ON;
		CREATE TABLE repos (
			repo_quid TEXT PRIMARY KEY,
			repo_name TEXT NOT NULL,
			ordinal INTEGER NOT NULL UNIQUE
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
			UNIQUE(repo_quid, doc_quid),
			UNIQUE(repo_quid, path)
		);
		CREATE VIRTUAL TABLE docs_fts USING fts5(
			name, title, gist, body,
			tokenize = 'porter unicode61 remove_diacritics 2'
		);
		CREATE TABLE links (
			source_rowid INTEGER NOT NULL REFERENCES docs(rowid),
			target_rowid INTEGER NOT NULL REFERENCES docs(rowid),
			rel TEXT NOT NULL,
			PRIMARY KEY(source_rowid, target_rowid, rel)
		);
		CREATE INDEX links_target ON links(target_rowid);
	`);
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

/**
 * Rebuilds Katy's full-text index from every reached repo.
 *
 * The old cache is removed first. Documents are read with core's KB reader, then inserted in stable repo/path order before links are resolved across the complete set.
 *
 * @param ctx The hero Katy runs in and core's IO context.
 * @returns The index path and per-repo document/link counts.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function buildIndex(ctx: Ctx): Promise<IndexSummary> {
	const path = indexPath(ctx);
	const found = await findReachedRepos(ctx);
	mkdirSync(dirname(path), { recursive: true });
	rmSync(path, { force: true });
	const db = new DatabaseSync(path);
	let complete = false;
	try {
		schema(db);
		db.exec("BEGIN IMMEDIATE");
		const insertRepo = db.prepare("INSERT INTO repos(repo_quid, repo_name, ordinal) VALUES (?, ?, ?)");
		const insertDoc = db.prepare("INSERT INTO docs(repo_quid, repo_name, doc_quid, path, kind, name, gist, title, body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
		const insertFts = db.prepare("INSERT INTO docs_fts(rowid, name, title, gist, body) VALUES (?, ?, ?, ?, ?)");
		const sources: IndexedSource[] = [];
		const byPath = new Map<string, number>();
		const byQuid = new Map<string, number>();
		const byAbsolute = new Map<string, number>();

		for (const [ordinal, repo] of found.reached.entries()) {
			insertRepo.run(repo.quid, repo.name, ordinal);
			for (const absolutePath of documentFiles(repo)) {
				const raw = readFileSync(absolutePath, "utf8");
				let doc;
				try {
					doc = readKbDoc(raw, absolutePath);
				} catch {
					continue;
				}
				const quid = text(doc.fm.id);
				if (!quid) continue;
				const relativePath = forward(relative(repo.directory, absolutePath));
				const kind = text(doc.fm.kind);
				const name = text(doc.fm.name);
				const gist = text(doc.fm.gist);
				const title = titleOf(doc.body, name);
				const result = insertDoc.run(repo.quid, repo.name, quid, relativePath, kind, name, gist, title, doc.body);
				const rowid = Number(result.lastInsertRowid);
				insertFts.run(rowid, name, title, gist, doc.body);
				sources.push({ rowid, repoQuid: repo.quid, path: relativePath, absolutePath, fm: doc.fm, body: doc.body });
				byPath.set(pathKey(repo.quid, relativePath), rowid);
				byQuid.set(pathKey(repo.quid, quid), rowid);
				byAbsolute.set(absoluteKey(absolutePath), rowid);
			}
		}

		const repos = new Set(found.reached.map((repo) => repo.quid));
		const insertLink = db.prepare("INSERT OR IGNORE INTO links(source_rowid, target_rowid, rel) VALUES (?, ?, ?)");
		for (const source of sources) {
			for (const link of frontMatterLinks(source.fm)) {
				const target = frontMatterTarget(source, link.target, repos, byPath, byQuid);
				if (target !== undefined) insertLink.run(source.rowid, target, link.rel);
			}
			for (const link of markdownLinks(source.body)) {
				const target = bodyTarget(source, link, byAbsolute);
				if (target !== undefined) insertLink.run(source.rowid, target, "");
			}
		}
		db.exec("COMMIT");
		complete = true;

		const counts = db.prepare(`
			SELECT r.repo_name, r.repo_quid, count(DISTINCT d.rowid) AS docs, count(l.target_rowid) AS links
			FROM repos r LEFT JOIN docs d ON d.repo_quid = r.repo_quid
			LEFT JOIN links l ON l.source_rowid = d.rowid
			GROUP BY r.repo_quid ORDER BY r.ordinal
		`).all() as unknown as { repo_name: string; repo_quid: string; docs: number; links: number }[];
		return { path, repos: counts.map((row) => ({ name: row.repo_name, quid: row.repo_quid, docs: Number(row.docs), links: Number(row.links) })) };
	} catch (error) {
		try {
			db.exec("ROLLBACK");
		} catch {
			// The schema or transaction may not have opened yet.
		}
		throw error;
	} finally {
		db.close();
		if (!complete) rmSync(path, { force: true });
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

async function ensureIndex(ctx: Ctx): Promise<string> {
	const path = indexPath(ctx);
	if (!existsSync(path)) await buildIndex(ctx);
	return path;
}

/**
 * Searches Katy's index and returns one ranked result per document.
 *
 * @param ctx The hero whose cache to use; a missing index is built first.
 * @param query Plain words from a person.
 * @param options An optional repo name or quid and a result limit.
 * @returns Ranked plain document objects.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function searchIndex(ctx: Ctx, query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
	if (!query.trim()) throw new Error("query must not be empty");
	const match = ftsQuery(query);
	if (!match) return [];
	const path = await ensureIndex(ctx);
	const db = new DatabaseSync(path);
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
 * @returns The document and both directions of its stored graph edges.
 * @see kb/01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md
 */
export async function readLinkEdges(ctx: Ctx, docQuid: string, repoQuid = ""): Promise<LinkEdges> {
	const path = await ensureIndex(ctx);
	const db = new DatabaseSync(path);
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
