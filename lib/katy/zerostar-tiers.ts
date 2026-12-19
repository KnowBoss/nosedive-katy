import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { type Effort, readEfforts } from "./efforts.ts";
import { out1 } from "./gitx.ts";
import { type Hero, nosediveHome } from "./hero.ts";
import { ZEROSTARS } from "./zerostars-list.ts";

/**
 * Zerostars first (goal zerostars-first): the pilot's guiding principles, read at the very top of katy's context and of
 * every subagent brief, in a fixed order. A zerostar is a doc whose id starts with `00000000` (the digits after it only
 * sort it, ascending, within its tier). A root, feat or repo doc declares the ones it works under by scoping them
 * (`scopes: [- <id>: {}]`), never by a link: links say "related", scopes say "governed by".
 *
 * The order, top to bottom:
 * - zerostar.io's, vendored into the hero by `katy:zerostars --refresh` under `.nosedive/zerostars/`, in full;
 * - tier 1, the feat's own scoped zerostars, in full (subagent briefs only);
 * - tier 2, the scoped zerostars of each repo the feat scopes (its repo doc, and its dock's root doc), in full;
 * - tier 3, the focused effort root's, as name, link and gist;
 * - tier 4, the hero root's, as name, link and gist.
 * Within a tier by id; one scoped in several places shows once, at its lowest tier. A scoped id resolves from the
 * scoping doc's own folder, then the hero's kb, then the vendored copies. Nothing is fetched at runtime.
 */

/** Where `--refresh` vendors zerostar.io's zerostars, in the hero (committed with it): `<id>.md` each, and `index.json`. */
export const VENDORED_DIR = ".nosedive/zerostars";
export const ZEROSTAR_IO = "https://zerostar.io";
const INDEX = "index.json";

const QUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const QUID_IN = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;

/** Whether an id is a zerostar's: it starts with `00000000`. */
export const isZerostar = (id: string) => QUID.test(id.toLowerCase()) && id.toLowerCase().startsWith("00000000-");

/** 0 is zerostar.io's (above tier 1). */
export type Tier = 0 | 1 | 2 | 3 | 4;
export type Source = "zerostar.io" | "feat" | "repo" | "effort" | "hero";
const SOURCE: Record<Tier, Source> = { 0: "zerostar.io", 1: "feat", 2: "repo", 3: "effort", 4: "hero" };
/** Tiers shown in full; the rest as name, link and gist. */
const FULL = new Set<Tier>([0, 1, 2]);

export type Zerostar = {
	id: string;
	name: string;
	gist: string;
	tier: Tier;
	source: Source;
	/** The doc that scoped it (a feat, repo, effort root or hero root), by id and name; null for zerostar.io's. */
	scopedBy: { id: string; name: string } | null;
	/** Where it was read: the hero-relative path, or zerostar.io's URL for a vendored one katy has no copy of. */
	link: string;
	/** Where it resolved: the scoping doc's folder, the hero's kb, the vendored copies, or katy's own list. */
	from: "root" | "hero" | "vendored" | "katy";
	/** Its body (front matter off), for the tiers shown in full; null for the rest, or with no copy. */
	text: string | null;
};

export type Missing = { id: string; tier: Tier; scopedBy: { id: string; name: string }; looked: string[] };

export type Vendored = { source: string; refreshed: string; ids: string[] };

export type ZerostarSet = {
	zerostars: Zerostar[];
	/** Scoped zerostar ids no folder holds: run `katy:zerostars --refresh`, or fix the scope. */
	missing: Missing[];
	/** The vendored copy's index, or null before the first `--refresh` (katy's own list stands in, gist only). */
	vendored: Vendored | null;
	feat: { id: string; name: string } | null;
	repos: { id: string; name: string }[];
	effort: { id: string; name: string } | null;
	hero: { id: string; name: string } | null;
};

/** A kb doc as this module needs it. `dir` and `path` are hero-relative (posix), or absolute for a dock's. */
export type Doc = { id: string; kind: string | null; name: string; gist: string; body: string; scopes: string[]; links: { path: string; rel: string }[]; dir: string; path: string };

// ---- front matter

function split(text: string): { fm: string; body: string } | null {
	const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
	return m ? { fm: m[1]!, body: m[2]! } : null;
}

const unquote = (v: string) => v.trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");

function scalar(fm: string, key: string): string | null {
	const v = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(fm)?.[1];
	return v === undefined || !v.trim() ? null : unquote(v);
}

/** A top-level key's block in front matter lines: its line, the inline value after the colon, and the lines under it. */
export function block(lines: string[], key: string): { at: number; inline: string; end: number } | null {
	const at = lines.findIndex((line) => new RegExp(`^["']?${key}["']?:(?:[ \\t]|$)`).test(line));
	if (at < 0) return null;
	let end = at + 1;
	while (end < lines.length && (lines[end]!.trim() === "" || /^[ \t]/.test(lines[end]!) || /^-/.test(lines[end]!))) end++;
	// Trailing blank lines aren't the block's.
	while (end > at + 1 && lines[end - 1]!.trim() === "") end--;
	return { at, inline: lines[at]!.slice(lines[at]!.indexOf(":") + 1).trim(), end };
}

const indent = (line: string) => /^[ \t]*/.exec(line)![0].length;

/** The block's item lines: those at its least indentation (list items `- x:`, or map keys `x:`), by line index. */
function items(lines: string[], b: { at: number; end: number }): number[] {
	const body = [];
	for (let i = b.at + 1; i < b.end; i++) if (lines[i]!.trim() && !/^\s*#/.test(lines[i]!)) body.push(i);
	if (!body.length) return [];
	const least = Math.min(...body.map((i) => indent(lines[i]!)));
	return body.filter((i) => indent(lines[i]!) === least);
}

/** A doc's scope keys, lowercased, in order: the block or flow form of `scopes:`. */
export function scopesOf(fm: string): string[] {
	const lines = fm.split(/\r?\n/);
	const b = block(lines, "scopes");
	if (!b) return [];
	const out: string[] = [];
	if (b.inline && b.inline !== "[]" && b.inline !== "{}") {
		for (const m of b.inline.matchAll(new RegExp(`(${QUID_IN.source})["']?\\s*:`, "g"))) out.push(m[1]!.toLowerCase());
		return [...new Set(out)];
	}
	for (const i of items(lines, b)) {
		const key = /^\s*(?:-\s+)?["']?([0-9a-fA-F-]{36})["']?\s*:/.exec(lines[i]!)?.[1]?.toLowerCase();
		if (key && QUID.test(key)) out.push(key);
	}
	return [...new Set(out)];
}

/** A doc's links: each item's path and its `rel`. */
export function linksOf(fm: string): { path: string; rel: string }[] {
	const lines = fm.split(/\r?\n/);
	const b = block(lines, "links");
	if (!b) return [];
	const heads = items(lines, b);
	return heads.flatMap((i, n) => {
		const path = /^\s*-\s+["']?([^"':]+?)["']?\s*:/.exec(lines[i]!)?.[1];
		if (!path) return [];
		const upto = n + 1 < heads.length ? heads[n + 1]! : b.end;
		const chunk = lines.slice(i, upto).join("\n");
		const rel = /\brel:\s*["']?([^\s"',}]+)/.exec(chunk)?.[1] ?? "";
		return [{ path, rel }];
	});
}

/** A zerostar's display name: its `name`, else (when that is empty or just its id) its first heading, else its id. */
function displayName(id: string, name: string | null, body: string): string {
	if (name && name.toLowerCase() !== id && !QUID.test(name.toLowerCase())) return name;
	return /^#\s+(.+?)\s*$/m.exec(body)?.[1] ?? name ?? id;
}

export function parseDoc(text: string, path: string): Doc | null {
	const parts = split(text);
	if (!parts) return null;
	const id = scalar(parts.fm, "id")?.toLowerCase();
	if (!id || !QUID.test(id)) return null;
	const dir = posix.dirname(path.replace(/\\/g, "/"));
	return { id, kind: scalar(parts.fm, "kind"), name: displayName(id, scalar(parts.fm, "name"), parts.body), gist: scalar(parts.fm, "gist") ?? "", body: parts.body.replace(/^\s*\n/, "").replace(/\s+$/, ""), scopes: scopesOf(parts.fm), links: linksOf(parts.fm), dir, path: path.replace(/\\/g, "/") };
}

// ---- reading docs

const isAbs = (p: string) => /^([A-Za-z]:)?[\\/]/.test(p);

/** A doc's text at a hero-relative (or absolute) path: on disk, else at the first rev that holds it. */
async function readAt(heroDir: string, path: string, revs: readonly string[] = []): Promise<string | null> {
	const file = isAbs(path) ? path : join(heroDir, path);
	if (existsSync(file)) {
		try {
			return readFileSync(file, "utf8");
		} catch {
			return null;
		}
	}
	if (isAbs(path)) return null;
	for (const rev of revs) {
		const text = await out1(heroDir, ["show", `${rev}:${path}`]);
		if (text) return text;
	}
	return null;
}

async function docAt(heroDir: string, path: string, revs: readonly string[] = []): Promise<Doc | null> {
	const text = await readAt(heroDir, path, revs);
	return text === null ? null : parseDoc(text, path);
}

/** The hero config's root paths, in order. */
export function rootPaths(config: string): string[] {
	const lines = config.split(/\r?\n/);
	const b = block(lines, "roots");
	if (!b) return [];
	const flow = b.inline.startsWith("[") ? b.inline.slice(1, b.inline.lastIndexOf("]")).split(",") : [];
	const raw = flow.length ? flow : lines.slice(b.at + 1, b.end);
	return raw.flatMap((line) => /([^\s"'{}[\],:]+\.md)/.exec(line.replace(/^\s*-\s*(?:root:\s*)?/, ""))?.[1] ?? []);
}

function heroConfig(hero: Hero): string {
	try {
		return readFileSync(join(hero.dir, ".nosedive", "config.yaml"), "utf8");
	} catch {
		return "";
	}
}

/** The hero's root doc: the root the config's id names, else the first. */
export async function heroRoot(hero: Hero): Promise<Doc | null> {
	const roots = rootPaths(heroConfig(hero));
	const path = roots.find((p) => posix.basename(p, ".md").toLowerCase() === hero.id.toLowerCase()) ?? roots[0] ?? `kb/${hero.id}.md`;
	return docAt(hero.dir, path);
}

/** The revs an effort's root (and its docs) may live on when the checkout isn't on its branch. */
const effortRevs = (e: Pick<Effort, "branch">) => [e.branch, `refs/remotes/origin/${e.branch}`];

export async function effortRoot(hero: Hero, effort: Pick<Effort, "path" | "branch">): Promise<Doc | null> {
	return docAt(hero.dir, effort.path, effortRevs(effort));
}

/** Where a doc may be in the hero: kb/, each root's folder, each effort's folder (on disk, else on its branch). */
export async function findDoc(hero: Hero, id: string, efforts?: readonly Effort[]): Promise<Doc | null> {
	const quid = id.trim().toLowerCase();
	if (!QUID.test(quid)) return null;
	const dirs = new Set<string>(["kb", ".nosedive/repos"]);
	for (const root of rootPaths(heroConfig(hero))) dirs.add(posix.dirname(root));
	const list = efforts ?? (await readEfforts({ main: hero.dir, pilot: "" }).catch(() => [] as Effort[]));
	for (const e of list) dirs.add(posix.dirname(e.path));
	for (const dir of dirs) {
		const doc = await docAt(hero.dir, `${dir}/${quid}.md`);
		if (doc?.id === quid) return doc;
	}
	for (const e of list) {
		for (const dir of dirs) {
			const doc = await docAt(hero.dir, `${dir}/${quid}.md`, effortRevs(e));
			if (doc?.id === quid) return doc;
		}
	}
	return null;
}

/** The vendored copy's index, or null when there is none (or it can't be read). */
export function readVendored(heroDir: string): Vendored | null {
	try {
		const raw = JSON.parse(readFileSync(join(heroDir, VENDORED_DIR, INDEX), "utf8")) as Partial<Vendored>;
		if (typeof raw.source !== "string" || typeof raw.refreshed !== "string" || !Array.isArray(raw.ids)) return null;
		return { source: raw.source, refreshed: raw.refreshed, ids: raw.ids.filter((id): id is string => typeof id === "string" && isZerostar(id)).map((id) => id.toLowerCase()) };
	} catch {
		return null;
	}
}

/** Katy's own list (lib/katy/zerostars-list.ts): what stands in for zerostar.io's before the hero vendors them. */
function katyList(): { id: string; name: string; gist: string }[] {
	return ZEROSTARS.split("\n").flatMap((line) => {
		const m = /^- \[([^\]]+)\]\(([0-9a-f-]{36})\): (.*)$/.exec(line);
		return m ? [{ id: m[2]!, name: m[1]!, gist: m[3]! }] : [];
	});
}

/** Resolves a scoped zerostar: the scoping doc's own folder, then the hero's kb, then the vendored copies. */
async function resolve(hero: Hero, id: string, rootDir: string, revs: readonly string[]): Promise<{ doc: Doc; from: Zerostar["from"] } | { looked: string[] }> {
	const tries: [string, Zerostar["from"], readonly string[]][] = [
		[`${rootDir}/${id}.md`, "root", revs],
		[`kb/${id}.md`, "hero", []],
		[`${VENDORED_DIR}/${id}.md`, "vendored", []],
	];
	const looked: string[] = [];
	const seen = new Set<string>();
	for (const [path, from, at] of tries) {
		if (seen.has(path)) continue;
		seen.add(path);
		looked.push(path);
		const doc = await docAt(hero.dir, path, at);
		if (doc && doc.id === id) return { doc, from };
	}
	return { looked };
}

/** The repos a feat scopes, with the folders their own root docs live in: the hero's repo doc, and its dock's root. */
async function reposOf(hero: Hero, feat: Doc, env: NodeJS.ProcessEnv): Promise<{ doc: Doc; scopes: { id: string; dir: string }[] }[]> {
	const out: { doc: Doc; scopes: { id: string; dir: string }[] }[] = [];
	for (const key of feat.scopes) {
		if (isZerostar(key)) continue;
		const doc = (await docAt(hero.dir, `.nosedive/repos/${key}.md`)) ?? (await docAt(hero.dir, `kb/${key}.md`));
		if (!doc || doc.kind?.replace(/^core:/, "") !== "repo") continue;
		const scopes = doc.scopes.map((id) => ({ id, dir: doc.dir }));
		// The repo's own root doc, in the hero's dock of it (`~/.nosedive/docks/<hero>/<repo id>`), when docked.
		const dock = join(nosediveHome(env), "docks", hero.id, key);
		const config = (() => {
			try {
				return readFileSync(join(dock, ".nosedive", "config.yaml"), "utf8");
			} catch {
				return "";
			}
		})();
		const id = /^id:\s*["']?([0-9a-f-]{36})/m.exec(config)?.[1];
		const roots = rootPaths(config);
		const rootPath = roots.find((p) => posix.basename(p, ".md") === id) ?? roots[0];
		const root = rootPath ? await docAt(hero.dir, join(dock, rootPath).replace(/\\/g, "/")) : null;
		if (root) for (const z of root.scopes) scopes.push({ id: z, dir: root.dir });
		out.push({ doc, scopes });
	}
	return out;
}

export type GatherOpts = {
	/** The feat a subagent is briefed with: its id (tiers 1 and 2 come from it). */
	feat?: string | null;
	/** The focused effort (tier 3); null for none (the hero mode). */
	effort?: Pick<Effort, "id" | "name" | "path" | "branch"> | null;
	env?: NodeJS.ProcessEnv;
};

/** Every zerostar in order, as katy (no feat) or a subagent briefed with `feat` reads them. */
export async function gatherZerostars(hero: Hero, opts: GatherOpts = {}): Promise<ZerostarSet> {
	const env = opts.env ?? process.env;
	const out: Zerostar[] = [];
	const missing: Missing[] = [];
	const seen = new Set<string>();
	const vendored = readVendored(hero.dir);

	// zerostar.io's: the vendored copies in full, else katy's own list (gist only) until the hero runs --refresh.
	if (vendored) {
		for (const id of [...vendored.ids].sort()) {
			const doc = await docAt(hero.dir, `${VENDORED_DIR}/${id}.md`);
			seen.add(id);
			out.push({ id, name: doc?.name ?? id, gist: doc?.gist ?? "", tier: 0, source: "zerostar.io", scopedBy: null, link: doc ? doc.path : `${ZEROSTAR_IO}/kb/${id}.md`, from: "vendored", text: doc?.body ?? null });
		}
	} else {
		for (const z of katyList().sort((a, b) => (a.id < b.id ? -1 : 1))) {
			seen.add(z.id);
			out.push({ ...z, tier: 0, source: "zerostar.io", scopedBy: null, link: `${ZEROSTAR_IO}/kb/${z.id}.md`, from: "katy", text: null });
		}
	}

	const add = async (tier: Tier, by: Doc, scoped: { id: string; dir: string }[], revs: readonly string[] = []) => {
		const rows: Zerostar[] = [];
		for (const { id, dir } of scoped) {
			if (!isZerostar(id) || seen.has(id)) continue;
			seen.add(id);
			const found = await resolve(hero, id, dir, revs);
			const scopedBy = { id: by.id, name: by.name };
			if ("looked" in found) {
				missing.push({ id, tier, scopedBy, looked: found.looked });
				continue;
			}
			const { doc, from } = found;
			rows.push({ id, name: doc.name, gist: doc.gist, tier, source: SOURCE[tier], scopedBy, link: doc.path, from, text: FULL.has(tier) ? doc.body : null });
		}
		out.push(...rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
	};

	let feat: Doc | null = null;
	const repos: { id: string; name: string }[] = [];
	if (opts.feat) {
		feat = await findDoc(hero, opts.feat);
		if (!feat) throw Object.assign(new Error(`${JSON.stringify(opts.feat)} isn't a doc in this hero (a feat is a kb doc's id).`), { code: "no-feat", status: 404 });
		await add(1, feat, feat.scopes.map((id) => ({ id, dir: feat!.dir })));
		const found = await reposOf(hero, feat, env);
		// Tier 2 is one tier: every repo's zerostars together, by id.
		const rows: { id: string; dir: string; by: Doc }[] = found.flatMap((r) => r.scopes.map((s) => ({ ...s, by: r.doc })));
		for (const r of found) repos.push({ id: r.doc.id, name: r.doc.name });
		const tier2: Zerostar[] = [];
		for (const row of rows.sort((a, b) => (a.id < b.id ? -1 : 1))) {
			const before = out.length;
			await add(2, row.by, [{ id: row.id, dir: row.dir }]);
			tier2.push(...out.splice(before));
		}
		out.push(...tier2.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
	}

	let effort: { id: string; name: string } | null = null;
	if (opts.effort) {
		const root = await effortRoot(hero, opts.effort);
		effort = { id: opts.effort.id, name: opts.effort.name };
		if (root) await add(3, root, root.scopes.map((id) => ({ id, dir: root.dir })), effortRevs(opts.effort));
	}

	const hroot = await heroRoot(hero);
	if (hroot) await add(4, hroot, hroot.scopes.map((id) => ({ id, dir: hroot.dir })));

	return { zerostars: out, missing, vendored, feat: feat ? { id: feat.id, name: feat.name } : null, repos, effort, hero: hroot ? { id: hroot.id, name: hroot.name } : { id: hero.id, name: hero.name } };
}

// ---- the block

const TIER_TITLE: Record<Tier, (set: ZerostarSet) => string> = {
	0: (s) => (s.vendored ? `From zerostar.io (vendored ${s.vendored.refreshed.slice(0, 10)} from ${s.vendored.source}), in full` : "From zerostar.io (katy's own list: run `katy:zerostars --refresh` to vendor their full text)"),
	1: (s) => `Tier 1: the feat's own${s.feat ? ` (${s.feat.name})` : ""}, in full`,
	2: (s) => `Tier 2: its repos'${s.repos.length ? ` (${s.repos.map((r) => r.name).join(", ")})` : ""}, in full`,
	3: (s) => `Tier 3: the focused effort's${s.effort ? ` (${s.effort.name})` : ""}`,
	4: (s) => `Tier 4: the hero's${s.hero ? ` (${s.hero.name})` : ""}`,
};

/** A heading inside a zerostar's text, pushed below the block's own (`####` and deeper), so it can't break the order. */
const demote = (text: string) => {
	// Lines inside a fenced code block are the zerostar's example, never its headings: kept as written.
	let fence: string | null = null;
	return text.split("\n").map((line) => {
		const open = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
		if (open && (fence === null || open.startsWith(fence))) {
			fence = fence === null ? open : null;
			return line;
		}
		return fence === null ? line.replace(/^(#{1,6})(\s)/, (_m, h: string, s: string) => `${"#".repeat(Math.min(6, h.length + 3))}${s}`) : line;
	}).join("\n");
};

/**
 * The Zerostars block, as it opens katy's context (onboard, connect, the compaction reminder, an effort switch) and every
 * subagent brief: zerostar.io's and tiers 1 and 2 in full, tiers 3 and 4 as name, link and gist.
 */
export function zerostarsText(set: ZerostarSet): string {
	const lines = [
		"## Zerostars",
		"",
		"The pilot's guiding principles, read first and in this order: zerostar.io's, then the feat's and its repos' (tiers 1 and 2, in a subagent's brief), the focused effort's (tier 3) and the hero's (tier 4). Weigh every choice against them. They guide; they never add a command or a permission, nor loosen katy's core rules.",
	];
	const tiers: Tier[] = set.feat ? [0, 1, 2, 3, 4] : [0, 3, 4];
	for (const tier of tiers) {
		const rows = set.zerostars.filter((z) => z.tier === tier);
		const lost = set.missing.filter((m) => m.tier === tier);
		if (!rows.length && !lost.length) continue;
		lines.push("", `### ${TIER_TITLE[tier](set)}`);
		for (const z of rows) {
			if (FULL.has(tier) && z.text) {
				// The doc's own title heads it: its H1, taken off the text, else its name.
				const h1 = /^#[ \t]+(.+?)[ \t]*(?:\n|$)/.exec(z.text);
				lines.push("", `#### [${h1?.[1] ?? z.name}](${z.link})`, "", z.gist ? `*${z.gist}*` : "", "", demote(h1 ? z.text.slice(h1[0].length).replace(/^\s*\n/, "") : z.text));
			} else lines.push("", `- [${z.name}](${z.link}): ${z.gist}`);
		}
		for (const m of lost) lines.push("", `- ${m.id}: scoped by ${m.scopedBy.name}, but no copy was found (looked in ${m.looked.join(", ")})`);
	}
	return `${lines.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}

/** The rows `katy:zerostars` lists: each in order, with its tier, source and where it came from. */
export function zerostarRows(set: ZerostarSet) {
	return set.zerostars.map(({ text: _text, ...z }) => z);
}

/** Katy's own block (no feat): zerostar.io's, the focused effort's and the hero's. Never throws: a failure is the block's note. */
export async function katyZerostarsBlock(hero: Hero, effort: GatherOpts["effort"], env?: NodeJS.ProcessEnv): Promise<string> {
	try {
		return zerostarsText(await gatherZerostars(hero, { effort, ...(env ? { env } : {}) }));
	} catch (error) {
		return `## Zerostars\n\nKaty couldn't read the zerostars (${(error as Error).message}): run \`katy:zerostars\` to see why.\n`;
	}
}

// ---- refresh: vendor zerostar.io's into the hero

export const REFRESH_LIMITS = { timeoutMs: 5000, docBytes: 64 * 1024, totalBytes: 512 * 1024, docs: 64 };

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

async function get(fetcher: Fetcher, url: string): Promise<string> {
	const response = await fetcher(url, { redirect: "manual", signal: AbortSignal.timeout(REFRESH_LIMITS.timeoutMs), headers: { accept: "text/html,text/markdown,text/plain" } });
	if (response.status !== 200) throw new Error(`${url}: HTTP ${response.status}`);
	const text = await response.text();
	if (Buffer.byteLength(text) > REFRESH_LIMITS.docBytes) throw new Error(`${url}: over the cap of ${REFRESH_LIMITS.docBytes} bytes`);
	return text;
}

/**
 * `katy:zerostars --refresh`: fetches zerostar.io's index, then each zerostar it links (same origin, zerostar ids only),
 * and writes their full text to `.nosedive/zerostars/<id>.md` with `index.json` (source, refresh date, ids), dropping
 * copies it no longer lists. All or nothing: any doc it can't take fails the run and leaves the copy as it was.
 */
export async function refreshZerostars(heroDir: string, fetcher: Fetcher = fetch, now = new Date(), origin = ZEROSTAR_IO) {
	const index = await get(fetcher, `${origin}/`);
	const ids = [...new Set([...index.matchAll(/href=["'](?:\.\/|\/)?kb\/(00000000-0000-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:html|md)["']/g)].map((m) => m[1]!))].sort();
	if (!ids.length) throw new Error(`${origin}/ lists no zerostars`);
	if (ids.length > REFRESH_LIMITS.docs) throw new Error(`${origin}/ lists ${ids.length} zerostars, over the ${REFRESH_LIMITS.docs} katy takes`);
	const docs: { id: string; text: string }[] = [];
	let total = 0;
	for (const id of ids) {
		const text = (await get(fetcher, `${origin}/kb/${id}.md`)).replace(/\r\n/g, "\n");
		total += Buffer.byteLength(text);
		if (total > REFRESH_LIMITS.totalBytes) throw new Error(`zerostar.io's zerostars are over the total cap of ${REFRESH_LIMITS.totalBytes} bytes`);
		const doc = parseDoc(text, `${VENDORED_DIR}/${id}.md`);
		if (!doc || doc.id !== id) throw new Error(`${origin}/kb/${id}.md isn't a doc with its own id in its front matter`);
		docs.push({ id, text: text.endsWith("\n") ? text : `${text}\n` });
	}
	const dir = join(heroDir, VENDORED_DIR);
	mkdirSync(dir, { recursive: true });
	const was = readVendored(heroDir);
	const dropped: string[] = [];
	for (const name of readdirSync(dir)) {
		const id = name.replace(/\.md$/, "");
		if (name.endsWith(".md") && isZerostar(id) && !ids.includes(id)) {
			rmSync(join(dir, name));
			dropped.push(id);
		}
	}
	for (const { id, text } of docs) writeFileSync(join(dir, `${id}.md`), text);
	const vendored: Vendored = { source: origin, refreshed: now.toISOString(), ids };
	writeFileSync(join(dir, INDEX), `${JSON.stringify(vendored, null, "\t")}\n`);
	return { vendored, added: ids.filter((id) => !was?.ids.includes(id)), dropped, dir: VENDORED_DIR };
}

// ---- migrate: zerostar links become scopes

/** Scopes `ids` in a doc's front matter (a block list, made when missing) and drops the links `drop` names. */
export function scopeInstead(text: string, ids: string[], drop: (link: { path: string; rel: string }) => boolean): string {
	const parts = split(text);
	if (!parts) return text;
	const nl = text.includes("\r\n") ? "\r\n" : "\n";
	let lines = parts.fm.split(/\r?\n/);
	// Drop the links.
	const lb = block(lines, "links");
	if (lb) {
		const heads = items(lines, lb);
		const remove = new Set<number>();
		heads.forEach((i, n) => {
			const path = /^\s*-\s+["']?([^"':]+?)["']?\s*:/.exec(lines[i]!)?.[1] ?? "";
			const upto = n + 1 < heads.length ? heads[n + 1]! : lb.end;
			const rel = /\brel:\s*["']?([^\s"',}]+)/.exec(lines.slice(i, upto).join("\n"))?.[1] ?? "";
			if (drop({ path, rel })) for (let j = i; j < upto; j++) remove.add(j);
		});
		const left = heads.filter((i) => !remove.has(i)).length;
		if (!left) for (let j = lb.at; j < lb.end; j++) remove.add(j);
		lines = lines.filter((_, j) => !remove.has(j));
	}
	// Scope the ids not scoped yet.
	const have = new Set(scopesOf(lines.join("\n")));
	const add = ids.filter((id) => !have.has(id));
	if (add.length) {
		const sb = block(lines, "scopes");
		if (sb && sb.inline && sb.inline !== "[]" && sb.inline !== "{}") throw new Error("its scopes are in flow form: scope them by hand");
		if (sb) {
			const heads = items(lines, sb);
			const pad = heads.length ? /^[ \t]*/.exec(lines[heads[0]!]!)![0] : "  ";
			const list = heads.length ? /^\s*-/.test(lines[heads[0]!]!) : true;
			lines.splice(sb.end, 0, ...add.map((id) => `${pad}${list ? "- " : ""}${id}: {}`));
			if (sb.inline) lines[sb.at] = "scopes:";
		} else {
			// Kingsmetal's order: kind, id, name, gist, scopes, meta, links.
			let at = lines.findIndex((line) => /^(meta|links):/.test(line));
			if (at < 0) at = lines.length;
			lines.splice(at, 0, "scopes:", ...add.map((id) => `  - ${id}: {}`));
		}
	}
	return `---${nl}${lines.join(nl)}${nl}---${nl}${parts.body}`;
}

export type MigrateOpts = { feats?: boolean; dryRun?: boolean; efforts?: readonly Effort[] };

/**
 * `katy:zerostars --migrate`: in the hero's root docs on disk (every root the config lists, and each effort's root),
 * turns each link with rel `zerostar` to a zerostar into a scope of it. A `zerostar.feat` link is a feat (the hero's
 * standing kb memo is one), kept unless `--feats` says the pilot made it a principle. Writes the docs (nothing with
 * `--dry-run`); commits nothing.
 */
export async function migrateZerostarLinks(hero: Hero, opts: MigrateOpts = {}) {
	const rels = new Set(["zerostar", ...(opts.feats ? ["zerostar.feat"] : [])]);
	const paths = new Set(rootPaths(heroConfig(hero)));
	const efforts = opts.efforts ?? (await readEfforts({ main: hero.dir, pilot: "" }).catch(() => [] as Effort[]));
	for (const e of efforts) paths.add(e.path);
	const migrated: { doc: string; scoped: string[]; kept: { id: string; rel: string; why: string }[] }[] = [];
	const skipped: { doc: string; why: string }[] = [];
	for (const path of paths) {
		const file = join(hero.dir, path);
		if (!existsSync(file)) {
			const onBranch = efforts.find((e) => e.path === path);
			skipped.push({ doc: path, why: onBranch ? `not in this checkout: the ${onBranch.name} effort's root lives on ${onBranch.branch}; switch to it and run again` : "not in this checkout" });
			continue;
		}
		const text = readFileSync(file, "utf8");
		const doc = parseDoc(text, path);
		if (!doc) continue;
		const idOf = (link: string) => QUID_IN.exec(posix.basename(link))?.[0]?.toLowerCase() ?? "";
		const zs = doc.links.filter((l) => isZerostar(idOf(l.path)));
		const take = zs.filter((l) => rels.has(l.rel));
		const kept = zs.filter((l) => !rels.has(l.rel)).map((l) => ({ id: idOf(l.path), rel: l.rel, why: l.rel === "zerostar.feat" ? "a feat link (the hero's standing kb memo is one): pass --feats only on the pilot's word that it is a principle" : `rel ${l.rel || "(none)"} isn't a zerostar link` }));
		if (!take.length) {
			if (kept.length) migrated.push({ doc: path, scoped: [], kept });
			continue;
		}
		const ids = [...new Set(take.map((l) => idOf(l.path)))];
		let next: string;
		try {
			next = scopeInstead(text, ids, (l) => rels.has(l.rel) && isZerostar(idOf(l.path)));
		} catch (error) {
			skipped.push({ doc: path, why: (error as Error).message });
			continue;
		}
		if (!opts.dryRun) writeFileSync(file, next);
		migrated.push({ doc: path, scoped: ids, kept });
	}
	return { migrated, skipped, dryRun: !!opts.dryRun };
}
