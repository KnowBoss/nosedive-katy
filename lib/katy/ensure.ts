import { createHash } from "node:crypto";
import { basename, posix } from "node:path";
import { git, trunkOf, why } from "./gitx.ts";
import { type DiagramRenderer, mmdcRenderer } from "./diagram.ts";
import { anyGithub, docLink, docUrl, parseOrigin, parsePrUrl, type Pr, type PrProvider, runCmd, type Runner } from "./pr.ts";
import { currentWorkPrs } from "./effort-root.ts";

// katy:pr --ensure (ported from an earlier bridge cape's --ensure-pr): the current effort's PR into the trunk
// exists, and its title and description say what the branch holds now. An effort's description is its root doc's body,
// links made absolute, with a count line per repo its current iteration's work PRs are in, refused when over the host's
// cap (3950 characters on Azure DevOps, 65486 on GitHub); a branch with no effort root gets the orchestrator's
// overview, kept between its markers, then the branch's feats under nested headers along their parent chain, trimmed
// to the cap.

export type EnsureAction = "created" | "updated" | "unchanged" | "would-create" | "would-update" | "nothing-to-merge" | "hero-mode" | "refused" | "too-long" | "failed";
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
	/** An effort's description: its length, the host's cap, and how much to cut from the root doc (`too-long` when over). */
	length?: number;
	cap?: number;
	cut?: number;
};
export type EnsureOpts = {
	/** The hero's main checkout. */
	main: string;
	/** The branch the PR comes from, and the effort it is (the title names it); absent effort: the branch alone. */
	branch: string;
	effort?: string | null;
	/** The effort root's path: its body (as on the pushed branch) and its current iteration's work PR counts describe it. */
	root?: string | null;
	/**
	 * The iteration the PR lands (the one the checkout records to, or the one being closed); else the root's
	 * `meta.current-iteration`. With one and a root to read, the title is `<effort title>: iteration <n>` (`iterationTitle`).
	 */
	iteration?: number | null;
	/** Runs gh and az for the work PRs' states (tests pass a fake); else the real CLIs. */
	run?: Runner;
	/** The host, gh or az (tests pass a fake runner to one). */
	provider: PrProvider;
	/** Looks up and composes, but creates and edits nothing. */
	dryRun?: boolean;
	/** Where git fetches from; else origin. */
	remote?: string;
	/** The overview to put at the top of a description with no effort root (`""` clears it); absent, the PR's current one is kept. */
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

/** A PR the effort drives in another repo (a work PR): its URL, and its state where the host could tell. */
export type WorkPr = { url: string; state?: "merged" | "open" | "draft" | "closed" };
/** How long a provider may take to say a work PR's state before its link goes alone (the CLI is killed then). */
export const STATE_TIMEOUT_MS = 15_000;
/** How many work PRs' states are asked at once, and at most in all: the rest go as links alone. */
export const STATE_CONCURRENCY = 6;
export const STATE_LOOKUPS = 40;
/** How long all the work PRs' states may take together: any still unknown then goes as a link alone. */
export const STATE_DEADLINE_MS = 30_000;
/** A URL the description links as it is: https, and nothing that would end or break a markdown link. */
const SAFE_URL = /^https:\/\/[^\s()[\]<>]+$/;

/** A PR URL's repo as a key: `github <host>/<owner>/<repo>` or `ado <org>/<project>/<repo>`, lowercased. */
const repoKey = (o: { host: "github"; hostname?: string; owner: string; repo: string } | { host: "ado"; org: string; project: string; repo: string }) =>
	(o.host === "github" ? `github ${o.hostname ?? "github.com"}/${o.owner}/${o.repo}` : `ado ${o.org}/${o.project}/${o.repo}`).toLowerCase();

/** A work PR katy can read (parsePrUrl takes it): its canonical URL, the only form gh or az is ever asked about; else null. */
function readablePr(url: string, env: NodeJS.ProcessEnv): { pr: string; key: string; repo: string } | null {
	try {
		const { pr, ref } = parsePrUrl(url, env);
		return { pr, key: repoKey(ref.host === "ado" ? { host: "ado", org: ref.org, project: ref.project, repo: ref.repo } : { host: "github", hostname: ref.hostname, owner: ref.owner, repo: ref.repo }), repo: ref.repo };
	} catch {
		return null;
	}
}

/**
 * The current iteration's `work-prs` grouped by the repo each URL names (parsePrUrl), in the order first listed: each
 * group's `key` (repoKey), its repo's name from the URL (`repo`) and its URLs, each once and only https ones with nothing
 * that would break a markdown link; `asked` maps each URL katy can read to its canonical URL. A URL parsePrUrl doesn't
 * take (a host it doesn't read, a malformed one) goes in a group of its host as written, never throws, and is never
 * asked about: its state stays unknown.
 */
export function workPrGroups(urls: string[], env: NodeJS.ProcessEnv = process.env): { key: string; repo: string; prs: string[]; asked: Map<string, string> }[] {
	const groups = new Map<string, { key: string; repo: string; prs: string[]; asked: Map<string, string> }>();
	for (const url of new Set(urls)) {
		if (!SAFE_URL.test(url)) continue;
		const read = readablePr(url, env);
		// The host as written (`https://<host>[:<port>]/…`), without parsing: a URL `new URL` refuses can't stop the description.
		const host = read ? null : (url.match(/^https:\/\/([^/:?#]+)/)?.[1] ?? "unknown").toLowerCase();
		const key = read ? read.key : `other ${host}`;
		const g = groups.get(key) ?? { key, repo: read ? read.repo : host!, prs: [], asked: new Map<string, string>() };
		g.prs.push(url);
		if (read) g.asked.set(url, read.pr);
		groups.set(key, g);
	}
	return [...groups.values()];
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

/** A host's word for a PR's state, as a work PR's. */
const ghState = (j: { state?: string; isDraft?: boolean; mergedAt?: string | null } | null | undefined): WorkPr["state"] =>
	!j ? undefined : j.mergedAt || j.state === "MERGED" ? "merged" : j.state === "CLOSED" ? "closed" : j.state === "OPEN" ? (j.isDraft ? "draft" : "open") : undefined;

/**
 * A PR's state from its host: `gh pr view` for a github.com URL, `az repos pr show` for an Azure DevOps one, the CLI
 * killed after `ms`. Undefined for another host, a failed or unreadable call: the link then goes alone.
 */
export async function prStateOf(url: string, run: Runner, ms = STATE_TIMEOUT_MS): Promise<WorkPr["state"]> {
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
function repoBatches(urls: string[]): { urls: string[]; ask: (run: Runner, ms: number) => Promise<Map<string, WorkPr["state"]>> }[] {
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
					if (!nums.length) return new Map<string, WorkPr["state"]>();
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
export async function prStates(urls: string[], run: Runner, ms = STATE_TIMEOUT_MS, deadline = STATE_DEADLINE_MS): Promise<Map<string, WorkPr["state"]>> {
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
	const out = new Map<string, WorkPr["state"]>();
	const work = async () => {
		await pool(repoBatches(unique), async (b) => {
			const got = await timed((left) => b.ask(run, left), new Map<string, WorkPr["state"]>());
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

/** A doc's front matter `name:`, its YAML scalar unquoted; undefined when it has none. */
function nameOf(front: string): string | undefined {
	const raw = front.match(/^name:[ \t]*(.+?)[ \t]*$/m)?.[1];
	const name = raw && (/^".*"$/.test(raw) ? raw.slice(1, -1).replace(/\\"/g, '"') : /^'.*'$/.test(raw) ? raw.slice(1, -1).replace(/''/g, "'") : raw).trim();
	return name || undefined;
}

/**
 * The hero's repo docs on `rev` (`.nosedive/repos/*.md`) by the repos they name: each doc's `name`, keyed (repoKey) by
 * every URL its front matter gives (`meta.url`, `meta.remotes`' values) that parseOrigin reads (github.com or Azure
 * DevOps), else as any GitHub host (anyGithub, a GitHub Enterprise remote), keyed by its host as a PR URL is, the first
 * doc winning. What a work PR group is called when its repo has a doc.
 */
async function repoDocNames(main: string, rev: string): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	const list = await git(main, ["ls-tree", "--name-only", `${rev}:.nosedive/repos`]);
	if (list.code !== 0) return out;
	for (const file of list.stdout.split("\n").filter((f) => f.endsWith(".md"))) {
		const r = await git(main, ["show", `${rev}:.nosedive/repos/${file}`]);
		if (r.code !== 0) continue;
		const front = r.stdout.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---(\n|$)/)?.[1] ?? "";
		const name = nameOf(front);
		if (!name) continue;
		for (const m of front.matchAll(/^[ \t]+[\w.-]+:[ \t]*["']?((?:https?|ssh):\/\/[^\s"']+|[\w.-]+@[\w.-]+:[^\s"']+)["']?[ \t]*$/gm)) {
			const o = parseOrigin(m[1]!) ?? anyGithub(m[1]!);
			const key = o && repoKey(o.host === "ado" ? o : { host: "github", hostname: o.hostname ?? "github.com", owner: o.owner, repo: o.repo });
			if (key && !out.has(key)) out.set(key, name);
		}
	}
	return out;
}

/** A repo name as plain text in a bold label: markdown's own characters escaped. */
const mdText = (s: string) => s.replace(/[\\`*_[\]<>#|~]/g, "\\$&");

/** A repo's header: its name and its PRs' count by state (unknown ones last), or just their count with no state known. */
function repoHeader(repo: string, links: WorkPr[]): string {
	const n = (s: WorkPr["state"]) => links.filter((l) => l.state === s).length;
	const counts = (["merged", "open", "draft", "closed"] as const).filter((s) => n(s)).map((s) => `${n(s)} ${s}`);
	if (counts.length && n(undefined)) counts.push(`${n(undefined)} unknown`);
	return `**${mdText(repo)}**: ${counts.length ? counts.join(" · ") : `${links.length} PR${links.length === 1 ? "" : "s"}`}`;
}

/** A repo's line under an effort's description: its name, and its PRs with each one's state where the host told. */
export type RepoCount = { repo: string; links: WorkPr[] };

/** The cap a description is held to on a host: 50 below its limit (3950 on Azure DevOps, 65486 on GitHub). */
export const capOf = (host: "github" | "ado") => (host === "ado" ? BODY_MAX : GITHUB_BODY_MAX);

/** A description's length against the host's cap: `cut`, how many characters to cut for it to fit (0 when it fits). */
export type LengthCheck = { length: number; cap: number; cut: number };

/** Whether a description fits the host's cap, in UTF-16 units (JavaScript's length, what the hosts count). */
export function checkLength(body: string, host: "github" | "ado"): LengthCheck {
	const cap = capOf(host);
	return { length: body.length, cap, cut: Math.max(0, body.length - cap) };
}

/**
 * Where a doc in the repo opens on the PR's host: its page (`fragment` without its `#`, the heading to open at; `query`
 * without its `?`, kept as written, such as `plain=1`), or,
 * with `raw`, its bytes, for an image; null to leave the link as written.
 */
export type DocLink = (path: string, o?: { fragment?: string; query?: string; raw?: boolean }) => string | null;

/** A link destination as the host should open it: a relative path made the doc's URL on the branch; null to leave it. */
function absoluteTarget(target: string, root: string, link: DocLink, raw = false): string | null {
	if (/^[a-z][\w+.-]*:/i.test(target) || target.startsWith("#") || target.startsWith("//")) return null;
	const m = target.match(/^([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/);
	if (!m?.[1]) return null;
	let file = m[1];
	try {
		file = decodeURI(file);
	} catch {}
	const path = file.startsWith("/") ? posix.normalize(file.slice(1)) : posix.normalize(posix.join(posix.dirname(root), file));
	if (path === "." || path.startsWith("../") || path === "..") return null;
	return link(path, { ...(m[3] ? { fragment: m[3] } : {}), ...(m[2] ? { query: m[2] } : {}), ...(raw ? { raw } : {}) });
}

/** A destination fit to write bare: one with whitespace, angle brackets or unbalanced parentheses goes in `<…>`. */
function destination(url: string): string {
	let depth = 0;
	for (const c of url) {
		if (c === "(") depth++;
		else if (c === ")" && --depth < 0) break;
	}
	return /[\s<>]/.test(url) || depth !== 0 ? `<${url.replace(/[<>]/g, (c) => encodeURIComponent(c))}>` : url;
}

/** The end of a link's `(destination "title")` that opens at `at` (just past its `(`), with the destination; null when it isn't one. */
function linkTail(t: string, at: number): { dest: string; end: number; destAt: number; destEnd: number } | null {
	let i = at;
	while (t[i] === " " || t[i] === "\t") i++;
	const destAt = i;
	let dest: string;
	if (t[i] === "<") {
		const close = t.indexOf(">", i);
		if (close < 0 || /[\n<]/.test(t.slice(i + 1, close))) return null;
		dest = t.slice(i + 1, close);
		i = close + 1;
	} else {
		let depth = 0;
		while (i < t.length && !/\s/.test(t[i]!)) {
			if (t[i] === "\\") i++;
			else if (t[i] === "(") depth++;
			else if (t[i] === ")") {
				if (depth === 0) break;
				depth--;
			}
			i++;
		}
		if (depth) return null;
		dest = t.slice(destAt, i);
	}
	const destEnd = i;
	while (t[i] === " " || t[i] === "\t") i++;
	const close = { '"': '"', "'": "'", "(": ")" }[t[i] as '"' | "'" | "("];
	if (close && i > destEnd) {
		const e = t.indexOf(close, i + 1);
		if (e < 0) return null;
		i = e + 1;
		while (t[i] === " " || t[i] === "\t") i++;
	}
	return t[i] === ")" ? { dest, end: i + 1, destAt, destEnd } : null;
}

/** Where the code span opening at `at` (a run of backticks) ends: past its closing run, else past the opening run alone. */
function codeSpanEnd(line: string, at: number): number {
	const run = line.slice(at).match(/^`+/)![0];
	const close = line.slice(at + run.length).search(new RegExp(`(?<!\`)${run}(?!\`)`));
	return close < 0 ? at + run.length : at + run.length + close + run.length;
}

/** A line's inline links and images (code spans left alone) with each relative destination rewritten by `to`. */
function inlineLinks(line: string, to: (dest: string, image: boolean) => string | null): string {
	let out = "";
	let i = 0;
	while (i < line.length) {
		const c = line[i]!;
		if (c === "`") {
			const end = codeSpanEnd(line, i);
			out += line.slice(i, end);
			i = end;
			continue;
		}
		if (c === "<") {
			// An HTML tag: its `href` (a page) and `src` (the file's bytes), never one in a code span (skipped above).
			const tag = line.slice(i).match(/^<(?:a|img|source|video|audio)\b[^>]*>/i);
			if (tag) {
				out += tag[0].replace(HTML_ATTR, (all, head: string, attr: string, eq: string, _q: string, dq?: string, sq?: string) => {
					const url = to(dq ?? sq ?? "", attr.toLowerCase() === "src");
					return url === null ? all : `${head}${attr}${eq}"${url.replace(/"/g, "%22")}"`;
				});
				i += tag[0].length;
				continue;
			}
		}
		if (c === "\\") {
			out += line.slice(i, i + 2);
			i += 2;
			continue;
		}
		if (c === "[") {
			// The label: brackets nest, and a code span or an escape inside it is skipped over.
			let depth = 0;
			let j = i;
			for (; j < line.length; j++) {
				if (line[j] === "\\") j++;
				else if (line[j] === "`") j = codeSpanEnd(line, j) - 1;
				else if (line[j] === "[") depth++;
				else if (line[j] === "]" && --depth === 0) break;
			}
			if (j < line.length && line[j + 1] === "(") {
				const tail = linkTail(line, j + 2);
				if (tail) {
					const image = line[i - 1] === "!";
					const label = inlineLinks(line.slice(i + 1, j), to);
					const url = to(tail.dest, image);
					out += `[${label}](${line.slice(j + 2, tail.destAt)}${url === null ? line.slice(tail.destAt, tail.destEnd) : destination(url)}${line.slice(tail.destEnd, tail.end)}`;
					i = tail.end;
					continue;
				}
			}
		}
		out += c;
		i++;
	}
	return out;
}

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

/** A list item's opener, and the column its content starts at. */
const LIST_ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(?=\S)/;

/** The HTML attributes that point somewhere: `href` opens a page, `src` loads the file itself. */
const HTML_ATTR = /(<(?:a|img|source|video|audio)\b[^>]*?\s)(href|src)(\s*=\s*)("([^"]*)"|'([^']*)')/gi;

/**
 * A markdown body's relative links made absolute on the branch (`link`), resolved from the doc at `root`, `/path` from
 * the repo's top: inline links (a destination in `<…>` too, spaces and all; balanced parentheses; a title in quotes or
 * parentheses), reference definitions (`[id]: path`, never a footnote's `[^id]:`), and `href`/`src` in inline HTML.
 * A page link opens the doc's page at its `#fragment`; an image (`![…](…)`, `src`) loads the file's raw bytes, where
 * the host has a URL for them (`link` answers null to leave it). Absolute links (any scheme), in-page `#` links and
 * paths outside the repo stay as written, as does everything in a fence (one inside a list item too), indented code
 * or a code span.
 */
export function absoluteLinks(body: string, root: string, link: DocLink): string {
	const text = body.replace(/\r\n?/g, "\n");
	const to = (dest: string, image: boolean) => absoluteTarget(dest, root, link, image);
	// Reference definitions only images use (`![alt][id]`, `![id][]`, `![id]`) load the file's bytes, as inline images do.
	const label = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
	const used = { image: new Set<string>(), link: new Set<string>() };
	for (const m of text.matchAll(/(!?)\[((?:[^[\]\n]|\[[^[\]\n]*\])*)\](?:\[([^[\]\n]*)\])?(?![(:])/g)) used[m[1] ? "image" : "link"].add(label(m[3] || m[2]!));
	let fence: { mark: string } | null = null;
	let item = 0; // the content column of the list item lines sit in, 0 outside one
	let prev: "blank" | "text" | "code" = "blank";
	return text
		.split("\n")
		.map((l) => {
			const at = indentOf(l);
			if (fence) {
				const f = l.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
				if (f && f[1]![0] === fence.mark[0] && f[1]!.length >= fence.mark.length) fence = null;
				return l;
			}
			if (!l.trim()) {
				if (prev !== "code") prev = "blank";
				return l;
			}
			const li = l.match(LIST_ITEM);
			const from = li ? indentOf(li[1]!) : at;
			// A line left of the list item's content, not an item itself, ends it (a lazy continuation stays in it).
			if (!li && item && at < item && prev === "blank") item = 0;
			const base = item && from >= item ? item : 0;
			if (!li && at >= base + 4 && prev !== "text") {
				prev = "code";
				return l;
			}
			if (li) item = from + li[2]!.length + Math.min(li[3]!.length, 4);
			const rest = li ? l.slice(li[0].length) : l;
			const f = rest.match(/^[ \t]*(`{3,}|~{3,})(.*)$/);
			if (f && (li || at - base <= 3) && !(f[1]![0] === "`" && f[2]!.includes("`"))) {
				fence = { mark: f[1]! };
				prev = "text";
				return l;
			}
			prev = "text";
			const def = l.match(/^( {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*)(<[^>\n]*>|\S+)(.*)$/);
			if (def) {
				const id = label(def[1]!.replace(/^ *\[|\]:[ \t]*$/g, ""));
				const url = to(def[2]!.replace(/^<(.*)>$/, "$1"), used.image.has(id) && !used.link.has(id));
				return url === null ? l : `${def[1]}${destination(url)}${def[3]}`;
			}
			return inlineLinks(l, to);
		})
		.join("\n");
}

/**
 * An effort PR's description: the effort root's markdown body as written, its front matter dropped and its relative
 * links made absolute (`absoluteLinks`), then one line per repo the current iteration's work PRs are in, its name and
 * its PRs' counts by state (`**tool**: 31 merged · 4 open · 2 draft`). Nothing is trimmed and nothing added:
 * `checkLength` says whether it fits.
 */
export function effortDescription(doc: string, o: { root: string; link: DocLink; scopes?: RepoCount[]; cap?: number; rootUrl?: string | null }): string {
	const body = doc.replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "").trim();
	const counts = (o.scopes ?? []).filter((s) => s.links.length).map((s) => repoHeader(s.repo, s.links));
	const full = [absoluteLinks(body, o.root, o.link), ...counts].filter(Boolean).join("\n\n");
	if (!o.cap || full.length <= o.cap || !o.rootUrl) return full;
	return summariseEffort(absoluteLinks(body, o.root, o.link), counts, { cap: o.cap, root: o.root, rootUrl: o.rootUrl });
}

/** The note that ends a summarised effort description: the full root's link, and the sections left out. */
export const summaryNote = (root: string, rootUrl: string, left: string[]) =>
	`This is a summary, to fit the host's limit: the full effort root is [${posix.basename(root)}](${rootUrl})${left.length ? `, with ${left.map((h) => `"${h}"`).join(", ")} too` : ""}.`;

/**
 * An effort root too long for the host's cap, summarised, never cut mid-line: its sections (`## ` headings, outside
 * fences) kept whole in order while they fit, the rest named in a closing note linking the full root on its branch, then
 * the repos' count lines. An opening section that can't fit whole keeps its paragraphs while they fit.
 */
export function summariseEffort(body: string, counts: string[], o: { cap: number; root: string; rootUrl: string }): string {
	const sections: string[][] = [[]];
	let fence: string | null = null;
	for (const line of body.split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
		if (f) fence = !fence ? f[0]! : f[0] === fence ? null : fence;
		if (!fence && !f && /^## /.test(line) && sections.at(-1)!.length) sections.push([]);
		sections.at(-1)!.push(line);
	}
	const text = (s: string[]) => s.join("\n").trim();
	const heading = (s: string[]) => s[0]!.replace(/^##\s+/, "").trim();
	const join = (kept: string[], left: string[]) => [...kept, summaryNote(o.root, o.rootUrl, left), ...counts].filter(Boolean).join("\n\n");
	const [first, ...rest] = sections;
	let kept: string[] = [];
	const left: string[] = [];
	// The opening section: whole when it fits with the note naming every later section, else paragraph by paragraph.
	const allLeft = rest.map(heading);
	if (join([text(first!)], allLeft).length <= o.cap) kept.push(text(first!));
	else {
		const paras: string[] = [];
		for (const p of text(first!).split(/\n{2,}/)) {
			if (join([...paras, p], allLeft).length > o.cap) break;
			paras.push(p);
		}
		kept = paras.length ? [paras.join("\n\n")] : [];
	}
	// Each later section kept when it fits with the note naming every section after it (the worst case), so the end fits.
	rest.forEach((s, i) => {
		if (join([...kept, text(s)], [...left, ...rest.slice(i + 1).map(heading)]).length <= o.cap) kept.push(text(s));
		else left.push(heading(s));
	});
	return join(kept, left);
}

/**
 * Renders the effort root `doc` (the file at `root`) as its PR's description: its current iteration's `work-prs`
 * (katy#340; scopes' `prs:` are never read) grouped by the repo each URL names (workPrGroups), asked of their hosts
 * (`prStates`, each call given up after `ms`, all after `deadline`; only the URLs parsePrUrl takes, by their canonical
 * URL), each group named by the repo doc on `rev` whose remote is that repo, else the repo's name from the URL.
 */
export async function renderEffort(o: { main: string; rev: string; root: string; doc: string; link: DocLink; run?: Runner; ms?: number; deadline?: number; cap?: number; rootUrl?: string | null }): Promise<string> {
	const groups = workPrGroups(currentWorkPrs(o.doc));
	// Asked a repo at a time, round the repos, so the lookups left after each repo's own call reach every repo.
	const asked = groups.map((g) => [...g.asked.values()]);
	const longest = Math.max(0, ...asked.map((a) => a.length));
	const states = longest ? await prStates(Array.from({ length: longest }, (_, i) => asked.flatMap((a) => a[i] ?? [])).flat(), o.run ?? runCmd, o.ms, o.deadline) : new Map<string, WorkPr["state"]>();
	const names = groups.length ? await repoDocNames(o.main, o.rev) : new Map<string, string>();
	const stateOf = (g: (typeof groups)[number], url: string) => (g.asked.has(url) ? states.get(g.asked.get(url)!) : undefined);
	const counted = groups.map((g) => ({ repo: names.get(g.key) ?? g.repo, links: g.prs.map((url): WorkPr => ({ url, ...(stateOf(g, url) ? { state: stateOf(g, url) } : {}) })) }));
	return effortDescription(o.doc, { root: o.root, link: o.link, scopes: counted, ...(o.cap ? { cap: o.cap } : {}), ...(o.rootUrl ? { rootUrl: o.rootUrl } : {}) });
}

/**
 * What a closing iteration brings (katy#340): its `work-prs`, each once in the order listed, with its state where the
 * host told (prStates, within its timeouts). Only a URL parsePrUrl takes is asked about, by its canonical URL; any other
 * is listed with no state.
 */
export async function withStates(urls: string[], run: Runner = runCmd, ms?: number, deadline?: number, env: NodeJS.ProcessEnv = process.env): Promise<WorkPr[]> {
	const unique = [...new Set(urls)];
	if (!unique.length) return [];
	const canonical = new Map(unique.flatMap((u) => { const r = readablePr(u, env); return r ? [[u, r.pr] as const] : []; }));
	const states = canonical.size ? await prStates([...new Set(canonical.values())], run, ms, deadline) : new Map<string, WorkPr["state"]>();
	return unique.map((url) => {
		const s = canonical.has(url) ? states.get(canonical.get(url)!) : undefined;
		return { url, ...(s ? { state: s } : {}) };
	});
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
 * no feat go last, as Other. The cap is the host's: 3950 characters on Azure DevOps, 65486 on GitHub. Over the cap, it
 * trims: commit lines, then gists (from the end), then each diagram and proof becomes a link to the doc holding it;
 * headings stay. Only if that still won't fit are whole feats cut from the end (`truncated`). Never the overview: an
 * overview that leaves no room is an `overflow`, with why. Never says "draft": the pilot publishes the PR as it is. An
 * effort's PR takes only its title from here: its description is the effort's root (`effortDescription`).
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
	tail.push(`${overview ? "Everything below the overview is updated" : "Updated"} by \`katy:pr --ensure\` whenever \`${o.branch}\` is pushed.`);

	const trimmed: Trimmed = { lines: 0, gists: 0, diagrams: 0, proofs: 0 };
	const join = (items: Item[], cut = 0) => {
		const note = trimNote(trimmed, cut, limit);
		return [...ov, ...head, ...items.map((i) => i.text), ...(note ? [note, ""] : []), ...tail].join("\n");
	};
	let items = render(entries, d);
	let body = join(items);
	let truncated = 0;
	if (body.length > max) {
		const fixed = join([]).length;
		if (fixed + 80 > max) {
			const over = fixed + 80 - max;
			const overflow = `the overview is ${overview.length} characters, leaving no room for the changes under the ${max}-character cap: shorten it to at most ${Math.max(0, overview.length - over)}`;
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

/** An effort root's front matter and body, CRLF read as LF. */
const splitDoc = (doc: string) => {
	const t = doc.replace(/\r\n/g, "\n");
	const m = t.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
	return { fm: m?.[1] ?? "", body: m ? t.slice(m[0].length) : t };
};

/** An effort's title: its root's first `# ` heading (outside a fence), else its name, else "Effort". */
export function effortTitle(doc: string, name?: string | null): string {
	let fence: string | null = null;
	for (const line of splitDoc(doc).body.split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
		if (f) {
			if (!fence) fence = f[0]!;
			else if (f[0] === fence) fence = null;
			continue;
		}
		if (fence) continue;
		const h = line.match(/^ {0,3}#[ \t]+(.+?)[ \t#]*$/)?.[1]?.trim();
		if (h) return h;
	}
	return name?.trim() || "Effort";
}

/**
 * The iteration an effort root records: `meta.current-iteration` (katy#324), a positive integer; else null. The old
 * `meta.iteration` is no longer read.
 */
export function rootIteration(doc: string): number | null {
	const { fm } = splitDoc(doc);
	for (const key of ["current-iteration"]) {
		const v = fm.match(new RegExp(`^ {2}${key}:\\s*["']?(\\d+)["']?\\s*$`, "m"))?.[1];
		const n = v ? Number(v) : NaN;
		if (Number.isSafeInteger(n) && n > 0) return n;
	}
	return null;
}

/** An effort PR's title, mechanical: `<effort title>: iteration <n>`. */
export const iterationTitle = (title: string, n: number) => `${title}: iteration ${n}`;

/**
 * Another shared branch (`nosedive/pilot/*`, `nosedive/katy/effort/*`, `nosedive/effort/*`) that holds most of this branch's commits the trunk
 * lacks: a teammate who branched from it. Its own PR already carries them, so a PR from this branch would duplicate it.
 * Null when none holds more than half. Fetches those branches into `refs/remotes/origin/`.
 */
export async function mostlyOther(o: { main: string; remote: string; target: string; branch: string }): Promise<{ branch: string; shared: number; total: number } | null> {
	const range = `origin/${o.target}..origin/${o.branch}`;
	const total = Number((await git(o.main, ["rev-list", "--count", "--no-merges", range])).stdout.trim()) || 0;
	if (!total) return null;
	const heads = (await git(o.main, ["ls-remote", "--heads", o.remote, "refs/heads/nosedive/pilot/*", "refs/heads/nosedive/katy/effort/*", "refs/heads/nosedive/effort/*"])).stdout
		.split("\n")
		.map((l) => l.split(/\s+/)[1] ?? "")
		.map((r) => r.replace(/^refs\/heads\//, ""))
		// The branch's own iterations (`<branch>.<n>`) take it by merge: theirs reach the trunk through this PR, never one of their own.
		.filter((b) => b && b !== o.branch && !b.startsWith(`${o.branch}/`) && !o.branch.startsWith(`${b}/`) && !/^[1-9]\d*$/.test(b.startsWith(`${o.branch}.`) ? b.slice(o.branch.length + 1) : ""));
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
 * Makes sure the branch's PR into the trunk exists and says what the branch holds: fetches both, composes the title from
 * the branch's commits and the description from the effort's root on the pushed branch (`renderEffort`), or, with no
 * root to read, from the branch's commits and diff against the trunk (the overview kept, or set). Then it creates the PR
 * as a draft when none is open (unless there is nothing to merge, or most of it is another shared branch's), or sets an
 * open one's title and description when they differ. An effort's description over the host's cap is `too-long`, with its
 * `length`, the `cap` and how much to `cut`, and the PR is left as it is. Never merges, closes or publishes a PR, and
 * never pushes.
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
	const link = (path: string) => docUrl(p.origin, branch, path);
	const host = ado ? "ado" : "github";
	// An effort's description is its root's body as written (a root that can't be read, or renders to nothing, leaves
	// the description to the changes).
	const rootDoc = o.root ? await git(o.main, ["show", `origin/${branch}:${o.root}`]) : null;
	// Over the host's cap, the root is summarised and the full root linked on its branch, never cut mid-line.
	const effortBody = o.root && rootDoc?.code === 0 ? (await renderEffort({ main: o.main, rev: `origin/${branch}`, root: o.root, doc: rootDoc.stdout, link: docLink(p.origin, branch), run: o.run ?? runCmd, cap: capOf(host), rootUrl: docUrl(p.origin, branch, o.root) })) || null : null;
	// An effort in iterations: its PR's title is mechanical, the effort's title and the iteration it lands.
	const iteration = rootDoc?.code === 0 ? (o.iteration ?? rootIteration(rootDoc.stdout)) : null;
	const titled = iteration && rootDoc?.code === 0 ? iterationTitle(effortTitle(rootDoc.stdout, o.effort), iteration) : null;

	const pr = await p.find(branch, target);
	// Azure DevOps's PR list cuts a description at 400 characters: read the whole one, for its overview and to compare.
	if (pr.status === "open" && ado && pr.id) {
		const whole = await p.description(pr.id);
		if (!whole.ok) return { ...base, status: "open", id: pr.id, hint: whole.hint };
		pr.body = whole.body;
	}
	const given = effortBody === null ? (o.overview ?? overviewOf(pr.body)) : null;
	// Azure DevOps renders no mermaid: each diagram (a feat's, or one in the overview) is drawn and uploaded to the PR
	// once, and found again by its source's hash in the description's image alt text on every later run.
	const images = diagramImages(pr.body);
	const notes = new Set<string>();
	if (effortBody?.includes("This is a summary, to fit the host's limit")) notes.add(`the effort's root is over the ${capOf(host)}-character cap: the description is a summary of it, linking the full root, \`${o.root}\``);
	if (effortBody !== null && o.overview !== undefined) notes.add(`an effort's PR description is its root, \`${o.root}\`: --overview is left unused, so write it there`);
	// An effort root's mermaid goes as written on both hosts (code on Azure DevOps): its length is what is checked.
	const sources = () => effortBody !== null ? [] : [...Object.values(pictures).flatMap((x) => (x.diagram ? [x.diagram] : [])), ...mermaidBlocks(given ?? "").map((b) => b.source)];
	/**
	 * The diagrams the description will show as images: composed with a stand-in upload URL (of the real one's length)
	 * for each one not drawn yet, those still images after the cap's trimming. A diagram trimmed to a link is never drawn.
	 */
	const guessed = (id: string) => {
		const guess = { ...images };
		if (p.origin.host !== "ado") return guess;
		const at = `https://dev.azure.com/${encodeURIComponent(p.origin.org)}/${encodeURIComponent(p.origin.project)}/_apis/git/repositories/${encodeURIComponent(p.origin.repo)}/pullRequests/${id}/attachments/`;
		for (const source of sources()) guess[diagramHash(source)] ??= `${at}00000000-diagram-${diagramHash(source)}.png`;
		return guess;
	};
	const kept = (id: string) => {
		if (p.origin.host !== "ado") return [];
		const { body } = describe(guessed(id));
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
	const imaged = (text: string, imgs: Record<string, string>) => mermaidBlocks(text).reduce((t, b) => (imgs[diagramHash(b.source)] ? t.replace(b.fence, `![diagram d-${diagramHash(b.source)}](${imgs[diagramHash(b.source)]})`) : t), text);
	const shown = (imgs: Record<string, string>) => (ado && given ? imaged(given, imgs) : given);
	const describe = (imgs = images): Composed => {
		const c = compose({ branch, target, effort: o.effort ?? null, subjects, shortstat, dirstat, gists, parents, overview: shown(imgs), pictures, docUrl: link, host: ado ? "ado" : "github", images: imgs });
		const title = titled ?? c.title;
		return effortBody === null ? { ...c, title } : { title, body: effortBody, truncated: 0 };
	};
	const length = effortBody === null ? null : checkLength(effortBody, host);
	if (pr.status === "open" && effortBody === null) await draw(pr.id);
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
			...(final ?? length ?? {}),
		};
	};
	/** The last word before any write: the very body sent is held to the host's cap, whatever path made it. */
	let final: LengthCheck | null = null;
	const over = (b: string) => {
		const c = checkLength(b, host);
		if (!c.cut) return null;
		final = c;
		return `the description is ${c.length} characters, over the ${c.cap}-character cap on ${ado ? "Azure DevOps" : "GitHub"}: cut ${c.cut}${o.root && effortBody !== null ? ` from its root, \`${o.root}\`` : ""}; the PR is left as it is`;
	};
	if (pr.status === "unknown") return out(pr, "failed", pr.hint);
	if (overflow) return out(pr, "failed", overflow);
	if (length?.cut)
		return out(pr, "too-long", `the effort's description is ${length.length} characters, over the ${length.cap}-character cap on ${ado ? "Azure DevOps" : "GitHub"}: cut ${length.cut} from its root, \`${o.root}\`; the PR is left as it is`);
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
		const big = over(body);
		if (big) return out(pr, "too-long", big);
		const made = await p.create(branch, target, title, body);
		if (!made.ok) return out(pr, "failed", made.hint);
		// Azure DevOps uploads to a PR: only now can its diagrams be drawn, then the description set with them.
		if (await draw(made.id)) {
			const next = describe();
			const big = over(next.body);
			if (big) notes.add(`its diagrams not set: ${big}`);
			else {
				({ title, body, truncated, trimmed } = next);
				const done = await p.update(made.id ?? "", title, body);
				if (!done.ok) notes.add(done.hint);
			}
		}
		const again = await p.find(branch, target);
		if (again.status === "open") return out(again, "created", cutOf());
		// Made, but not listed yet: say what create printed.
		return out({ status: "open", checkedAt: pr.checkedAt, id: made.id ?? "", url: made.url ?? "", title, draft: true }, "created", cutOf());
	}

	if (norm(pr.title) === norm(title) && norm(pr.body) === norm(body)) return out(pr, "unchanged", cutOf());
	if (o.dryRun) return out({ ...pr, title }, "would-update", cutOf());
	const big = over(body);
	if (big) return out(pr, "too-long", big);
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

