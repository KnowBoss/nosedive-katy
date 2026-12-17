import { closeSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { join } from "node:path";
import { type DoctorRun, runReadOnly } from "./doctor.ts";
import { type Effort, frontOf } from "./efforts.ts";
import { DIVE_BRANCH, git, parseWorktreeList } from "./gitx.ts";
import { DEFAULT_NOSEDIVE } from "./hooks.ts";

// What katy reads of an effort on a switch to it (issue #113): its root doc, the feats its goals and their children make,
// the dives under them, the questions on them, and nosedive's `next`. Read only: it never edits a doc. The brain's text
// for it (katy's delimited block: the overview, and on a kept brain "Since you were last here" under it) is built here
// too, from the tree alone, so whichever code writes BRAIN.md only calls `treeBlock` or `withTree`.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const unq = (v: string) => v.replace(/^["']|["']$/g, "");
/** YAML's empty values: a `null` or `~` meta is no value at all, never the string. */
const EMPTY = /^(null|~|Null|NULL)?$/;

/** A kb doc's front matter, as much as the tree needs: its links are `{ id, rel }`, by the id their path holds. */
export type TreeDoc = { id: string; kind: string; name: string; gist: string; path: string; meta: Record<string, string>; links: { id: string; rel: string }[] };

/** A doc's front matter as a TreeDoc (a line parser, as katy's others); null without front matter or an id. */
export function parseTreeDoc(text: string, path: string): TreeDoc | null {
	const fm = frontOf(text);
	const top = (k: string) => unq(fm.match(new RegExp(`^${k}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const id = top("id");
	if (!fm || !UUID.test(id)) return null;
	const meta: Record<string, string> = {};
	for (const m of (fm.match(/^meta:\n((?: {2}.*(?:\n|$))*)/m)?.[1] ?? "").matchAll(/^ {2}([\w-]+): (.+)$/gm)) {
		const v = unq(m[2]!.trim());
		if (!EMPTY.test(v)) meta[m[1]!] = v;
	}
	const links: { id: string; rel: string }[] = [];
	let at: string | null = null;
	for (const line of (fm.match(/^links:\n((?: .*(?:\n|$))*)/m)?.[1] ?? "").split("\n")) {
		const entry = line.match(/^ {2}- (\S+):\s*$/);
		if (entry) at = entry[1]!.match(UUID)?.[0] ?? null;
		const rel = line.match(/^ {6}rel: (\S+)\s*$/);
		if (rel && at) links.push({ id: at, rel: rel[1]! });
	}
	return { id, kind: top("kind"), name: top("name"), gist: top("gist"), path, meta, links };
}

/** A dive's state: from its feat's link (`planned.dive`, `jumped.dive` as on deck, ...), its own meta (`metaState`), or a worktree on its branch. */
export type DiveState = "planned" | "on deck" | "packed" | "open" | "landed" | "bailed";
const OPEN: readonly DiveState[] = ["planned", "on deck", "packed", "open"];
const REL_STATE: Record<string, DiveState> = { planned: "planned", jumped: "on deck", packed: "packed", landed: "landed", bailed: "bailed" };
/** A dive's state from its own meta, as nosedive-work keeps it: `meta.outcome` (landed, bailed), else on deck while a `meta.diver` holds it, else packed when a `meta.packer` put it down, else open. */
const metaState = (d: TreeDoc | undefined): DiveState =>
	d?.meta.outcome === "landed" ? "landed" : d?.meta.outcome === "bailed" ? "bailed" : d?.meta.diver ? "on deck" : d?.meta.packer ? "packed" : "open";

export type TreeFeat = { id: string; name: string; kind: string; path: string | null; parent: string | null; owner: string | null };
export type TreeDive = { id: string; name: string; path: string | null; feat: string; state: DiveState; owner: string | null };
export type EffortTree = {
	at: string;
	root: { id: string; name: string; path: string; gist: string; stage: string; branch: string; heroPr: number | null };
	feats: TreeFeat[];
	dives: TreeDive[];
	/** The open questions on the tree: an answered one (`meta.chosen`) waits on no one. */
	questions: { id: string; name: string; path: string }[];
	/** nosedive's `next`, only the lines naming this tree's docs (`--at` doesn't narrow it); null when it didn't answer. */
	next: string[] | null;
	/** `next` said the hero is behind its trunk: its list may be stale. */
	nextBehind?: boolean;
	/** Every doc's name and path the read saw, by id: a since section names what left the tree. */
	names: Map<string, { name: string; path: string }>;
};

/** Kinds that are never feats under a goal: notes, questions, gates and dives (a closed feat turns into a memo). */
const NOT_FEAT = /(^|:)(memo|question|gate|dive|pilot|dash)$/;

/**
 * Runs nosedive's `next` for a root (its id): its stdout, and whether it said the hero is behind its trunk (core then
 * exits 1 but still lists); null when it said nothing. It may fetch origin first: offline, it can take up to its 20 s
 * bound. `KATY_NEXT_RUN=off` (katy's own tests) runs nothing.
 */
export type NextRun = (root: string) => Promise<{ out: string; behind: boolean } | null>;
export const coreNext = (hero: string, run: DoctorRun = runReadOnly): NextRun => async (root) => {
	if (run === runReadOnly && process.env.KATY_NEXT_RUN === "off") return null;
	const [cmd, ...args] = DEFAULT_NOSEDIVE.split(" ");
	const got = await run(cmd!, [...args, "--at", root, "next"], { cwd: hero, env: { NOSEDIVE_HERO: hero }, timeoutMs: 20_000 });
	const behind = /the hero is behind/.test(got.stderr);
	return got.code === 0 || (typeof got.code === "number" && got.stdout.trim()) ? { out: got.stdout, behind } : null;
};

/** A doc's head: its first 16 KiB when its front matter closes in them (the tree reads nothing else), else all of it. */
const readText = (file: string): string | null => {
	try {
		const fd = openSync(file, "r");
		try {
			const buf = Buffer.alloc(16_384);
			const n = readSync(fd, buf, 0, buf.length, 0);
			const head = buf.subarray(0, n).toString("utf8");
			if (n < buf.length || frontOf(head)) return head;
		} finally {
			closeSync(fd);
		}
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
};

/**
 * Reads the effort's tree from the main checkout (on the effort's branch once a switch moved it): its root doc, the feats
 * its `goals.feat` links name and every doc under them by `parent.feat` or a feat's `child.feat` (not memos, questions, gates or dives), the dives
 * of those feats (by the feats' `<state>.dive` and `dives.feat` links and the dives' `meta.feat`, on deck when a worktree
 * is on their branch), the open questions linked to or from any of them, and `next`'s lines naming them. Never writes.
 */
export async function readEffortTree(main: string, effort: Effort, opts: { next?: NextRun; at?: Date } = {}): Promise<EffortTree> {
	const docs = new Map<string, TreeDoc>();
	// kb/, and the effort root's own folder: while an effort is current, new docs land there (`--at`, katy-rpc 1.26.17).
	const rootDir = effort.path.includes("/") ? effort.path.slice(0, effort.path.lastIndexOf("/")) : "";
	for (const dir of [...new Set(["kb", rootDir].filter(Boolean))]) {
		let files: string[] = [];
		try {
			files = readdirSync(join(main, dir)).filter((f) => f.endsWith(".md"));
		} catch {}
		for (const f of files) {
			const text = readText(join(main, dir, f));
			const d = text === null ? null : parseTreeDoc(text, `${dir}/${f}`);
			if (d && !docs.has(d.id)) docs.set(d.id, d);
		}
	}
	const rootDoc = parseTreeDoc(readText(join(main, effort.path)) ?? "", effort.path);
	if (rootDoc) docs.set(rootDoc.id, rootDoc);
	const children = new Map<string, string[]>();
	for (const d of docs.values()) for (const l of d.links) if (l.rel === "parent.feat") children.set(l.id, [...(children.get(l.id) ?? []), d.id]);

	const feats = new Map<string, TreeFeat>();
	const queue: { id: string; parent: string | null }[] = effort.goals.map((g) => g.match(UUID)?.[0]).filter((g): g is string => !!g).map((id) => ({ id, parent: null }));
	while (queue.length && feats.size < 200) {
		const { id, parent } = queue.shift()!;
		if (feats.has(id)) continue;
		const d = docs.get(id);
		if (d && NOT_FEAT.test(d.kind)) continue;
		feats.set(id, { id, name: d?.name || id, kind: d?.kind || "feat", path: d?.path ?? null, parent, owner: d?.meta.owner || d?.meta.lead || d?.meta.pilot || null });
		for (const c of [...(children.get(id) ?? []), ...(d?.links ?? []).filter((l) => l.rel === "child.feat").map((l) => l.id)]) queue.push({ id: c, parent: id });
	}

	const dives = new Map<string, TreeDive>();
	const dive = (id: string, feat: string, state: DiveState) => {
		const d = docs.get(id);
		dives.set(id, { id, name: d?.name || id, path: d?.path ?? null, feat, state, owner: (d?.meta.diver || d?.meta.packer)?.split("#")[0] || null });
	};
	for (const f of feats.values()) for (const l of docs.get(f.id)?.links ?? []) {
		const state = REL_STATE[l.rel.replace(/\.dive$/, "")];
		if (l.rel.endsWith(".dive") && state) dive(l.id, f.id, state);
	}
	// A dive the feat links only by `dives.feat` (nosedive-work's), or that names the feat in its own `meta.feat`, says its
	// state in its own meta.
	for (const f of feats.values()) for (const l of docs.get(f.id)?.links ?? []) if (l.rel === "dives.feat" && !dives.has(l.id)) dive(l.id, f.id, metaState(docs.get(l.id)));
	for (const d of docs.values()) {
		if (!/(^|:)dive$/.test(d.kind) || dives.has(d.id) || !feats.has(d.meta.feat ?? "")) continue;
		dive(d.id, d.meta.feat!, metaState(d));
	}
	for (const w of parseWorktreeList((await git(main, ["worktree", "list", "--porcelain"])).stdout)) {
		const id = w.branch && DIVE_BRANCH.test(w.branch) ? w.branch.slice(-36) : null;
		const d = id ? dives.get(id) : null;
		if (d && OPEN.includes(d.state)) d.state = "on deck";
	}

	const inTree = new Set([...(rootDoc ? [rootDoc.id] : []), ...feats.keys(), ...dives.keys()]);
	const linked = new Set([...inTree].flatMap((id) => (docs.get(id)?.links ?? []).map((l) => l.id)));
	const questions = [...docs.values()].filter((d) => /(^|:)question$/.test(d.kind) && !d.meta.chosen && (linked.has(d.id) || d.links.some((l) => inTree.has(l.id)))).map((d) => ({ id: d.id, name: d.name, path: d.path }));

	const said = opts.next && effort.id ? await opts.next(effort.id).catch(() => null) : null;
	const next = said === null ? null : said.out.split("\n").filter((l) => l.trim() && [...inTree].some((id) => l.includes(id))).slice(0, 5).map((l) => l.trimEnd());
	const names = new Map([...docs.values()].map((d) => [d.id, { name: d.name, path: d.path }]));
	return {
		at: (opts.at ?? new Date()).toISOString(),
		root: { id: effort.id, name: effort.name, path: effort.path, gist: rootDoc?.gist ?? "", stage: effort.stage, branch: effort.branch, heroPr: effort.heroPr },
		feats: [...feats.values()],
		dives: [...dives.values()],
		questions,
		next,
		...(said?.behind ? { nextBehind: true } : {}),
		names,
	};
}


// ---- the brain's text

/** BRAIN.md is `.nosedive/local/BRAIN.md`: a hero path, linked from there. */
const href = (path: string) => `../../${path}`;
const ref = (x: { id: string; name: string; path: string | null }) => (x.path ? `[${x.name}](${href(x.path)}) \`${x.id}\`` : `\`${x.id}\``);
const capped = <T>(all: T[], n: number, line: (x: T) => string) => [...all.slice(0, n).map(line), ...(all.length > n ? [`  - and ${all.length - n} more`] : [])];

/**
 * Katy's block in BRAIN.md: everything from the begin line to the end line is katy's, rewritten on each switch to the
 * effort; everything outside it is the pilot's (or katy's own notes) and is never touched.
 */
export const TREE_BEGIN = "<!-- katy:tree-begin: katy rewrites this block on each switch to the effort; write outside it -->";
export const TREE_END = "<!-- katy:tree-end -->";
/** A whole block: its begin line down to the first end line after it, no other begin or end between. */
const BLOCK = /^<!-- katy:tree-begin\b[^\n]*-->[ \t]*\n(?:(?!<!-- katy:tree-(?:begin|end)\b)[^\n]*\n)*<!-- katy:tree-end -->[ \t]*(?:\n|$)/gm;

/** How many feats, and dives, a snapshot records at most. */
export const MARKER_CAP = 40;

/** A brain's text with `\n` line ends: the patterns here read no `\r` (a BRAIN.md saved with CRLF ends). */
const lf = (text: string) => text.replace(/\r\n/g, "\n");

/** A snapshot line: only at a line's start (a gist quoting one mid-line is not one). */
const MARKER_LINE = /^<!-- katy:tree (\S+) stage:(\S+)((?: [fd]<?:\S+)*)[ \t]*-->[ \t]*$/m;
/** A snapshot line as katy wrote it before the block, anywhere at a line's start, with its newline. */
const MARKER_LINES = /^<!-- katy:tree [^\n]*-->[ \t]*(?:\n|$)/gm;
/** The section a brain from before the block holds: its heading (a summary's or a since's) down to its first snapshot line, and the blank line after. */
const OLD_SECTION = /^## (?:[^\n]*: what katy read on the switch|Since you were last here) \([^\n]*\)\n(?:(?!<!-- katy:tree )[^\n]*\n)*?<!-- katy:tree [^\n]*-->[ \t]*(?:\n|$)\n?/gm;

/**
 * A tree's snapshot: when, the stage, the feats and dives it records with their states, and past the cap the newest id it
 * left out of each (`featFloor`, `diveFloor`): an id missing from it that sorts at or below that one (ids are UUIDv7, in
 * time order) may simply have gone unrecorded, so it is never reported as new.
 */
export type Snapshot = { at: string; stage: string; feats: Set<string>; dives: Map<string, DiveState>; featFloor?: string; diveFloor?: string };

/** Up to `cap` of `all`: those `first` picks, then the newest ids; and the newest id left out, if any. */
function upTo<T extends { id: string }>(all: T[], cap: number, first: (x: T) => boolean): { kept: T[]; floor?: string } {
	const sorted = [...all].sort((a, b) => Number(first(b)) - Number(first(a)) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
	const left = sorted.slice(cap).map((x) => x.id).sort();
	return { kept: sorted.slice(0, cap), ...(left.length ? { floor: left.at(-1)! } : {}) };
}

/**
 * The tree's snapshot, as one comment line a later switch reads back, capped (`MARKER_CAP` each): the stage, the feats,
 * the open dives and then the newest closed ones with their states; past a cap, `f<:` / `d<:` the newest id left out.
 */
export function treeMarker(tree: EffortTree): string {
	const feats = upTo(tree.feats, MARKER_CAP, () => false);
	const dives = upTo(tree.dives, MARKER_CAP, (d) => OPEN.includes(d.state));
	const tokens = [
		tree.at,
		`stage:${tree.root.stage}`,
		...feats.kept.map((f) => `f:${f.id}`),
		...dives.kept.map((d) => `d:${d.id}:${d.state.replace(" ", "-")}`),
		...(feats.floor ? [`f<:${feats.floor}`] : []),
		...(dives.floor ? [`d<:${dives.floor}`] : []),
	];
	return `<!-- katy:tree ${tokens.join(" ")} -->`;
}

/** The snapshot a brain holds: its block's, else (a brain from before the block) its first line-start snapshot; null when it has none. */
export function readMarker(raw: string): Snapshot | null {
	const text = lf(raw);
	const block = text.match(new RegExp(BLOCK.source, "m"))?.[0];
	const m = (block ?? text).match(MARKER_LINE);
	if (!m) return null;
	const snap: Snapshot = { at: m[1]!, stage: m[2]!, feats: new Set(), dives: new Map() };
	for (const t of m[3]!.trim().split(" ").filter(Boolean)) {
		const [k, id, state] = t.split(":");
		if (k === "f" && id) snap.feats.add(id);
		if (k === "d" && id && state) snap.dives.set(id, state.replace("-", " ") as DiveState);
		if (k === "f<" && id) snap.featFloor = id;
		if (k === "d<" && id) snap.diveFloor = id;
	}
	return snap;
}

/** The effort's overview: what it is for, its stage, its open feats and dives with owners, and what waits on the pilot. At most ~25 lines. */
export function treeSummary(tree: EffortTree): string {
	const r = tree.root;
	const open = tree.dives.filter((d) => OPEN.includes(d.state));
	const landed = tree.dives.filter((d) => d.state === "landed").length;
	const bailed = tree.dives.filter((d) => d.state === "bailed").length;
	const featName = (id: string) => tree.feats.find((f) => f.id === id)?.name ?? id;
	const lines = [
		`## ${r.name}: what katy read on the switch (${tree.at.slice(0, 10)})`,
		"",
		`- Root: ${ref({ id: r.id, name: r.name, path: r.path })}, stage ${r.stage}, branch \`${r.branch}\`, ${r.heroPr ? `PR #${r.heroPr}` : "no PR yet"}${r.gist ? `: ${r.gist}` : ""}`,
		`- Open feats (${tree.feats.length}):${tree.feats.length ? "" : " none linked (`goals.feat`)"}`,
		...capped(tree.feats, 6, (f) => `  - ${ref(f)} ${f.kind}${f.owner ? `, ${f.owner}` : ""}${f.parent ? `, under ${featName(f.parent)}` : ""}`),
		`- Open dives (${open.length}${landed || bailed ? `; ${landed} landed, ${bailed} bailed` : ""}):${open.length ? "" : " none"}`,
		...capped(open, 6, (d) => `  - ${ref(d)} ${d.state}, ${featName(d.feat)}${d.owner ? `, ${d.owner}` : ""}`),
		`- Waits on you: ${tree.questions.length ? `${tree.questions.length} question${tree.questions.length === 1 ? "" : "s"}` : "no open question in the tree"}`,
		...capped(tree.questions, 4, (q) => `  - ${ref(q)}`),
		tree.next === null ? "- nosedive next: didn't answer" : `- nosedive next (\`--at ${r.id}\`${tree.nextBehind ? ", behind trunk" : ""}):${tree.next.length ? "" : " no next steps name this effort's docs"}`,
		...(tree.next?.length ? ["  ```", ...tree.next.map((l) => `  ${l}`), "  ```"] : []),
		"",
	];
	return lines.join("\n");
}

/**
 * The dated "Since you were last here" section, against the snapshot the last switch left (`old`): feats and dives added,
 * landed, bailed or dropped, dives on deck or packed since, the stage. `changed` is false when none of that moved (the
 * section then says so). An id the old snapshot lacks but may have left out past its cap is never reported as new: an
 * open dive is, when that snapshot left no open dive out; an older feat newly linked into the tree, below its cut-off, is not.
 */
export function treeSince(old: Snapshot, tree: EffortTree): { section: string; changed: boolean } {
	const name = (id: string) => {
		const f = tree.feats.find((x) => x.id === id) ?? tree.dives.find((x) => x.id === id);
		const seen = tree.names.get(id);
		return ref({ id, name: f?.name ?? seen?.name ?? id, path: f?.path ?? seen?.path ?? null });
	};
	const newFeat = (id: string) => !old.feats.has(id) && !(old.featFloor && id <= old.featFloor);
	const knownDive = (id: string) => old.dives.has(id) || !(old.diveFloor && id <= old.diveFloor);
	// The snapshot records open dives first: one that recorded a closed dive (or left nothing out) left no open dive out, so
	// an open dive missing from it is new, however old its id.
	const keptAllOpen = !old.diveFloor || [...old.dives.values()].some((s) => !OPEN.includes(s));
	const now = new Map(tree.dives.map((d) => [d.id, d.state]));
	const featsNow = new Set(tree.feats.map((f) => f.id));
	const ids = [...now.keys()];
	const rows: [string, string[]][] = [
		["Feats added", [...featsNow].filter(newFeat)],
		["Feats dropped", [...old.feats].filter((id) => !featsNow.has(id))],
		["Dives added", ids.filter((id) => !old.dives.has(id) && OPEN.includes(now.get(id)!) && (keptAllOpen || knownDive(id)))],
		["Dives landed", ids.filter((id) => now.get(id) === "landed" && knownDive(id) && old.dives.get(id) !== "landed")],
		["Dives bailed", ids.filter((id) => now.get(id) === "bailed" && knownDive(id) && old.dives.get(id) !== "bailed")],
		["Dives dropped", [...old.dives.keys()].filter((id) => !now.has(id))],
		["Dives now on deck", ids.filter((id) => now.get(id) === "on deck" && old.dives.has(id) && old.dives.get(id) !== "on deck")],
		["Dives now packed", ids.filter((id) => now.get(id) === "packed" && old.dives.has(id) && old.dives.get(id) !== "packed")],
	];
	const lines = [`## Since you were last here (${old.at.slice(0, 10)} to ${tree.at.slice(0, 10)})`, ""];
	if (old.stage !== tree.root.stage) lines.push(`- Stage: ${old.stage} to ${tree.root.stage}`);
	for (const [label, of] of rows) if (of.length) lines.push(`- ${label} (${of.length}):`, ...capped(of, 5, (id) => `  - ${name(id)}`));
	const changed = lines.length > 2;
	if (!changed) lines.push("- Nothing in the tree changed.");
	lines.push("");
	return { section: lines.join("\n"), changed };
}

/**
 * Katy's whole block for a switch: the overview (`treeSummary`), then, against the snapshot a kept brain holds, "Since you
 * were last here", then the new snapshot, between the begin and end lines. `how`: `summary` with no old snapshot, `since`
 * when something changed, `unchanged` when nothing did.
 */
export function treeBlock(tree: EffortTree, old: Snapshot | null = null): { block: string; how: "summary" | "since" | "unchanged" } {
	const since = old ? treeSince(old, tree) : null;
	const block = [TREE_BEGIN, treeSummary(tree).trimEnd(), ...(since ? ["", since.section.trimEnd()] : []), treeMarker(tree), TREE_END, ""].join("\n");
	return { block, how: !since ? "summary" : since.changed ? "since" : "unchanged" };
}

/** Whether `text` is just katy's block, and the blank line after it (a fresh brain's top). */
export const isTreeBlock = (text: string): boolean => new RegExp(`^${BLOCK.source}\\n$`).test(text);

// Katy's own lines in a section from before the block: list rows it wrote, their items (an id, linked or not, or "and N
// more"), `next`'s fence and the lines in it, the snapshot. Anything else in that section is the pilot's.
const OLD_ROW = /^- (?:Root: |Open feats \(|Open dives \(|Waits on you: |nosedive next[: (]|Stage: |(?:Feats|Dives) (?:added|dropped|landed|bailed|now on deck|now packed) \()/;
const OLD_OWN = /^(?:<!-- katy:tree |## (?:[^\n]*: what katy read on the switch|Since you were last here) \(|- Nothing in the tree changed\.$)/;
/** A begin or end line left from a block whose other half was deleted: katy's own, dropped when no whole block is left. */
const DELIMITERS = /^<!-- katy:tree-(?:begin|end)\b[^\n]*-->[ \t]*(?:\n|$)/gm;
const OLD_ITEM = /^ {2}- (?:(?:\[[^\]\n]*\]\([^)\n]*\) )?`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`|and \d+ more$)/;

/** What the pilot wrote in a section from before the block: every line katy didn't, blank runs collapsed. */
function pilotLines(section: string): string {
	const kept: string[] = [];
	let fence = false;
	let prev = "";
	for (const line of section.split("\n").slice(1)) {
		const after = prev;
		prev = line;
		if (fence) {
			if (line === "  ```") fence = false;
			continue;
		}
		// `next`'s fence opens right under its row.
		if (line === "  ```" && /^- nosedive next/.test(after)) {
			fence = true;
			continue;
		}
		if (OLD_ROW.test(line) || OLD_ITEM.test(line) || OLD_OWN.test(line)) continue;
		if (line.trim() === "" && (kept.length === 0 || kept.at(-1) === "")) continue;
		kept.push(line.trim() === "" ? "" : line);
	}
	while (kept.at(-1) === "") kept.pop();
	return kept.join("\n");
}

/**
 * A kept brain opened with katy's block (`treeBlock`): the overview, and "Since you were last here" against the snapshot
 * it holds. Only the block is rewritten: everything outside it stays as it is. A brain from before the block (a summary
 * or since section ending in a snapshot line) migrates: katy's lines in that section go, anything the
 * pilot wrote in it stays where it was, and any stray snapshot line goes; the block then opens the brain. A block whose
 * begin or end line was deleted is no block: its katy lines go the same way, and its other delimiter with them.
 */
export function withTree(text: string, tree: EffortTree): { text: string; how: "summary" | "since" | "unchanged" } {
	// A CRLF brain is read with `\n` ends and written back with CRLF ones.
	const crlf = text.includes("\r\n");
	const kept = crlf ? lf(text) : text;
	const out = (t: string) => (crlf ? t.replace(/\n/g, "\r\n") : t);
	const { block, how } = treeBlock(tree, readMarker(kept));
	let n = 0;
	if (new RegExp(BLOCK.source, "m").test(kept)) return { text: out(kept.replace(BLOCK, () => (n++ ? "" : block))), how };
	const rest = kept
		.replace(OLD_SECTION, (section) => {
			const own = pilotLines(section);
			return own ? `${own}\n\n` : "";
		})
		.replace(MARKER_LINES, "")
		.replace(DELIMITERS, "");
	return { text: out(`${block}\n${rest}`), how };
}
