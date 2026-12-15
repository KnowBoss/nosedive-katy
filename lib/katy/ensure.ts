import { createHash } from "node:crypto";
import { basename, posix } from "node:path";
import { git, trunkOf, why } from "./gitx.ts";
import { type DiagramRenderer, mmdcRenderer } from "./diagram.ts";
import { docUrl, type Pr, type PrProvider, runCmd, type Runner } from "./pr.ts";

// katy:pr --ensure (ported from an earlier bridge cape's --ensure-pr): the current effort's PR into the trunk
// exists, and its title and description say what the branch holds now: the orchestrator's overview first, kept between
// its markers, then the branch's feats under nested headers along their parent chain, under the host's cap (3950 characters on Azure DevOps, 65486 on GitHub).

export type EnsureAction = "created" | "updated" | "unchanged" | "would-create" | "would-update" | "nothing-to-merge" | "hero-mode" | "refused" | "failed";
export type EnsureResult = {
	status: Pr["status"];
	action: EnsureAction;
	provider?: string;
	id?: string;
	url?: string;
	title?: string;
	draft?: boolean;
	branch: string;
	target: string;
	commits: number;
	/** Feat lines cut from the description to keep it under the cap. */
	truncated?: number;
	hint?: string;
	/** On a dry run, the description it would write. */
	body?: string;
};
export type EnsureOpts = {
	/** The hero's main checkout. */
	main: string;
	/** The branch the PR comes from, and the effort it is (the title names it); absent effort: the branch alone. */
	branch: string;
	effort?: string | null;
	/** The effort root's path: its gist, `## Goals` and scopes' `prs:` (as on the pushed branch) go above the changes. */
	root?: string | null;
	/** Runs gh and az for the scope PRs' states (tests pass a fake); else the real CLIs. */
	run?: Runner;
	/** The host, gh or az (tests pass a fake runner to one). */
	provider: PrProvider;
	/** Looks up and composes, but creates and edits nothing. */
	dryRun?: boolean;
	/** Where git fetches from; else origin. */
	remote?: string;
	/** The overview to put at the top of the description (`""` clears it); absent, the PR's current one is kept. */
	overview?: string;
	/** Draws a diagram for Azure DevOps (tests pass a fake); else mermaid-cli. */
	renderer?: DiagramRenderer;
};

/** Azure DevOps refuses a PR description over 4000 characters (UTF-16 units, JavaScript's length). */
export const ADO_LIMIT = 4000;
/** The cap the description is kept under on Azure DevOps: a little room below its limit. */
export const BODY_MAX = ADO_LIMIT - 50;
/** GitHub refuses a PR body over 65536 characters; the cap there leaves the same room. */
export const GITHUB_LIMIT = 65536;
export const GITHUB_BODY_MAX = GITHUB_LIMIT - 50;

/** The markers around the orchestrator's overview at the top of the description: kept as they are across regenerations. */
export const OVERVIEW_OPEN = "<!-- overview -->";
export const OVERVIEW_CLOSE = "<!-- /overview -->";

/** The overview a PR description holds between its markers, trimmed; null when it has none. */
export function overviewOf(body: string | undefined): string | null {
	// Only at the top, where katy writes it: never markers a commit subject or a gist carried further down.
	const m = (body ?? "").replace(/\r\n/g, "\n").match(/^\s*<!-- overview -->([\s\S]*?)<!-- \/overview -->/);
	return m ? m[1]!.trim() : null;
}

/** nosedive's own records and kb bookkeeping: left out of the description, as they say nothing about the change. */
export const isRecord = (subject: string) =>
	/^(jump|land|pack|bail)\(/.test(subject) ||
	/^seed:/.test(subject) ||
	/^feat\([^)]*\): (pass turn|crud\b|seed\b|drop its landed dive|plan dive\b)/.test(subject);

/** The feat a `feat(<name>): …` subject names, its dive prefix (`d31246.`) dropped. */
const featOf = (subject: string): { feat: string; text: string } | null => {
	const m = subject.match(/^feat\(([^)]+)\):\s*(.*)$/);
	if (!m) return null;
	return { feat: m[1]!.replace(/^[0-9a-f]{6}\./, ""), text: m[2]! };
};

/** A line's text cut to `n` characters at a word, with an ellipsis. */
const clip = (s: string, n: number) => {
	// An HTML comment opener would hide the rest of the description (and fake the overview's markers): shown as text.
	const t = s.replace(/\s+/g, " ").trim().replace(/<!--/g, "&lt;!--");
	if (t.length <= n) return t;
	const cut = t.slice(0, n - 1);
	const at = cut.lastIndexOf(" ");
	return `${(at > n / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "")}…`;
};

/** How long a feat's gist may run on its line, and each of its commits' lines. */
const GIST_MAX = 120;
const LINE_MAX = 100;
/** Headings go `##` to `####`; a feat deeper than that is a bold lead-in on a bullet. */
const HEADING_DEPTHS = 3;

/** What a feat's doc adds under its heading: the doc's path (for links), its `## Diagram` mermaid, its `## Proof` media. */
export type FeatPictures = { path?: string; diagram?: string; proof?: string[] };

/** A mermaid source's short hash: an uploaded diagram's alt text carries it, so a rerun reuses the image. */
export const diagramHash = (source: string) => createHash("sha256").update(source.trim()).digest("hex").slice(0, 8);

/** The images a description already shows for diagrams, by their source's hash (`![… d-<hash>](<url>)`). */
export function diagramImages(body: string | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	for (const m of (body ?? "").matchAll(/!\[[^\]]*\bd-([0-9a-f]{8})\]\(([^)\s]+)\)/g)) out[m[1]!] ??= m[2]!;
	return out;
}

/** Each fenced mermaid block in a text: the whole fence and its source. */
export const mermaidBlocks = (text: string) => [...text.matchAll(/^```mermaid[^\n]*\n([\s\S]*?)\n```[ \t]*$/gm)].map((m) => ({ fence: m[0], source: m[1]! }));

/** A doc's `## <name>` section, up to the next heading of its level or above; null without one. */
function section(doc: string, name: string): string | null {
	const lines = doc.replace(/\r\n/g, "\n").split("\n");
	const at = lines.findIndex((l) => new RegExp(`^## ${name}\\s*$`).test(l));
	if (at < 0) return null;
	const out: string[] = [];
	let fenced = false;
	for (const l of lines.slice(at + 1)) {
		if (/^(```|~~~)/.test(l)) fenced = !fenced;
		if (!fenced && /^#{1,2} /.test(l)) break;
		out.push(l);
	}
	return out.join("\n");
}

const VIDEO = /\.(mp4|webm|mov|m4v|mkv)(\?|#|$)/i;
/** How many of a feat's proof images go under its heading. */
const PROOF_MAX = 4;

/**
 * What a feat doc adds to the PR: its `## Diagram` section's first mermaid block, and its `## Proof` section's media (an
 * image, a linked thumbnail, a video as a link, never inline), absolute URLs only, at most four.
 */
export function picturesOf(doc: string): Omit<FeatPictures, "path"> {
	const out: Omit<FeatPictures, "path"> = {};
	const diagram = section(doc, "Diagram");
	const block = diagram === null ? undefined : mermaidBlocks(diagram)[0];
	if (block?.source.trim()) out.diagram = block.source.replace(/\s+$/, "");
	const proof = section(doc, "Proof");
	if (proof !== null) {
		const media: string[] = [];
		for (const m of proof.matchAll(/\[!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)\]\((https?:\/\/[^)\s]+)\)|!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)) {
			if (m[2]) media.push(m[0]);
			else if (VIDEO.test(m[5]!)) media.push(`[▶ ${m[4] || basename(m[5]!.split(/[?#]/)[0]!)}](${m[5]})`);
			else media.push(m[0]);
		}
		if (media.length) out.proof = media.slice(0, PROOF_MAX);
	}
	return out;
}

/** Entries in the order the headers render them: a parent's subtree together, where its first feat appears. */
function rendered<T extends { path: string[] }>(list: T[]): T[] {
	const key = (p: string[]) => p.join("\u0000");
	const firstAt = new Map<string, number>();
	list.forEach((e, i) => {
		for (let d = 1; d <= e.path.length; d++) if (!firstAt.has(key(e.path.slice(0, d)))) firstAt.set(key(e.path.slice(0, d)), i);
	});
	const rank = (p: string[]) => p.map((_, d) => firstAt.get(key(p.slice(0, d + 1)))!);
	return [...list].sort((a, b) => {
		const ra = rank(a.path);
		const rb = rank(b.path);
		for (let d = 0; d < Math.min(ra.length, rb.length); d++) if (ra[d] !== rb[d]) return ra[d]! - rb[d]!;
		return ra.length - rb.length;
	});
}

/** One feat under its parent chain: its doc's gist, its own commits' lines, and what its doc pictures. */
type Entry = { path: string[]; gist?: string; lines: string[]; diagram?: string; proof?: string[]; doc?: string | null };
/** A line (or block) of the rendered feats, and what trimming makes of it: `alt`, or nothing when null. */
type Item = { kind: "head" | "blank" | "gist" | "line" | "diagram" | "proof"; text: string; alt?: string | null };
type Draw = { host: "github" | "ado"; images: Record<string, string> };

/** A diagram as the host shows it: GitHub renders mermaid; Azure DevOps doesn't, so there an uploaded image, else a link. */
function drawn(name: string, source: string, doc: string | null | undefined, d: Draw): string {
	if (d.host === "github") return `\`\`\`mermaid\n${source}\n\`\`\``;
	const url = d.images[diagramHash(source)];
	if (url) return `![${name} diagram d-${diagramHash(source)}](${url})`;
	return doc ? `[${name} diagram](${doc})` : `\`\`\`mermaid\n${source}\n\`\`\``;
}

const indent = (text: string, by: string) => text.split("\n").map((l) => (l ? by + l : l)).join("\n");

/**
 * The feats as items: a heading per feat by its depth (`##` to `####`), deeper ones a bold lead-in on a bullet; under
 * each its gist, a bullet per commit, its diagram and its proof. Siblings keep the order their first commit came in.
 */
function render(list: Entry[], d: Draw): Item[] {
	type Node = { name: string; kids: Map<string, Node>; e?: Entry };
	const root: Node = { name: "", kids: new Map() };
	for (const e of list) {
		let n = root;
		for (const seg of e.path) {
			if (!n.kids.has(seg)) n.kids.set(seg, { name: seg, kids: new Map() });
			n = n.kids.get(seg)!;
		}
		n.e = e;
	}
	const items: Item[] = [];
	const blank: Item = { kind: "blank", text: "" };
	const walk = (n: Node, depth: number) => {
		for (const k of n.kids.values()) {
			const e = k.e;
			const link = (what: string) => (e?.doc ? `[${k.name} ${what}](${e.doc})` : null);
			if (depth < HEADING_DEPTHS) {
				items.push({ kind: "head", text: `${"#".repeat(depth + 2)} ${k.name}` });
				if (e?.gist) items.push({ kind: "gist", text: e.gist, alt: null });
				for (const l of e?.lines ?? []) items.push({ kind: "line", text: `- ${l}`, alt: null });
				items.push(blank);
				if (e?.diagram) items.push({ kind: "diagram", text: `${drawn(k.name, e.diagram, e.doc, d)}\n`, alt: link("diagram") && `${link("diagram")}\n` });
				if (e?.proof?.length) items.push({ kind: "proof", text: `${e.proof.join("\n")}\n`, alt: link("proof") && `${link("proof")}\n` });
				walk(k, depth + 1);
				if (depth === HEADING_DEPTHS - 1 && k.kids.size) items.push(blank);
			} else {
				const at = "  ".repeat(depth - HEADING_DEPTHS);
				const lead = `${at}- **${k.name}**`;
				items.push(e?.gist ? { kind: "gist", text: `${lead}: ${e.gist}`, alt: lead } : { kind: "head", text: lead });
				for (const l of e?.lines ?? []) items.push({ kind: "line", text: `${at}  - ${l}`, alt: null });
				const l2 = (what: string) => link(what) && `${at}  ${link(what)}`;
				if (e?.diagram) items.push({ kind: "diagram", text: indent(drawn(k.name, e.diagram, e.doc, d), `${at}  `), alt: l2("diagram") });
				if (e?.proof?.length) items.push({ kind: "proof", text: indent(e.proof.join(" "), `${at}  `), alt: l2("proof") });
				walk(k, depth + 1);
			}
		}
	};
	walk(root, 0);
	return items;
}

/** A PR the effort drives in one of its scopes' repos: its URL, and its state where the host could tell. */
export type ScopePr = { url: string; state?: "merged" | "open" | "draft" | "closed" };
/**
 * What the effort root adds above the changes: its gist, its goals section, and its scopes' PRs by repo; `doc` is where
 * the root opens. A repo's `shown` is how many of its PRs are listed (open and drafts first), the rest cut to fit the cap;
 * `repos` is how many repos are listed at all, the rest one "…and N more repos" line.
 */
export type EffortAbout = { root: string; doc?: string | null; gist?: string; goals?: string; prs: { repo: string; links: ScopePr[]; shown?: number }[]; repos?: number };

/** How much of the root's goals section the description carries. */
const GOALS_MAX = 1500;
/** How long a provider may take to say a scope PR's state before its link goes alone (the CLI is killed then). */
export const STATE_TIMEOUT_MS = 15_000;
/** How many scope PRs' states are asked at once, and at most in all: the rest go as links alone. */
export const STATE_CONCURRENCY = 6;
export const STATE_LOOKUPS = 40;
/** How long all the scope PRs' states may take together: any still unknown then goes as a link alone. */
export const STATE_DEADLINE_MS = 30_000;
/** A URL the description links as it is: https, and nothing that would end or break a markdown link. */
const SAFE_URL = /^https:\/\/[^\s()[\]<>]+$/;

/**
 * Each scope entry's `prs:` (a front matter line parser: katy has no YAML library), in the order listed: a block list
 * (`prs:` then `- <url>` lines) or a flow one (`prs: [<url>, <url>]`, in the entry's own `{…}` too). Only https URLs
 * with no whitespace, parentheses, brackets or angle brackets.
 */
export function scopePrs(front: string): { key: string; prs: string[] }[] {
	const lines = (front.replace(/\r\n/g, "\n").match(/^scopes:[ \t]*\n((?:[ \t-].*(?:\n|$))*)/m)?.[1] ?? "").split("\n");
	const top = Math.min(...lines.filter((l) => /^\s*- /.test(l)).map((l) => l.search(/-/)));
	const url = (s: string) => s.trim().replace(/^["']|["']$/g, "");
	const flow = (s: string) => s.split(",").map(url).filter((u) => SAFE_URL.test(u));
	const out: { key: string; prs: string[] }[] = [];
	let at: number | null = null;
	for (const l of lines) {
		const indent = l.search(/\S/);
		if (indent < 0) continue;
		if (indent === top && l.trimStart().startsWith("- ")) {
			const m = l.match(/^\s*- ["']?([^\s"':{}]+)["']?:\s*(.*)$/);
			at = null;
			if (!m) continue;
			out.push({ key: m[1]!, prs: flow(m[2]!.match(/\bprs:\s*\[([^\]]*)\]/)?.[1] ?? "") });
			continue;
		}
		const entry = out.at(-1);
		if (!entry || indent <= top) continue;
		const p = l.match(/^\s*prs:\s*(.*)$/);
		if (p) {
			const f = p[1]!.match(/^\[([^\]]*)\]/);
			if (f) entry.prs.push(...flow(f[1]!));
			at = f ? null : indent;
			continue;
		}
		if (at !== null && indent >= at && /^\s*- /.test(l)) entry.prs.push(...flow(l.replace(/^\s*- /, "")));
		else at = null;
	}
	return out.filter((e) => e.prs.length);
}

/** The HTML blocks a cut must not leave open. */
const BLOCK_TAGS = /<(\/?)(details|summary|table|div|pre|ul|ol|blockquote)\b[^>]*>/gi;

/** A line's indent in columns, a tab to the next multiple of 4. */
const indentOf = (l: string) => {
	let col = 0;
	for (const c of l) {
		if (c === " ") col++;
		else if (c === "\t") col += 4 - (col % 4);
		else break;
	}
	return col;
};

/**
 * Whether line `i` is indented as a fence may be: at most 3 columns past the content of the list item it sits in (the
 * nearest line above that starts a list item at or left of it), else past the margin. Deeper, it is indented code.
 */
function fenceIndent(lines: string[], i: number): boolean {
	const at = indentOf(lines[i]!);
	if (at <= 3) return true;
	for (let j = i - 1; j >= 0; j--) {
		const l = lines[j]!;
		if (!l.trim()) continue;
		const item = l.match(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?=\S)/);
		const from = indentOf(l);
		if (item && from <= at) return at - (from + item[0].trimStart().length) <= 3;
		if (from === 0) return false;
	}
	return false;
}

/**
 * The first `n` lines, cut back further, before its opener, wherever that leaves a ``` or ~~~ fence or an HTML block
 * (`<details>`, `<table>` and the like) open, so the rest of the description never renders inside it. A fence indented
 * 4 or more columns (past its list item's content) is indented code, never a fence.
 */
export function closedCut(lines: string[], n: number): string {
	let kept = lines.slice(0, Math.max(0, n));
	for (;;) {
		// A fence closes only on its own character, at least as long as its opener, with nothing after it.
		let fence = null as { at: number; mark: string } | null;
		const open: { tag: string; at: number }[] = [];
		kept.forEach((l, i) => {
			const f = l.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
			const m = f && fenceIndent(kept, i) ? f : null;
			if (fence) {
				if (m && m[1]![0] === fence.mark[0] && m[1]!.length >= fence.mark.length && !m[2]!.trim()) fence = null;
			} else if (m && !(m[1]![0] === "`" && m[2]!.includes("`"))) fence = { at: i, mark: m[1]! };
			else
				for (const m of l.matchAll(BLOCK_TAGS)) {
					const tag = m[2]!.toLowerCase();
					if (!m[1]) open.push({ tag, at: i });
					else {
						const j = open.map((o) => o.tag).lastIndexOf(tag);
						if (j >= 0) open.splice(j, 1);
					}
				}
		});
		const at = Math.min(...[fence?.at ?? -1, ...open.map((o) => o.at)].filter((x) => x >= 0));
		if (!Number.isFinite(at)) return kept.join("\n").trimEnd();
		kept = kept.slice(0, at);
	}
}

/**
 * The root's goals section as written: `## Goals`, else `## What we want`. Seed writes a root's body once it links a
 * `.feat`: its title, then a heading per link group, named after the rel (`goals.feat` → `## Goals`, a tree of those
 * feats, each a link relative to the root). Relative links become the doc's URL on the branch (`link`), their `#fragment`
 * kept, so they open from the PR; absolute ones stay. Cut at a line, never inside a fence or an HTML block, and an HTML
 * comment opener shown as text, as everywhere in the description. Null without one, or an empty one.
 */
export function goalsOf(doc: string, root: string, link: (path: string) => string | null): string | null {
	const body = doc.replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "");
	const text = (section(body, "Goals") ?? section(body, "What we want"))?.trim();
	if (!text) return null;
	// A link's text may hold one level of brackets (an image in a link); an image's own relative link is left as written,
	// since the doc's page URL would not render as an image.
	const linked = text.replace(/<!--/g, "&lt;!--").replace(/(!?)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\]\((?![a-z][\w+.-]*:|#|\/)([^)\s]+)\)/gi, (all, bang: string, label: string, rel: string) => {
		const m = rel.match(/^([^?#]*)(?:\?[^#]*)?(#.*)?$/);
		if (bang || !m?.[1]) return all;
		const path = posix.normalize(posix.join(posix.dirname(root), m[1]));
		const to = path.startsWith("..") ? null : link(path);
		return to ? `[${label}](${to}${m[2] ?? ""})` : all;
	});
	return clipLines(linked, GOALS_MAX);
}

/** Text cut to at most `max` characters at a line, never inside a fence or HTML block, with an ellipsis line. */
function clipLines(text: string, max: number): string {
	if (text.length <= max) return text;
	const lines = text.split("\n");
	let n = 0;
	for (let len = -1; n < lines.length && len + 1 + lines[n]!.length + 2 <= max; n++) len += 1 + lines[n]!.length;
	const cut = closedCut(lines, n);
	if (cut) return `${cut}\n…`;
	// Not even the first line fits: clipped, unless it opens a fence or a block, which would stay open: then an ellipsis.
	const first = clip(lines[0]!, max);
	return closedCut([first], 1) ? first : "…";
}

/** A github.com PR URL's owner, repo and number. */
const ghPr = (url: string) => url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/);
/** An Azure DevOps PR URL's organization, project, repo and id (dev.azure.com or visualstudio.com). */
function adoPr(url: string): { org: string; project: string; repo: string; id: string } | null {
	const m = url.match(/^https:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)\/?$/i) ?? url.match(/^https:\/\/([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)\/?$/i);
	if (!m) return null;
	try {
		return { org: m[1]!, project: decodeURIComponent(m[2]!), repo: decodeURIComponent(m[3]!), id: m[4]! };
	} catch {
		return null;
	}
}

/** A host's word for a PR's state, as a scope PR's. */
const ghState = (j: { state?: string; isDraft?: boolean; mergedAt?: string | null } | null | undefined): ScopePr["state"] =>
	!j ? undefined : j.mergedAt || j.state === "MERGED" ? "merged" : j.state === "CLOSED" ? "closed" : j.state === "OPEN" ? (j.isDraft ? "draft" : "open") : undefined;

/**
 * A PR's state from its host: `gh pr view` for a github.com URL, `az repos pr show` for an Azure DevOps one, the CLI
 * killed after `ms`. Undefined for another host, a failed or unreadable call: the link then goes alone.
 */
export async function prStateOf(url: string, run: Runner, ms = STATE_TIMEOUT_MS): Promise<ScopePr["state"]> {
	try {
		if (ghPr(url)) {
			const r = await run("gh", ["pr", "view", url, "--json", "state,isDraft,mergedAt"], { timeoutMs: ms });
			if (r.code !== 0) return undefined;
			return ghState(JSON.parse(r.stdout));
		}
		const ado = adoPr(url);
		if (ado) {
			const r = await run("az", ["repos", "pr", "show", "--organization", `https://dev.azure.com/${ado.org}`, "--id", ado.id, "--query", "{status: status, isDraft: isDraft}", "-o", "json"], { timeoutMs: ms });
			if (r.code !== 0) return undefined;
			const j = JSON.parse(r.stdout) as { status?: string; isDraft?: boolean };
			return j.status === "completed" ? "merged" : j.status === "abandoned" ? "closed" : j.status === "active" ? (j.isDraft ? "draft" : "open") : undefined;
		}
	} catch {}
	return undefined;
}

/** How many PRs one GitHub GraphQL query asks about. */
const GRAPHQL_BATCH = 100;

/**
 * One call per repo (per 100 PRs on GitHub) for its PRs' states: on GitHub every PR's, by a GraphQL query naming each
 * number; on Azure DevOps the repo's active PRs, so its open and drafts are known however many the effort lists (the
 * rest stay unknown here). Each batch's URLs, by host and repo; URLs of another host are in none.
 */
function repoBatches(urls: string[]): { urls: string[]; ask: (run: Runner, ms: number) => Promise<Map<string, ScopePr["state"]>> }[] {
	const groups = new Map<string, string[]>();
	for (const url of urls) {
		const g = ghPr(url);
		const a = g ? null : adoPr(url);
		const key = g ? `gh ${g[1]}/${g[2]}` : a ? `ado ${a.org}/${a.project}/${a.repo}` : null;
		if (key) groups.set(key, [...(groups.get(key) ?? []), url]);
	}
	return [...groups.entries()].flatMap(([key, list]) => {
		if (key.startsWith("gh ")) {
			const chunks = Array.from({ length: Math.ceil(list.length / GRAPHQL_BATCH) }, (_, i) => list.slice(i * GRAPHQL_BATCH, (i + 1) * GRAPHQL_BATCH));
			return chunks.map((chunk) => ({
				urls: chunk,
				ask: async (run: Runner, ms: number) => {
					const [, owner, name] = ghPr(chunk[0]!)!;
					// GraphQL takes an Int: no leading zero, nothing past 2^53 or 2^31; a number it can't take is left to the one-by-one lookups.
					const num = (u: string) => {
						const n = Number(ghPr(u)![3]);
						return Number.isSafeInteger(n) && n > 0 && n <= 2 ** 31 - 1 ? String(n) : null;
					};
					const nums = [...new Set(chunk.map(num).filter((n): n is string => n !== null))];
					if (!nums.length) return new Map<string, ScopePr["state"]>();
					const query = `query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${nums.map((n) => `p${n}:pullRequest(number:${n}){state isDraft mergedAt}`).join(" ")}}}`;
					// A PR the query can't find makes gh exit non-zero, with the others' data still on stdout.
					const r = await run("gh", ["api", "graphql", "-f", `query=${query}`], { timeoutMs: ms });
					const repo = (JSON.parse(r.stdout || "null") as { data?: { repository?: Record<string, Parameters<typeof ghState>[0]> } } | null)?.data?.repository;
					return new Map(chunk.flatMap((u) => (num(u) ? [[u, ghState(repo?.[`p${num(u)}`])] as const] : [])));
				},
			}));
		}
		return [
			{
				urls: list,
				ask: async (run: Runner, ms: number) => {
					const a = adoPr(list[0]!)!;
					const r = await run("az", ["repos", "pr", "list", "--organization", `https://dev.azure.com/${a.org}`, "--project", a.project, "--repository", a.repo, "--status", "active", "--top", "1000", "--query", "[].{id: pullRequestId, isDraft: isDraft}", "-o", "json"], { timeoutMs: ms });
					if (r.code !== 0) return new Map();
					const active = new Map((JSON.parse(r.stdout) as { id?: number; isDraft?: boolean }[]).map((p) => [String(p.id), p.isDraft ? ("draft" as const) : ("open" as const)]));
					return new Map(list.flatMap((u) => (active.has(adoPr(u)!.id) ? [[u, active.get(adoPr(u)!.id)]] : [])));
				},
			},
		];
	});
}

/**
 * The PRs' states, each lookup given up after `ms` (the runner kills its CLI then, and a runner that ignores that is
 * given up on all the same), and all of them after `deadline` (no lookup starts after it, and none runs past it),
 * `STATE_CONCURRENCY` calls at a time. First one call per repo (`repoBatches`): every state on GitHub, the open and
 * drafts on Azure DevOps. Then, one by one, the first `STATE_LOOKUPS` distinct URLs still unknown, in the order given.
 * The rest: no state, the link alone.
 */
export async function prStates(urls: string[], run: Runner, ms = STATE_TIMEOUT_MS, deadline = STATE_DEADLINE_MS): Promise<Map<string, ScopePr["state"]>> {
	const end = Date.now() + deadline;
	const timed = <T>(ask: (left: number) => Promise<T>, none: T) =>
		new Promise<T>((done) => {
			const left = Math.max(1, Math.min(ms, end - Date.now()));
			const timer = setTimeout(() => done(none), left);
			timer.unref?.();
			void ask(left)
				.catch(() => none)
				.then((s) => {
					clearTimeout(timer);
					done(s);
				});
		});
	const pool = async <T>(items: T[], task: (item: T) => Promise<void>) => {
		let next = 0;
		const worker = async () => {
			while (next < items.length && Date.now() < end) await task(items[next++]!);
		};
		await Promise.all(Array.from({ length: Math.min(STATE_CONCURRENCY, items.length) }, worker));
	};
	const unique = [...new Set(urls)];
	const out = new Map<string, ScopePr["state"]>();
	const work = async () => {
		await pool(repoBatches(unique), async (b) => {
			const got = await timed((left) => b.ask(run, left), new Map<string, ScopePr["state"]>());
			if (Date.now() <= end) for (const [u, s] of got) if (s) out.set(u, s);
		});
		await pool(unique.filter((u) => !out.get(u)).slice(0, STATE_LOOKUPS), async (url) => {
			const s = await timed((left) => prStateOf(url, run, left), undefined);
			if (Date.now() <= end) out.set(url, s);
		});
	};
	let timer: ReturnType<typeof setTimeout> | undefined;
	const over = new Promise<void>((done) => {
		timer = setTimeout(done, deadline);
		timer.unref?.();
	});
	await Promise.race([work(), over]);
	clearTimeout(timer);
	return new Map(out);
}

/** A doc's `name:` on `rev`, its YAML scalar unquoted; undefined when there is no such doc or name. */
async function nameAt(main: string, rev: string, path: string): Promise<string | undefined> {
	const r = await git(main, ["show", `${rev}:${path}`]);
	if (r.code !== 0) return undefined;
	const front = r.stdout.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---(\n|$)/)?.[1] ?? "";
	const raw = front.match(/^name:[ \t]*(.+?)[ \t]*$/m)?.[1];
	const name = raw && (/^".*"$/.test(raw) ? raw.slice(1, -1).replace(/\\"/g, '"') : /^'.*'$/.test(raw) ? raw.slice(1, -1).replace(/''/g, "'") : raw).trim();
	return name || undefined;
}

const QUID_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * What a scope's PR group is called: its repo doc's `name` (`.nosedive/repos/<key>.md`); for the hero's own id, which
 * has no repo doc, the name of its root doc (`kb/<key>.md`, else the root the hero's config lists for it), else "hero";
 * else the key as written.
 */
async function scopeName(main: string, rev: string, key: string): Promise<string> {
	if (!QUID_KEY.test(key)) return key;
	const named = (await nameAt(main, rev, `.nosedive/repos/${key}.md`)) ?? (await nameAt(main, rev, `kb/${key}.md`));
	if (named) return named;
	const config = await git(main, ["show", `${rev}:.nosedive/config.yaml`]);
	if (config.code !== 0) return key;
	const listed = config.stdout.match(new RegExp(`^[ \\t]*-[ \\t]*["']?([^\\s"'{},:\\[\\]]*${key}\\.md)`, "im"))?.[1];
	const root = listed ? await nameAt(main, rev, listed.replace(/^\.\//, "")) : undefined;
	if (root) return root;
	const id = config.stdout.match(/^(["']?)id\1[ \t]*:[ \t]*(["']?)([^\s"'#]+)\2/m)?.[3];
	return listed || id?.toLowerCase() === key.toLowerCase() ? "hero" : key;
}

/**
 * What the effort root at `root` on `rev` adds to the description: its gist, its goals section and its scopes' `prs:`,
 * each group named as `scopeName` says, each PR with its state where the host tells. Null
 * when the root has neither goals nor PRs, or can't be read: the description is then as it always was.
 */
export async function effortAbout(main: string, rev: string, root: string, link: (path: string) => string | null, run: Runner = runCmd): Promise<EffortAbout | null> {
	const doc = await git(main, ["show", `${rev}:${root}`]);
	if (doc.code !== 0) return null;
	const text = doc.stdout.replace(/\r\n/g, "\n");
	const front = text.match(/^---\n([\s\S]*?)\n---(\n|$)/)?.[1] ?? "";
	const goals = goalsOf(text, root, link);
	const scopes = scopePrs(front);
	if (!goals && !scopes.length) return null;
	// Asked a scope at a time, round the scopes, so the lookups left after each repo's own call reach every scope.
	const longest = Math.max(0, ...scopes.map((s) => s.prs.length));
	const states = await prStates(Array.from({ length: longest }, (_, i) => scopes.flatMap((s) => s.prs[i] ?? [])).flat(), run);
	const prs = await Promise.all(
		scopes.map(async (s) => ({ repo: await scopeName(main, rev, s.key), links: [...new Set(s.prs)].map((url): ScopePr => ({ url, ...(states.get(url) ? { state: states.get(url) } : {}) })) })),
	);
	// A YAML scalar: double-quoted (`\"` inside), single-quoted (`''` inside) or plain.
	const raw = front.match(/^gist:\s*(.+)$/m)?.[1]?.trim();
	const gist = raw && (/^".*"$/.test(raw) ? raw.slice(1, -1).replace(/\\"/g, '"') : /^'.*'$/.test(raw) ? raw.slice(1, -1).replace(/''/g, "'") : raw);
	return { root, doc: link(root), ...(gist ? { gist: clip(gist, 300) } : {}), ...(goals ? { goals } : {}), prs };
}

/** A repo name as plain text in a bold label: markdown's own characters escaped. */
const mdText = (s: string) => s.replace(/[\\`*_[\]<>#|~]/g, "\\$&");

/** How much a PR in a state needs the reader: open and drafts first, then those of no known state, then the settled. */
const need = (s: ScopePr["state"]) => (s === "open" || s === "draft" ? 0 : s === undefined ? 1 : 2);
/** A repo's PRs in the order they are listed: by need, as written within it. */
const byNeed = (links: ScopePr[]) => links.map((l, i) => ({ l, i })).sort((x, y) => need(x.l.state) - need(y.l.state) || x.i - y.i).map(({ l }) => l);

/** A repo's header: its name and its PRs' count by state (unknown ones last), or just their count with no state known. */
function repoHeader(repo: string, links: ScopePr[]): string {
	const n = (s: ScopePr["state"]) => links.filter((l) => l.state === s).length;
	const counts = (["merged", "open", "draft", "closed"] as const).filter((s) => n(s)).map((s) => `${n(s)} ${s}`);
	if (counts.length && n(undefined)) counts.push(`${n(undefined)} unknown`);
	return `**${mdText(repo)}**: ${counts.length ? counts.join(" · ") : `${links.length} PR${links.length === 1 ? "" : "s"}`}`;
}

/**
 * The lines the effort root adds above the changes: its gist, `## Goals`, then `## Pull requests`: per repo a header
 * with its counts by state, then its PRs (each a full link, open and drafts first) as far as `shown`, "…and N more"
 * for the rest (with their state, or states when mixed); the repos past `repos`, one "…and N more repos" line; with
 * any cut, a pointer to the root, which lists them all.
 */
function aboutLines(a: EffortAbout): string[] {
	const out: string[] = [];
	if (a.gist) out.push(a.gist, "");
	if (a.goals) out.push("## Goals", "", a.goals, "");
	if (a.prs.length) {
		out.push("## Pull requests", "");
		let cut = false;
		const listed = a.prs.slice(0, a.repos ?? a.prs.length);
		for (const g of listed) {
			const links = byNeed(g.links);
			const shown = links.slice(0, g.shown ?? links.length);
			const rest = links.slice(shown.length);
			cut ||= rest.length > 0;
			// One state: "…and N more merged"; mixed: each of them, "…and N more (merged/closed)", in the order listed.
			const states = [...new Set(rest.map((l) => l.state ?? "unknown"))];
			const kind = states.length === 1 ? (states[0] === "unknown" ? "" : ` ${states[0]}`) : ` (${states.join("/")})`;
			out.push(repoHeader(g.repo, links), ...shown.map((l) => `- [${l.url}](${l.url})${l.state ? ` (${l.state})` : ""}`), ...(rest.length ? [`- …and ${rest.length} more${kind}`] : []), "");
		}
		const hidden = a.prs.length - listed.length;
		if (hidden > 0) {
			cut = true;
			const repos = `${hidden} ${listed.length ? "more " : ""}repo${hidden === 1 ? "" : "s"}`;
			out.push(`${listed.length ? "…and " : ""}${repos} (see the effort's root)`, "");
		}
		if (cut) out.push(`Every pull request is listed in ${a.doc ? `[the effort's root](${a.doc})` : `the effort's root, \`${a.root}\``}.`, "");
	}
	return out;
}

/**
 * Ever smaller versions of the effort's part, for a description over the cap, in order: PRs cut one at a time, the
 * settled (merged, closed) first, then those of no known state, then open and drafts, each from the repo listing the
 * most (every repo keeps its header and counts); then goals lines from the end (never inside a fence or HTML block),
 * then the goals altogether; last, the repos' headers from the end, one at a time, into a single "…and N more repos"
 * line (an effort scoped to dozens of repos overflows on its headers alone).
 */
function* shrink(a: EffortAbout): Generator<EffortAbout> {
	let last: EffortAbout = { ...a, prs: a.prs.map((g) => ({ ...g, links: byNeed(g.links), shown: g.shown ?? g.links.length })) };
	for (const rank of [2, 1, 0]) {
		for (;;) {
			let at = -1;
			last.prs.forEach((g, i) => {
				if (g.shown! > 0 && need(g.links[g.shown! - 1]!.state) === rank && (at < 0 || g.shown! >= last.prs[at]!.shown!)) at = i;
			});
			if (at < 0) break;
			last = { ...last, prs: last.prs.map((g, i) => (i === at ? { ...g, shown: g.shown! - 1 } : g)) };
			yield last;
		}
	}
	const { goals, ...none } = last;
	// Goals already clipped end in an ellipsis line: cutting that alone would change nothing.
	const lines = (goals ?? "").replace(/\n…$/, "").split("\n");
	let prev = goals;
	for (let n = lines.length - 1; n > 0; n--) {
		const cut = closedCut(lines, n);
		const next = cut ? `${cut}\n…` : "";
		if (cut && next !== prev) yield { ...last, goals: next };
		prev = next;
	}
	if (goals) yield none;
	for (let k = none.prs.length - 1; k >= 0; k--) yield { ...none, repos: k };
}

/** What trimming took to keep the description under the cap. */
export type Trimmed = { lines: number; gists: number; diagrams: number; proofs: number };

export type Composed = { title: string; body: string; truncated: number; trimmed?: Trimmed; overflow?: string };

/** The note saying what was trimmed, or nothing. */
function trimNote(t: Trimmed, feats: number, limit = ADO_LIMIT): string | null {
	const n = (k: number, one: string, many = `${one}s`) => (k ? `${k} ${k === 1 ? one : many}` : "");
	const parts = [n(t.lines, "commit line"), n(t.gists, "gist"), t.diagrams ? `${n(t.diagrams, "diagram")} as ${t.diagrams === 1 ? "a link" : "links"}` : "", t.proofs ? `${t.proofs === 1 ? "1 feat's proof" : `${t.proofs} feats' proof`} as ${t.proofs === 1 ? "a link" : "links"}` : ""].filter(Boolean);
	if (feats) parts.push(`${feats} more feat${feats === 1 ? "" : "s"} left out`);
	return parts.length ? `Trimmed to keep the description under ${limit} characters: ${parts.join(", ")}.` : null;
}

/**
 * The PR's title and description for a branch's commits (oldest first) and its diff's summary: the orchestrator's
 * overview (kept as given, between its markers), then what's on the branch and not on the trunk, by feat under nested
 * headings along its parent chain (`## dev-workflow`, `### bridge`, `#### orchestrate`; deeper, bold lead-ins on
 * bullets). Under each feat: its doc's gist, a bullet per commit of its own, its doc's `## Diagram` (mermaid on GitHub;
 * an uploaded image, from `images`, on Azure DevOps, which renders no mermaid) and its `## Proof` images. Commits under
 * no feat go last, as Other. The cap is the host's: 3950 characters on Azure DevOps, 65486 on GitHub. Over the cap, the
 * effort root's part (`about`) gives way first, before any change is trimmed: its PRs, merged first, from the repo
 * listing the most (each repo's header and counts stay), then its goals' lines, then its goals, then the repos'
 * headers into one "…and N more repos" line, down to its gist. Then it trims: commit lines, then gists (from the end), then
 * each diagram and proof becomes a link to the doc holding it; headings stay. Only if that still won't fit are whole feats cut from
 * the end (`truncated`). Never the overview: an overview (or an effort's gist) that leaves no room is an `overflow`, with why. Never says
 * "draft": the pilot publishes the PR as it is.
 */
export function compose(o: {
	effort?: string | null;
	branch: string;
	target: string;
	subjects: string[];
	shortstat: string;
	dirstat: string;
	gists?: Record<string, string>;
	parents?: Record<string, string>;
	overview?: string | null;
	/** Each feat's doc path, diagram and proof, by name. */
	pictures?: Record<string, FeatPictures>;
	/** Where a doc on the branch opens, for the links a trimmed diagram or proof becomes. */
	docUrl?: (path: string) => string | null;
	/** The host: `ado` shows diagrams as the uploaded `images` (by source hash), else links to their docs. */
	host?: "github" | "ado";
	images?: Record<string, string>;
	/** The effort root's gist, goals and scope PRs: above the changes when it has goals or PRs. */
	about?: EffortAbout | null;
	/** The host's limit on a description (tests set a small one); else Azure DevOps's or GitHub's. The cap is 50 below. */
	limit?: number;
}): Composed {
	const groups = new Map<string, string[]>();
	for (const s of o.subjects) {
		if (isRecord(s)) continue;
		const f = featOf(s);
		const k = f ? f.feat : "";
		groups.set(k, [...(groups.get(k) ?? []), f ? f.text : s]);
	}
	const feats = [...groups.keys()].filter(Boolean);
	const leaves = [...new Set(feats.map((f) => f.split(".")[0]!))];
	const shown = leaves.slice(0, 5);
	const more = leaves.length - shown.length;
	const who = o.effort ? `effort ${o.effort}` : o.branch;
	const title = !groups.size
		? `${who}: no changes from ${o.target}`
		: `${who}: ${shown.join(", ") || "changes"}${more > 0 ? ` and ${more} more` : ""}`;

	const overview = (o.overview ?? "").trim();
	const ov = overview ? [OVERVIEW_OPEN, overview, OVERVIEW_CLOSE, ""] : [];
	let top = [...ov, ...(o.about ? aboutLines(o.about) : [])];
	const head = [`Changes on \`${o.branch}\` not yet on \`${o.target}\`${o.shortstat.trim() ? ` (${o.shortstat.trim()})` : ""}, by feat:`, ""];
	if (!groups.size) head.push(`Nothing to merge: \`${o.branch}\` holds no change that \`${o.target}\` lacks.`, "");
	// Each feat under its parent chain's headings, in the order feats first appear; commits under no feat last, as Other.
	const entry = (k: string, path: string[]): Entry => {
		const pic = (k && o.pictures?.[k]) || {};
		const doc = pic.path ? (o.docUrl?.(pic.path) ?? null) : null;
		return {
			path,
			...(k && o.gists?.[k] ? { gist: clip(o.gists[k]!, GIST_MAX) } : {}),
			lines: groups.get(k)!.map((s) => clip(s, LINE_MAX)),
			...(pic.diagram ? { diagram: pic.diagram } : {}),
			...(pic.proof?.length ? { proof: pic.proof } : {}),
			doc,
		};
	};
	const entries: Entry[] = feats.map((k) => entry(k, featPath(k, o.parents)));
	if (groups.has("")) entries.push(entry("", ["Other"]));
	const d: Draw = { host: o.host ?? "github", images: o.images ?? {} };
	const ado = d.host === "ado";
	const limit = o.limit ?? (ado ? ADO_LIMIT : GITHUB_LIMIT);
	const max = limit - 50;
	const tail: string[] = [];
	const where = o.dirstat
		.split("\n")
		.map((l) => l.trim().match(/^([\d.]+%)\s+(.+)$/))
		.filter((m): m is RegExpMatchArray => !!m);
	if (where.length) tail.push(`Where: ${where.map((m) => `\`${m[2]}\` ${m[1]}`).join(", ")} of the files changed.`, "");
	tail.push(`${overview ? "Everything below the overview is updated" : "Updated"} by \`katy:pr --ensure\` whenever \`${o.branch}\` is pushed.${o.about ? ` The goals and pull requests come from the effort's root, \`${o.about.root}\`: edit them there.` : ""}`);

	const trimmed: Trimmed = { lines: 0, gists: 0, diagrams: 0, proofs: 0 };
	const join = (items: Item[], cut = 0) => {
		const note = trimNote(trimmed, cut, limit);
		return [...top, ...head, ...items.map((i) => i.text), ...(note ? [note, ""] : []), ...tail].join("\n");
	};
	let items = render(entries, d);
	// The changes are the PR's core: over the cap, the effort's part gives way before any of them is trimmed, in its own
	// order (`shrink`: PRs, merged first, then goals lines, then goals), down to its gist if need be.
	if (o.about && join(items).length > max)
		for (const a of shrink(o.about)) {
			top = [...ov, ...aboutLines(a)];
			if (join(items).length <= max) break;
		}
	let body = join(items);
	let truncated = 0;
	if (body.length > max) {
		const fixed = join([]).length;
		if (fixed + 80 > max) {
			// Name what takes the room: the overview, unless shortening it alone can't make room; then the effort's part.
			const over = fixed + 80 - max;
			const part = top.slice(ov.length).join("\n").length;
			const overflow =
				!o.about || overview.length >= over
					? `the overview is ${overview.length} characters, leaving no room for the changes under the ${max}-character cap: shorten it to at most ${Math.max(0, overview.length - over)}`
					: `the effort's part (its gist and pull requests, from \`${o.about.root}\`) is ${part} characters${overview ? ` and the overview ${overview.length}` : ""}, leaving no room for the changes under the ${max}-character cap: shorten the effort's gist${overview ? " or the overview" : ""} by ${over} characters`;
			return { title: title.slice(0, 250), body, truncated: 0, overflow };
		}
		// Trim by kind, each from the end: prose first (commit lines, then gists), then diagrams and proof become links.
		const count: Record<string, keyof Trimmed> = { line: "lines", gist: "gists", diagram: "diagrams", proof: "proofs" };
		const trim = (list: Item[], kind: Item["kind"], fits: () => boolean) => {
			for (let i = list.length - 1; i >= 0 && !fits(); i--) {
				const it = list[i]!;
				if (it.kind !== kind || it.alt === undefined) continue;
				list[i] = it.alt === null ? { kind: "blank", text: "\u0000" } : { kind: "head", text: it.alt };
				trimmed[count[kind]!]++;
			}
			return list.filter((x) => x.text !== "\u0000");
		};
		const fits = (list: Item[]) => () => join(list.filter((x) => x.text !== "\u0000")).length <= max;
		for (const kind of ["line", "gist", "diagram", "proof"] as const) {
			if (join(items).length <= max) break;
			items = trim(items, kind, fits(items));
		}
		body = join(items);
		if (body.length > max) {
			// The last resort: whole feats from the end of the rendered order (headings left empty go with them), the rest
			// trimmed all the way, until they and the note fit.
			const order = rendered(entries);
			const kept = [...order];
			while (kept.length) {
				kept.pop();
				truncated = order.length - kept.length;
				const full = render(kept, d);
				trimmed.lines = full.filter((x) => x.kind === "line").length;
				trimmed.gists = full.filter((x) => x.kind === "gist").length;
				trimmed.diagrams = full.filter((x) => x.kind === "diagram").length;
				trimmed.proofs = full.filter((x) => x.kind === "proof").length;
				items = full.flatMap((it): Item[] => (it.alt === undefined ? [it] : it.alt === null ? [] : [{ kind: "head", text: it.alt }]));
				body = join(items, truncated);
				if (body.length <= max) break;
			}
		}
	}
	const any = trimmed.lines + trimmed.gists + trimmed.diagrams + trimmed.proofs;
	return { title: title.slice(0, 250), body, truncated, ...(any ? { trimmed } : {}) };
}

const norm = (s: string | undefined) => (s ?? "").replace(/\r\n/g, "\n").trim();

/**
 * Another shared branch (`nosedive/pilot/*`, `nosedive/effort/*`) that holds most of this branch's commits the trunk
 * lacks: a teammate who branched from it. Its own PR already carries them, so a PR from this branch would duplicate it.
 * Null when none holds more than half. Fetches those branches into `refs/remotes/origin/`.
 */
export async function mostlyOther(o: { main: string; remote: string; target: string; branch: string }): Promise<{ branch: string; shared: number; total: number } | null> {
	const range = `origin/${o.target}..origin/${o.branch}`;
	const total = Number((await git(o.main, ["rev-list", "--count", "--no-merges", range])).stdout.trim()) || 0;
	if (!total) return null;
	const heads = (await git(o.main, ["ls-remote", "--heads", o.remote, "refs/heads/nosedive/pilot/*", "refs/heads/nosedive/effort/*"])).stdout
		.split("\n")
		.map((l) => l.split(/\s+/)[1] ?? "")
		.map((r) => r.replace(/^refs\/heads\//, ""))
		.filter((b) => b && b !== o.branch && !b.startsWith(`${o.branch}/`) && !o.branch.startsWith(`${b}/`));
	let best: { branch: string; shared: number; total: number } | null = null;
	for (const b of heads) {
		if ((await git(o.main, ["fetch", "-q", o.remote, `+refs/heads/${b}:refs/remotes/origin/${b}`])).code !== 0) continue;
		const rest = Number((await git(o.main, ["rev-list", "--count", "--no-merges", range, `^origin/${b}`])).stdout.trim());
		if (!Number.isFinite(rest)) continue;
		const shared = total - rest;
		if (shared * 2 > total && (!best || shared > best.shared)) best = { branch: b, shared, total };
	}
	return best;
}

/**
 * Makes sure the branch's PR into the trunk exists and says what the branch holds: fetches both, composes the title and
 * description from the branch's commits and diff against the trunk (the overview kept, or set), then creates the PR as a
 * draft when none is open (unless there is nothing to merge, or most of it is another shared branch's), or sets an open
 * one's title and description when they differ. Never merges, closes or publishes a PR, and never pushes.
 */
export async function ensurePr(o: EnsureOpts): Promise<EnsureResult> {
	const p = o.provider;
	const branch = o.branch;
	const target = await trunkOf(o.main);
	const base: EnsureResult = { status: "unknown", action: "failed", provider: p.name, branch, target, commits: 0 };
	const remote = o.remote ?? "origin";
	const fetched = await git(o.main, ["fetch", "-q", remote, `+refs/heads/${target}:refs/remotes/origin/${target}`, `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
	if (fetched.code !== 0) return { ...base, hint: `couldn't fetch ${target} and ${branch} from ${remote} (is ${branch} pushed?): ${why(fetched)}` };
	const range = `origin/${target}..origin/${branch}`;
	const subjects = (await git(o.main, ["log", "--no-merges", "--reverse", "--format=%s", range])).stdout.split("\n").filter(Boolean);
	const shortstat = (await git(o.main, ["diff", "--shortstat", `origin/${target}...origin/${branch}`])).stdout;
	const dirstat = (await git(o.main, ["diff", "--dirstat=files,10", `origin/${target}...origin/${branch}`])).stdout;
	const { gist: gists, parent: parents, path: paths } = await featDocs(o.main, `origin/${branch}`);
	const pictures = await featPictures(o.main, `origin/${branch}`, paths, subjects);
	const commits = subjects.length;
	const ado = p.origin.host === "ado";
	const about = o.root ? await effortAbout(o.main, `origin/${branch}`, o.root, (path) => docUrl(p.origin, branch, path), o.run ?? runCmd) : null;

	const pr = await p.find(branch, target);
	// Azure DevOps's PR list cuts a description at 400 characters: read the whole one, for its overview and to compare.
	if (pr.status === "open" && ado && pr.id) {
		const whole = await p.description(pr.id);
		if (!whole.ok) return { ...base, status: "open", id: pr.id, hint: whole.hint };
		pr.body = whole.body;
	}
	const given = o.overview ?? overviewOf(pr.body);
	// Azure DevOps renders no mermaid: each diagram (a feat's, or one in the overview) is drawn and uploaded to the PR
	// once, and found again by its source's hash in the description's image alt text on every later run.
	const images = diagramImages(pr.body);
	const notes = new Set<string>();
	const sources = () => [...Object.values(pictures).flatMap((x) => (x.diagram ? [x.diagram] : [])), ...mermaidBlocks(given ?? "").map((b) => b.source)];
	/**
	 * The diagrams the description will show as images: composed with a stand-in upload URL (of the real one's length)
	 * for each one not drawn yet, those still images after the cap's trimming. A diagram trimmed to a link is never drawn.
	 */
	const kept = (id: string) => {
		if (p.origin.host !== "ado") return [];
		const at = `https://dev.azure.com/${encodeURIComponent(p.origin.org)}/${encodeURIComponent(p.origin.project)}/_apis/git/repositories/${encodeURIComponent(p.origin.repo)}/pullRequests/${id}/attachments/`;
		const guess = { ...images };
		for (const source of sources()) guess[diagramHash(source)] ??= `${at}00000000-diagram-${diagramHash(source)}.png`;
		const { body } = describe(guess);
		return [...new Set(sources())].filter((source) => body.includes(`d-${diagramHash(source)}](`));
	};
	const draw = async (id: string | undefined) => {
		if (!ado || o.dryRun || !id) return false;
		let drew = false;
		const render = o.renderer ?? mmdcRenderer();
		for (const source of kept(id)) {
			const h = diagramHash(source);
			if (images[h]) continue;
			const r = await render(source);
			if (!r.ok) {
				notes.add(r.hint);
				continue;
			}
			try {
				images[h] = (await p.upload(id, `diagram-${h}.png`, r.bytes)).url;
				drew = true;
			} catch (e) {
				notes.add((e as Error).message);
			}
		}
		return drew;
	};
	/** The overview as the host shows it: on Azure DevOps, each mermaid block an uploaded image once there is one. */
	const shown = (imgs: Record<string, string>) => (ado && given ? mermaidBlocks(given).reduce((t, b) => (imgs[diagramHash(b.source)] ? t.replace(b.fence, `![diagram d-${diagramHash(b.source)}](${imgs[diagramHash(b.source)]})`) : t), given) : given);
	const describe = (imgs = images) => compose({ branch, target, effort: o.effort ?? null, subjects, shortstat, dirstat, gists, parents, overview: shown(imgs), pictures, docUrl: (path) => docUrl(p.origin, branch, path), host: ado ? "ado" : "github", images: imgs, about });
	if (pr.status === "open") await draw(pr.id);
	let { title, body, truncated, trimmed, overflow } = describe();
	const out = (r: Pr, action: EnsureAction, hint?: string): EnsureResult => {
		const said = [hint, ...notes].filter(Boolean).join("; ");
		return {
			status: r.status,
			action,
			provider: p.name,
			...(r.id ? { id: r.id } : {}),
			...(r.url ? { url: r.url } : {}),
			...(r.title !== undefined ? { title: r.title } : {}),
			...(r.draft !== undefined ? { draft: r.draft } : {}),
			branch,
			target,
			commits,
			...(truncated ? { truncated } : {}),
			...(said ? { hint: said } : {}),
			...(o.dryRun ? { body } : {}),
		};
	};
	if (pr.status === "unknown") return out(pr, "failed", pr.hint);
	if (overflow) return out(pr, "failed", overflow);
	const cutOf = () => {
		const t = trimmed ? trimNote(trimmed, truncated, ado ? ADO_LIMIT : GITHUB_LIMIT) : truncated ? trimNote({ lines: 0, gists: 0, diagrams: 0, proofs: 0 }, truncated, ado ? ADO_LIMIT : GITHUB_LIMIT) : null;
		return t ? t.replace(/^Trimmed to keep the description under (\d+) characters: (.*)\.$/, "trimmed to keep the description under $1 characters: $2") : undefined;
	};

	if (pr.status === "none") {
		if (!commits) return out(pr, "nothing-to-merge", `${branch} has nothing ${target} lacks: no PR made`);
		const other = await mostlyOther({ main: o.main, remote, target, branch });
		if (other)
			return out(pr, "refused", `${other.shared} of ${branch}'s ${other.total} commits not on ${target} are ${other.branch}'s, whose own PR into ${target} carries them: no PR made, so it won't duplicate that one. Run it again once that PR merges (and the trunk is brought in).`);
		if (o.dryRun) return out({ ...pr, title, draft: true }, "would-create", cutOf());
		const made = await p.create(branch, target, title, body);
		if (!made.ok) return out(pr, "failed", made.hint);
		// Azure DevOps uploads to a PR: only now can its diagrams be drawn, then the description set with them.
		if (await draw(made.id)) {
			({ title, body, truncated, trimmed } = describe());
			const done = await p.update(made.id ?? "", title, body);
			if (!done.ok) notes.add(done.hint);
		}
		const again = await p.find(branch, target);
		if (again.status === "open") return out(again, "created", cutOf());
		// Made, but not listed yet: say what create printed.
		return out({ status: "open", checkedAt: pr.checkedAt, id: made.id ?? "", url: made.url ?? "", title, draft: true }, "created", cutOf());
	}

	if (norm(pr.title) === norm(title) && norm(pr.body) === norm(body)) return out(pr, "unchanged", cutOf());
	if (o.dryRun) return out({ ...pr, title }, "would-update", cutOf());
	const done = await p.update(pr.id ?? "", title, body);
	if (!done.ok) return out(pr, "failed", done.hint);
	return out({ ...pr, title }, "updated", cutOf());
}

/**
 * The pictures of the feats the branch's commits name: each one's doc path, and its `## Diagram` and `## Proof` as
 * `picturesOf` reads them, from the doc on `rev`. One `git show` per feat with a doc.
 */
export async function featPictures(main: string, rev: string, paths: Record<string, string>, subjects: string[]): Promise<Record<string, FeatPictures>> {
	const out: Record<string, FeatPictures> = {};
	const names = new Set(subjects.filter((s) => !isRecord(s)).flatMap((s) => featOf(s)?.feat ?? []));
	for (const name of names) {
		const path = paths[name];
		if (!path) continue;
		const r = await git(main, ["show", `${rev}:${path}`]);
		out[name] = { path, ...(r.code === 0 ? picturesOf(r.stdout) : {}) };
	}
	return out;
}

/** What the feat lines read from the kb on the branch: each doc's gist and parent feat, by name (dives left out). */
export type FeatDocs = { gist: Record<string, string>; parent: Record<string, string>; path: Record<string, string> };

/**
 * Each kb doc's gist and parent on `rev`, by name (dives left out): a doc's parent is the one its `parent.feat` link
 * names, else one that links it as a feat (`child.feat`, `shaped.feat`, …). One `git grep`, so it stays cheap.
 */
export async function featDocs(main: string, rev: string): Promise<FeatDocs> {
	const r = await git(main, ["grep", "-E", "^(kind|name|gist): |^  - kb/[^ ]+\\.md:$|^      rel: ", rev, "--", "kb/*.md"]);
	const docs = new Map<string, Record<string, string>>();
	const up = new Map<string, string>();
	const down: [string, string][] = [];
	let last: { file: string; to: string } | null = null;
	for (const l of r.stdout.split("\n")) {
		const m = l.match(/^[^:]+:(kb\/[^:]+\.md):(.*)$/);
		if (!m) continue;
		const [file, text] = [m[1]!, m[2]!];
		const field = text.match(/^(kind|name|gist): (.*)$/);
		if (field) {
			const d = docs.get(file) ?? {};
			if (!(field[1]! in d)) d[field[1]!] = unquote(field[2]!);
			docs.set(file, d);
			continue;
		}
		const link = text.match(/^ {2}- (kb\/[^ ]+\.md):$/);
		if (link) {
			last = { file, to: link[1]! };
			continue;
		}
		const rel = text.match(/^ {6}rel: (\S+)$/);
		if (rel && last?.file === file) {
			if (rel[1] === "parent.feat") up.set(file, last.to);
			else if (/\.feat$/.test(rel[1]!)) down.push([file, last.to]);
		}
		last = null;
	}
	for (const [from, to] of down) if (!up.has(to)) up.set(to, from);
	const out: FeatDocs = { gist: {}, parent: {}, path: {} };
	for (const [file, d] of docs) {
		if (!d.name || /dive$/.test(d.kind ?? "")) continue;
		out.path[d.name] ??= file;
		if (d.gist) out.gist[d.name] ??= d.gist;
		// The hero (or a base) is every tree's root, not a header.
		const pd = docs.get(up.get(file) ?? "");
		if (pd?.name && pd.name !== d.name && !/(^|:)(hero|base)$/.test(pd.kind ?? "")) out.parent[d.name] ??= pd.name;
	}
	return out;
}

/**
 * The headers a feat sits under, top first, its own last: its parent chain in the kb (each doc's leaf, the name's first
 * segment); a feat with no parent there (a dropped one) goes under its name's nearest ancestor that has one, else its
 * leaf-first name read backwards (`orchestrate.bridge.dev-workflow`: dev-workflow, bridge, orchestrate).
 */
export function featPath(name: string, parent: Record<string, string> = {}): string[] {
	if (!parent[name]) {
		const segs = name.split(".");
		for (let i = 1; i < segs.length; i++) {
			const up = segs.slice(i).join(".");
			if (parent[up]) return [...featPath(up, parent), ...segs.slice(0, i).reverse()];
		}
	}
	const chain = [name];
	while (chain.length < 12) {
		const p = parent[chain[chain.length - 1]!];
		if (!p || chain.includes(p)) break;
		chain.push(p);
	}
	if (chain.length === 1) return name.split(".").reverse();
	return chain.reverse().map((n) => n.split(".")[0]!);
}

/** A YAML scalar's text, its quotes undone. */
const unquote = (v: string) => {
	const t = v.trim();
	if (t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
	if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
	return t;
};

