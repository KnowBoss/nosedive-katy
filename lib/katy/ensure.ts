import { git, trunkOf, why } from "./gitx.ts";
import type { Pr, PrProvider } from "./pr.ts";

// katy:pr --ensure (ported from team-nosedive's bridge --ensure-pr at b79ea27a): the current effort's PR into the trunk
// exists, and its title and description say what the branch holds now: the orchestrator's overview first, kept between
// its markers, then the branch's feats under nested headers along their parent chain, under Azure DevOps's cap.

export type EnsureAction = "created" | "updated" | "unchanged" | "would-create" | "would-update" | "nothing-to-merge" | "main-mode" | "refused" | "failed";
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
};
export type EnsureOpts = {
	/** The hero's main checkout. */
	main: string;
	/** The branch the PR comes from, and the effort it is (the title names it); absent effort: the branch alone. */
	branch: string;
	effort?: string | null;
	/** The host, gh or az (tests pass a fake runner to one). */
	provider: PrProvider;
	/** Looks up and composes, but creates and edits nothing. */
	dryRun?: boolean;
	/** Where git fetches from; else origin. */
	remote?: string;
	/** The overview to put at the top of the description (`""` clears it); absent, the PR's current one is kept. */
	overview?: string;
};

/** Azure DevOps refuses a PR description over 4000 characters (UTF-16 units, JavaScript's length); GitHub allows more, but one cap keeps both readable. */
export const ADO_LIMIT = 4000;
/** The cap the description is kept under: a little room below Azure DevOps's limit. */
export const BODY_MAX = 3950;

/** The markers around the orchestrator's overview at the top of the description: kept as they are across regenerations. */
export const OVERVIEW_OPEN = "<!-- overview -->";
export const OVERVIEW_CLOSE = "<!-- /overview -->";

/** The overview a PR description holds between its markers, trimmed; null when it has none. */
export function overviewOf(body: string | undefined): string | null {
	const m = (body ?? "").replace(/\r\n/g, "\n").match(/<!-- overview -->([\s\S]*?)<!-- \/overview -->/);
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
	const t = s.replace(/\s+/g, " ").trim();
	if (t.length <= n) return t;
	const cut = t.slice(0, n - 1);
	const at = cut.lastIndexOf(" ");
	return `${(at > n / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.]+$/, "")}…`;
};

/** How long a feat's gist may run on its line. */
const GIST_MAX = 120;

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

/** Nested headers for feat entries, `##` at the top, `######` at most: each feat's gist on one line under its own header. */
function render(list: { path: string[]; gist: string }[]): string[] {
	type Node = { kids: Map<string, Node>; gist?: string };
	const root: Node = { kids: new Map() };
	for (const e of list) {
		let n = root;
		for (const seg of e.path) {
			if (!n.kids.has(seg)) n.kids.set(seg, { kids: new Map() });
			n = n.kids.get(seg)!;
		}
		n.gist = e.gist;
	}
	const out: string[] = [];
	const walk = (n: Node, depth: number) => {
		for (const [seg, k] of n.kids) {
			out.push(`${"#".repeat(Math.min(depth + 2, 6))} ${seg}`);
			if (k.gist) out.push(k.gist);
			out.push("");
			walk(k, depth + 1);
		}
	};
	walk(root, 0);
	return out;
}

export type Composed = { title: string; body: string; truncated: number; overflow?: string };

/**
 * The PR's title and description for a branch's commits (oldest first) and its diff's summary: the orchestrator's
 * overview (kept as given, between its markers), then what's on the branch and not on the trunk, by feat under nested
 * headers along its parent chain (`## dev-workflow`, `### bridge`, `#### orchestrate`; ###### at most), each feat's gist
 * (its doc's, else its latest subject) on one line under its own header, commits under no feat last as Other. Over the
 * cap, it drops whole feats from the end (and headers left empty) and says how many went (`truncated`); never the overview: an overview that leaves no room is an `overflow`, with why. Never
 * says "draft": the pilot publishes the PR as it is.
 */
export function compose(o: { effort?: string | null; branch: string; target: string; subjects: string[]; shortstat: string; dirstat: string; gists?: Record<string, string>; parents?: Record<string, string>; overview?: string | null }): Composed {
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
	const top = overview ? [OVERVIEW_OPEN, overview, OVERVIEW_CLOSE, ""] : [];
	const head = [`Changes on \`${o.branch}\` not yet on \`${o.target}\`${o.shortstat.trim() ? ` (${o.shortstat.trim()})` : ""}, by feat:`, ""];
	if (!groups.size) head.push(`Nothing to merge: \`${o.branch}\` holds no change that \`${o.target}\` lacks.`, "");
	// Each feat under its parent chain's headers, in the order feats first appear; commits under no feat last, as Other.
	const gistOf = (k: string) => {
		const subjects = groups.get(k)!;
		return clip((k && o.gists?.[k]) || subjects[subjects.length - 1]!, GIST_MAX);
	};
	const entries: { path: string[]; gist: string }[] = feats.map((k) => ({ path: featPath(k, o.parents), gist: gistOf(k) }));
	if (groups.has("")) entries.push({ path: ["Other"], gist: gistOf("") });
	const lines = render(entries);
	const tail: string[] = [];
	const where = o.dirstat
		.split("\n")
		.map((l) => l.trim().match(/^([\d.]+%)\s+(.+)$/))
		.filter((m): m is RegExpMatchArray => !!m);
	if (where.length) tail.push(`Where: ${where.map((m) => `\`${m[2]}\` ${m[1]}`).join(", ")} of the files changed.`, "");
	tail.push(`${overview ? "Everything below the overview is updated" : "Updated"} by \`katy:pr --ensure\` whenever \`${o.branch}\` is pushed.`);

	const join = (feat: string[]) => [...top, ...head, ...feat, ...tail].join("\n");
	let body = join(lines);
	let truncated = 0;
	if (body.length > BODY_MAX) {
		const fixed = join([]).length;
		if (fixed + 80 > BODY_MAX)
			return { title: title.slice(0, 250), body, truncated: 0, overflow: `the overview is ${overview.length} characters, leaving no room for the changes under the ${BODY_MAX}-character cap: shorten it to at most ${Math.max(0, overview.length - (fixed + 80 - BODY_MAX))}` };
		// Drop whole feats from the end of the rendered order (headers left empty go with them) until the rest and a note fit.
		const order = rendered(entries);
		const kept = [...order];
		while (kept.length) {
			kept.pop();
			truncated = order.length - kept.length;
			const note = `…and ${truncated} more feat${truncated === 1 ? "" : "s"}, cut to keep the description under ${ADO_LIMIT} characters.`;
			body = join([...render(kept), note, ""]);
			if (body.length <= BODY_MAX) break;
		}
	}
	return { title: title.slice(0, 250), body, truncated };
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
	const { gist: gists, parent: parents } = await featDocs(o.main, `origin/${branch}`);
	const commits = subjects.length;

	const pr = await p.find(branch, target);
	// Azure DevOps's PR list cuts a description at 400 characters: read the whole one, for its overview and to compare.
	if (pr.status === "open" && p.name === "az" && pr.id) {
		const whole = await p.description(pr.id);
		if (!whole.ok) return { ...base, status: "open", id: pr.id, hint: whole.hint };
		pr.body = whole.body;
	}
	const overview = o.overview ?? overviewOf(pr.body);
	const { title, body, truncated, overflow } = compose({ branch, target, effort: o.effort ?? null, subjects, shortstat, dirstat, gists, parents, overview });
	const out = (r: Pr, action: EnsureAction, hint?: string): EnsureResult => ({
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
		...(hint ? { hint } : {}),
	});
	if (pr.status === "unknown") return out(pr, "failed", pr.hint);
	if (overflow) return out(pr, "failed", overflow);
	const cut = truncated ? `${truncated} feat${truncated === 1 ? "" : "s"} cut to keep the description under ${ADO_LIMIT} characters` : undefined;

	if (pr.status === "none") {
		if (!commits) return out(pr, "nothing-to-merge", `${branch} has nothing ${target} lacks: no PR made`);
		const other = await mostlyOther({ main: o.main, remote, target, branch });
		if (other)
			return out(pr, "refused", `${other.shared} of ${branch}'s ${other.total} commits not on ${target} are ${other.branch}'s, whose own PR into ${target} carries them: no PR made, so it won't duplicate that one. Run it again once that PR merges (and the trunk is brought in).`);
		if (o.dryRun) return out({ ...pr, title, draft: true }, "would-create");
		const made = await p.create(branch, target, title, body);
		if (!made.ok) return out(pr, "failed", made.hint);
		const again = await p.find(branch, target);
		if (again.status === "open") return out(again, "created", cut);
		// Made, but not listed yet: say what create printed.
		return out({ status: "open", checkedAt: pr.checkedAt, id: made.id ?? "", url: made.url ?? "", title, draft: true }, "created", cut);
	}

	if (norm(pr.title) === norm(title) && norm(pr.body) === norm(body)) return out(pr, "unchanged", cut);
	if (o.dryRun) return out({ ...pr, title }, "would-update", cut);
	const done = await p.update(pr.id ?? "", title, body);
	if (!done.ok) return out(pr, "failed", done.hint);
	return out({ ...pr, title }, "updated", cut);
}

/** What the feat lines read from the kb on the branch: each doc's gist and parent feat, by name (dives left out). */
export type FeatDocs = { gist: Record<string, string>; parent: Record<string, string> };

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
	const out: FeatDocs = { gist: {}, parent: {} };
	for (const [file, d] of docs) {
		if (!d.name || /dive$/.test(d.kind ?? "")) continue;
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

