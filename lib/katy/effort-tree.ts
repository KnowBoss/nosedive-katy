import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type DoctorRun, runReadOnly } from "./doctor.ts";
import { type Effort, frontOf } from "./efforts.ts";
import { DIVE_BRANCH, git, parseWorktreeList } from "./gitx.ts";
import { DEFAULT_NOSEDIVE } from "./hooks.ts";

// What katy reads of an effort on a switch to it (issue #113): its root doc, the feats its goals and their children make,
// the dives under them, the questions on them, and nosedive's `next`. Read only: it never edits a doc. The brain's text
// for it (a fresh brain's summary, a kept brain's "since you were last here") is built here too, from the tree alone, so
// whichever code writes BRAIN.md only calls `treeSummary` or `treeSince`.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const unq = (v: string) => v.replace(/^["']|["']$/g, "");

/** A kb doc's front matter, as much as the tree needs: its links are `{ id, rel }`, by the id their path holds. */
export type TreeDoc = { id: string; kind: string; name: string; gist: string; path: string; meta: Record<string, string>; links: { id: string; rel: string }[] };

/** A doc's front matter as a TreeDoc (a line parser, as katy's others); null without front matter or an id. */
export function parseTreeDoc(text: string, path: string): TreeDoc | null {
	const fm = frontOf(text);
	const top = (k: string) => unq(fm.match(new RegExp(`^${k}: (.+)$`, "m"))?.[1]?.trim() ?? "");
	const id = top("id");
	if (!fm || !UUID.test(id)) return null;
	const meta: Record<string, string> = {};
	for (const m of (fm.match(/^meta:\n((?: {2}.*(?:\n|$))*)/m)?.[1] ?? "").matchAll(/^ {2}([\w-]+): (.+)$/gm)) meta[m[1]!] = unq(m[2]!.trim());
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

/** A dive's state: from its feat's link (`planned.dive`, `jumped.dive` as on deck, ...), its own `meta.outcome`, or a worktree on its branch. */
export type DiveState = "planned" | "on deck" | "packed" | "open" | "landed" | "bailed";
const OPEN: readonly DiveState[] = ["planned", "on deck", "packed", "open"];
const REL_STATE: Record<string, DiveState> = { planned: "planned", jumped: "on deck", packed: "packed", landed: "landed", bailed: "bailed" };

export type TreeFeat = { id: string; name: string; kind: string; path: string | null; parent: string | null; owner: string | null };
export type TreeDive = { id: string; name: string; path: string | null; feat: string; state: DiveState; owner: string | null };
export type EffortTree = {
	at: string;
	root: { id: string; name: string; path: string; gist: string; stage: string; branch: string; heroPr: number | null };
	feats: TreeFeat[];
	dives: TreeDive[];
	questions: { id: string; name: string; path: string }[];
	/** nosedive's `next`, the lines naming this tree's docs (else its first lines); null when it didn't answer. */
	next: string[] | null;
	/** Every doc's name and path the read saw, by id: a since section names what left the tree. */
	names: Map<string, { name: string; path: string }>;
};

/** Kinds that are never feats under a goal: notes, questions, gates and dives (a closed feat turns into a memo). */
const NOT_FEAT = /(^|:)(memo|question|gate|dive|pilot|dash)$/;

/** Runs nosedive's `next` for a root (its id): its stdout, or null when it failed. `KATY_NEXT_RUN=off` (katy's own tests) runs nothing. */
export type NextRun = (root: string) => Promise<string | null>;
export const coreNext = (hero: string, run: DoctorRun = runReadOnly): NextRun => async (root) => {
	if (run === runReadOnly && process.env.KATY_NEXT_RUN === "off") return null;
	const [cmd, ...args] = DEFAULT_NOSEDIVE.split(" ");
	const got = await run(cmd!, [...args, "--at", root, "next"], { cwd: hero, env: { NOSEDIVE_HERO: hero }, timeoutMs: 20_000 });
	return got.code === 0 ? got.stdout : null;
};

const readText = (file: string): string | null => {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
};

/**
 * Reads the effort's tree from the main checkout (on the effort's branch once a switch moved it): its root doc, the feats
 * its `goals.feat` links name and every doc under them by `parent.feat` (not memos, questions, gates or dives), the dives
 * of those feats (by the feats' `<state>.dive` links and the dives' `meta.feat`, on deck when a worktree is on their
 * branch), the questions linked to or from any of them, and `next`'s lines. Never writes.
 */
export async function readEffortTree(main: string, effort: Effort, opts: { next?: NextRun; at?: Date } = {}): Promise<EffortTree> {
	const docs = new Map<string, TreeDoc>();
	let files: string[] = [];
	try {
		files = readdirSync(join(main, "kb")).filter((f) => f.endsWith(".md"));
	} catch {}
	for (const f of files) {
		const text = readText(join(main, "kb", f));
		const d = text === null ? null : parseTreeDoc(text, `kb/${f}`);
		if (d) docs.set(d.id, d);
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
		feats.set(id, { id, name: d?.name || id, kind: d?.kind || "feat", path: d?.path ?? null, parent, owner: d?.meta.owner || d?.meta.pilot || null });
		for (const c of children.get(id) ?? []) queue.push({ id: c, parent: id });
	}

	const dives = new Map<string, TreeDive>();
	const dive = (id: string, feat: string, state: DiveState) => {
		const d = docs.get(id);
		dives.set(id, { id, name: d?.name || id, path: d?.path ?? null, feat, state, owner: d?.meta.diver?.split("#")[0] || null });
	};
	for (const f of feats.values()) for (const l of docs.get(f.id)?.links ?? []) {
		const state = REL_STATE[l.rel.replace(/\.dive$/, "")];
		if (l.rel.endsWith(".dive") && state) dive(l.id, f.id, state);
	}
	for (const d of docs.values()) {
		if (!/(^|:)dive$/.test(d.kind) || dives.has(d.id) || !feats.has(d.meta.feat ?? "")) continue;
		dive(d.id, d.meta.feat!, d.meta.outcome === "landed" ? "landed" : d.meta.outcome === "bailed" ? "bailed" : "open");
	}
	for (const w of parseWorktreeList((await git(main, ["worktree", "list", "--porcelain"])).stdout)) {
		const id = w.branch && DIVE_BRANCH.test(w.branch) ? w.branch.slice(-36) : null;
		const d = id ? dives.get(id) : null;
		if (d && OPEN.includes(d.state)) d.state = "on deck";
	}

	const inTree = new Set([...(rootDoc ? [rootDoc.id] : []), ...feats.keys(), ...dives.keys()]);
	const linked = new Set([...inTree].flatMap((id) => (docs.get(id)?.links ?? []).map((l) => l.id)));
	const questions = [...docs.values()].filter((d) => /(^|:)question$/.test(d.kind) && (linked.has(d.id) || d.links.some((l) => inTree.has(l.id)))).map((d) => ({ id: d.id, name: d.name, path: d.path }));

	let next: string[] | null = null;
	const said = opts.next && effort.id ? await opts.next(effort.id).catch(() => null) : null;
	if (said !== null) {
		const lines = said.split("\n").filter((l) => l.trim());
		const ours = lines.filter((l) => [...inTree].some((id) => l.includes(id)));
		next = (ours.length ? ours : lines).slice(0, 5).map((l) => l.trimEnd());
	}
	const names = new Map([...docs.values()].map((d) => [d.id, { name: d.name, path: d.path }]));
	return {
		at: (opts.at ?? new Date()).toISOString(),
		root: { id: effort.id, name: effort.name, path: effort.path, gist: rootDoc?.gist ?? "", stage: effort.stage, branch: effort.branch, heroPr: effort.heroPr },
		feats: [...feats.values()],
		dives: [...dives.values()],
		questions,
		next,
		names,
	};
}

// ---- the brain's text

/** BRAIN.md is `.nosedive/local/BRAIN.md`: a hero path, linked from there. */
const href = (path: string) => `../../${path}`;
const ref = (x: { id: string; name: string; path: string | null }) => (x.path ? `[${x.name}](${href(x.path)}) \`${x.id}\`` : `\`${x.id}\``);
const capped = <T>(all: T[], n: number, line: (x: T) => string) => [...all.slice(0, n).map(line), ...(all.length > n ? [`  - and ${all.length - n} more`] : [])];

/** The tree's snapshot, as one comment a later switch reads back: the stage, every feat, every dive with its state. */
export function treeMarker(tree: EffortTree): string {
	return `<!-- katy:tree ${tree.at} stage:${tree.root.stage} ${[...tree.feats.map((f) => `f:${f.id}`), ...tree.dives.map((d) => `d:${d.id}:${d.state.replace(" ", "-")}`)].join(" ")} -->`;
}

type Snapshot = { at: string; stage: string; feats: Set<string>; dives: Map<string, DiveState> };

/** The last snapshot a brain holds, or null (a brain from before #113, or one whose marker was edited away). */
export function readMarker(text: string): Snapshot | null {
	const all = [...text.matchAll(/<!-- katy:tree (\S+) stage:(\S+)((?: [fd]:\S+)*) -->/g)];
	const m = all.at(-1);
	if (!m) return null;
	const feats = new Set<string>();
	const dives = new Map<string, DiveState>();
	for (const t of m[3]!.trim().split(" ").filter(Boolean)) {
		const [k, id, state] = t.split(":");
		if (k === "f" && id) feats.add(id);
		if (k === "d" && id && state) dives.set(id, state.replace("-", " ") as DiveState);
	}
	return { at: m[1]!, stage: m[2]!, feats, dives };
}

/** A fresh brain's opening: what the effort is for, its stage, its open feats and dives with owners, and what waits on the pilot. At most ~25 lines. */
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
		tree.next === null ? "- nosedive next: didn't answer" : `- nosedive next (\`--at ${r.id}\`):${tree.next.length ? "" : " nothing"}`,
		...(tree.next?.length ? ["  ```", ...tree.next.map((l) => `  ${l}`), "  ```"] : []),
		treeMarker(tree),
		"",
	];
	return lines.join("\n");
}

/**
 * A kept brain's dated "since you were last here" section, from the snapshot its last switch left (null when it has
 * none: the caller opens it with the summary instead): feats and dives added, landed, bailed or dropped, dives on deck
 * or packed since, the stage.
 */
export function treeSince(kept: string, tree: EffortTree): string | null {
	const old = readMarker(kept);
	if (!old) return null;
	const name = (id: string) => {
		const f = tree.feats.find((x) => x.id === id) ?? tree.dives.find((x) => x.id === id);
		const seen = tree.names.get(id);
		return ref({ id, name: f?.name ?? seen?.name ?? id, path: f?.path ?? seen?.path ?? null });
	};
	const now = new Map(tree.dives.map((d) => [d.id, d.state]));
	const featsNow = new Set(tree.feats.map((f) => f.id));
	const rows: [string, string[]][] = [
		["Feats added", [...featsNow].filter((id) => !old.feats.has(id))],
		["Feats dropped", [...old.feats].filter((id) => !featsNow.has(id))],
		["Dives added", [...now.keys()].filter((id) => !old.dives.has(id) && OPEN.includes(now.get(id)!))],
		["Dives landed", [...now.keys()].filter((id) => now.get(id) === "landed" && old.dives.get(id) !== "landed")],
		["Dives bailed", [...now.keys()].filter((id) => now.get(id) === "bailed" && old.dives.get(id) !== "bailed")],
		["Dives dropped", [...old.dives.keys()].filter((id) => !now.has(id))],
		["Dives now on deck", [...now.keys()].filter((id) => now.get(id) === "on deck" && old.dives.has(id) && old.dives.get(id) !== "on deck")],
		["Dives now packed", [...now.keys()].filter((id) => now.get(id) === "packed" && old.dives.has(id) && old.dives.get(id) !== "packed")],
	];
	const lines = [`## Since you were last here (${old.at.slice(0, 10)} to ${tree.at.slice(0, 10)})`, ""];
	if (old.stage !== tree.root.stage) lines.push(`- Stage: ${old.stage} to ${tree.root.stage}`);
	for (const [label, ids] of rows) if (ids.length) lines.push(`- ${label} (${ids.length}):`, ...capped(ids, 5, (id) => `  - ${name(id)}`));
	if (lines.length === 2) lines.push("- No feat or dive added, landed or dropped.");
	lines.push(treeMarker(tree), "");
	return lines.join("\n");
}

/** A kept brain opened with what changed since (or the summary, when it holds no snapshot), its older snapshots dropped. */
export function withTree(kept: string, tree: EffortTree): string {
	const head = treeSince(kept, tree) ?? treeSummary(tree);
	return `${head}\n${kept.replace(/^<!-- katy:tree [^\n]*-->\n?/gm, "")}`;
}
