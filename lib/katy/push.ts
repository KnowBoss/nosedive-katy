import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { diverToken } from "./efforts.ts";
import { DIVE_BRANCH, git, parseWorktreeList, recordTargets, trunkOf } from "./gitx.ts";
import { type Bucket, type CapeBucket, capeBuckets, type CommitBuckets, CORE_TOO_OLD, type CoreRef, coreSubjects, recheck, subjectsSetting } from "./subjects.ts";

// katy:push (goal katy-push, ported from an earlier bridge cape's --push: compact the commit history since main locally,
// then push, then update the PR description): it checks that nothing is on deck, refuses landed dives not yet dropped
// (katy condenses them first), re-checks the branch's commit subjects as core's pre-push hook would (goal
// mechanical-commit-subjects), rebuilds the branch's history on the trunk as one commit per bucket, the files deciding each
// commit's subject through core's classifier (in memory: git merge-tree and commit-tree, never a working tree), checks the
// compacted tree equals the rebased one, and, on the pilot's word, runs the lease push itself, core's pre-push hook running.
// It then describes the PR and realigns the hero's clean worktrees on the new tip. Buckets by default: whenever the running
// core has the commit-subjects functions it compacts by bucket, whatever the hero's setting; on a core without them it
// compacts by feat, as before. The re-check (and any refusal by subject) is only for a hero whose config turns the
// commit-subjects check on for the branch; such a hero, on a core without the functions, is refused, saying to update nosedive.

const parseWorktrees = parseWorktreeList;

/** nosedive's own record commits: their subjects say nothing about the change, and their content lives in the kb. */
export const isRecordCommit = (subject: string) => /^(jump|land|pack|bail)\(/.test(subject) || /^feat\([^)]*\):\s*pass turn\b/.test(subject);
/** Bookkeeping subjects (crud, seed, pass, dive drops and plans): listed in a bucket commit's body, never its gist. */
export const isBookkeeping = (subject: string) => /^(?:seed|crud|pass)(?:\([^)]*\))?:/.test(subject) || /^feat\([^)]*\):\s*(crud\b|seed\b|drop its landed dive|plan dive\b)/.test(subject);

export type Commit = { sha: string; subject: string; files: string[] };

/** A subject without its prefix (`feat(x): `, `root(hero): `, `misc: `, `katy: `): the gist it carries. */
export const gistOf = (subject: string) => subject.replace(/^[A-Za-z][\w-]*(?:\([^)]*\))?!?:\s*/, "").trim();

// ---- compaction by feat: the fallback on a core without the commit-subjects functions
//
// On a core without commitBuckets (and the hero's check off), a branch is compacted as before mechanical commit subjects,
// needing nothing of core: one commit per feat (or root, or KATY.md alone), the commits' own subjects deciding the group.

/** The hero's KATY.md, at its top: a hero takes `katy: <summary>` for a commit that touches it alone. */
export const KATY_FILE = "KATY.md";
/** The group of the commits that touch KATY.md alone: compacted into one `katy: <summary>` commit, apart from every feat and root. */
export const KATY_LABEL = "katy:";
/** A commit that touches KATY.md and nothing else (a record's aside: records stay with their feat). */
export const katyOnly = (c: Commit) => !isRecordCommit(c.subject) && c.files.length > 0 && c.files.every((f) => f === KATY_FILE);

/** A root commit's subject, `root(hero|<effort>): …`: config with no one feat, such as a retire or a quality report. */
const ROOT_SUBJECT = /^root\(([^)]+)\):/;
/** A group label that is a root's own, `root(<scope>)`, never a feat's: a feat's name holds no parentheses. */
const ROOT_LABEL = /^root\([^)]+\)$/;

/**
 * The group a commit's subject labels: a feat (`feat(<feat>)`, `jump(<6hex>.<feat>)`, …, its dive token dropped), or
 * `root(<scope>)` for a root commit, which is never folded into a feat of the same name; null: none. katy's quality
 * reports from before `root(hero)` (`katy(assess): ...`) are `root(hero)` too.
 */
export function featLabel(subject: string): string | null {
	if (/^katy\(assess\):/.test(subject)) return "root(hero)";
	const root = ROOT_SUBJECT.exec(subject)?.[1]?.trim();
	if (root) return `root(${root})`;
	const m = subject.match(/^(?:feat|jump|land|pack|bail)\(([^)]+)\)/);
	return m ? m[1]!.trim().replace(/^[0-9a-f]{6}\./, "") || null : null;
}

export type Group = { feat: string; commits: Commit[] };
export type Grouped = { groups: Group[]; records: number; unclear: Commit[] };

/**
 * One group per feat, in order of first appearance: each commit goes to the feat its subject labels; an unlabelled one
 * (`crud:`, `seed:`, a plain subject) to the one feat whose labelled commits touch its files, else it is unclear (listed,
 * and the push refused). Records (jump, land, pack, bail, pass turn) go to their feat too: their subjects are dropped, not
 * their changes, so the compacted tree stays the rebased one. A commit that touches KATY.md alone goes to the `katy:`
 * group, whatever its subject: a hero takes `katy: <summary>` for such a commit, kept apart from the feats and roots.
 */
export function groupCommits(commits: Commit[]): Grouped {
	const byFile = new Map<string, Set<string>>();
	for (const c of commits) {
		const f = featLabel(c.subject);
		if (f && !katyOnly(c)) for (const p of c.files) byFile.set(p, (byFile.get(p) ?? new Set()).add(f));
	}
	const groups = new Map<string, Group>();
	const unclear: Commit[] = [];
	let records = 0;
	for (const c of commits) {
		if (isRecordCommit(c.subject)) records++;
		let f = katyOnly(c) ? KATY_LABEL : featLabel(c.subject);
		if (!f) {
			const owners = new Set<string>();
			for (const p of c.files) for (const o of byFile.get(p) ?? []) owners.add(o);
			if (owners.size === 1) f = [...owners][0]!;
			else if (!c.files.length) continue; // an empty unlabelled commit: nothing to place, and nothing lost
			else {
				unclear.push(c);
				continue;
			}
		}
		const g = groups.get(f) ?? { feat: f, commits: [] };
		g.commits.push(c);
		groups.set(f, g);
	}
	return { groups: [...groups.values()], records, unclear };
}

const MSG_SUBJECTS = 40;
/**
 * A feat commit's message: `feat(<name>): <summary>`, or `root(<scope>): <summary>` for a root group (a hero may take
 * only `feat()`, `root()` and, for KATY.md alone, `katy:` subjects, and a root is no feat), or `katy: <summary>` for the
 * KATY.md-only group (`gist`, given, replaces the summary), then its subjects briefly, then a trailer saying what it compacts.
 */
export function featMessage(g: Group, o: { branch: string; old: string; gist?: string }): string {
	const texts: string[] = [];
	for (const c of g.commits) {
		if (isRecordCommit(c.subject) || isBookkeeping(c.subject)) continue;
		const t = c.subject.replace(/^(?:feat|root|katy)\([^)]*\):\s*/, "").replace(/^katy:\s*/, "").trim();
		if (t && !texts.includes(t)) texts.push(t);
	}
	// Lead with what the feat did, not its mint or shaping.
	const first = texts.find((t) => !/^(mint|shape|reshape|plan)\b/i.test(t)) ?? texts[0] ?? "kb bookkeeping";
	let summary = first.length > 90 ? `${first.slice(0, 87)}...` : first;
	if (texts.length > 1) summary += ` (and ${texts.length - 1} more)`;
	if (o.gist?.trim()) summary = o.gist.trim().replace(/\s+/g, " ");
	const head = g.feat === KATY_LABEL ? KATY_LABEL : `${ROOT_LABEL.test(g.feat) ? g.feat : `feat(${g.feat})`}:`;
	const lines = [`${head} ${summary}`, ""];
	for (const t of texts.slice(0, MSG_SUBJECTS)) lines.push(`- ${t.length > 120 ? `${t.slice(0, 117)}...` : t}`);
	if (texts.length > MSG_SUBJECTS) lines.push(`- ...and ${texts.length - MSG_SUBJECTS} more`);
	if (texts.length) lines.push("");
	lines.push(`Compacted-From: ${g.commits.length} commit${g.commits.length === 1 ? "" : "s"} on ${o.branch} at ${o.old.slice(0, 12)}`);
	return `${lines.join("\n")}\n`;
}

/** A feat group's label, as `--gist:<label>` names it: `feat(<name>)`, `root(<scope>)`, or `katy`. */
export const groupLabel = (g: Group) => (g.feat === KATY_LABEL ? "katy" : ROOT_LABEL.test(g.feat) ? g.feat : `feat(${g.feat})`);


// ---- git

const must = async (dir: string, args: string[], input?: string, env?: Record<string, string>) => {
	const r = await git(dir, args, input, env);
	if (r.code !== 0) throw new Error(`git ${args.slice(0, 3).join(" ")}: ${r.stderr.trim().split("\n").pop() || `exit ${r.code}`}`);
	return r.stdout.trim();
};
const out1 = async (dir: string, args: string[]) => {
	const r = await git(dir, args);
	return r.code === 0 ? r.stdout.trim() : null;
};

/** The commits on a range, oldest first, no merges, each with the files it touches. */
export async function commitsOf(main: string, range: string): Promise<Commit[]> {
	const log = await must(main, ["log", "--reverse", "--no-merges", "--no-renames", "--name-only", "--format=%x01%H%x00%s", range]);
	const out: Commit[] = [];
	for (const chunk of log.split("\x01").filter((c) => c.trim())) {
		const [head, ...rest] = chunk.split("\n");
		const [sha, subject] = head!.split("\0") as [string, string];
		out.push({ sha, subject: subject ?? "", files: rest.map((l) => l.trim()).filter(Boolean) });
	}
	return out;
}

/**
 * Replays commits onto a base, in memory, as a rebase would: each commit's change (against its first parent) merged onto
 * the running tip with `git merge-tree --write-tree`, then a commit object for it. Writes objects, never a ref or a working
 * tree. Returns the new tip, or the commit that didn't apply.
 */
async function replay(main: string, base: string, commits: Commit[], env: Record<string, string>): Promise<{ tip: string; tree: string } | { conflict: Commit; why: string }> {
	let tip = base;
	let tree = await must(main, ["rev-parse", `${base}^{tree}`]);
	for (const c of commits) {
		const r = await git(main, ["merge-tree", "--write-tree", "--no-messages", `--merge-base=${c.sha}^`, tip, c.sha]);
		const next = r.stdout.split("\n")[0]?.trim() ?? "";
		if (r.code !== 0 || !/^[0-9a-f]{40,64}$/.test(next)) {
			const files = r.stdout.split("\n").slice(1).map((l) => l.split("\t")[1]).filter(Boolean);
			return { conflict: c, why: r.code === 1 ? `conflicts in ${[...new Set(files)].slice(0, 5).join(", ") || "its files"}` : r.stderr.trim().split("\n").pop() || `exit ${r.code}` };
		}
		if (next === tree) continue;
		tree = next;
		tip = await must(main, ["commit-tree", tree, "-p", tip, "-m", c.subject], undefined, env);
	}
	return { tip, tree };
}

/** Each commit's patch id (`git patch-id --stable`), by sha, for a `git log` range. */
async function patchIds(main: string, range: string[]): Promise<Map<string, string>> {
	const log = await git(main, ["log", "-p", "--no-merges", "--no-renames", "--format=commit %H", ...range]);
	if (log.code !== 0 || !log.stdout.trim()) return new Map();
	const ids = await git(main, ["patch-id", "--stable"], log.stdout);
	return new Map(ids.stdout.split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => p.length === 2).map(([id, sha]) => [sha!, id!]));
}

/**
 * The commits of `base..tip` whose patch the trunk already holds under another hash, as a rebase finds them: an
 * iteration that took the effort's branch after its compaction merged by rebase holds those commits. The trunk's side is
 * every commit on `base` since the range forked from it (the common ancestor of the range's boundary). Empty when none.
 */
async function onTrunkAlready(main: string, base: string, tip: string): Promise<Set<string>> {
	const boundary = ((await out1(main, ["rev-list", "--boundary", `${base}..${tip}`])) ?? "").split("\n").filter((l) => l.startsWith("-")).map((l) => l.slice(1).trim());
	if (!boundary.length) return new Set();
	const fork = boundary.length === 1 ? boundary[0]! : await out1(main, ["merge-base", "--octopus", ...boundary]);
	if (!fork || (await out1(main, ["rev-parse", base])) === fork) return new Set();
	const mine = await patchIds(main, [`${base}..${tip}`]);
	if (!mine.size) return new Set();
	// Only the trunk's commits touching the range's files can be copies of its commits (a copy touches the same files, so
	// its patch over them alone is the whole patch): the trunk's side is read for those paths only, never its whole history.
	const files = [...new Set(((await out1(main, ["log", "--no-merges", "--no-renames", "--name-only", "--format=", `${base}..${tip}`])) ?? "").split("\n").filter(Boolean))];
	if (!files.length) return new Set();
	const theirs = new Set((await patchIds(main, [`${fork}..${base}`, "--", ...files.map((f) => `:(literal)${f}`)])).values());
	return new Set([...mine].filter(([, id]) => theirs.has(id)).map(([sha]) => sha));
}

// ---- the plan

export type Refusal = { step: "check" | "condense" | "subjects" | "compact"; why: string; items?: string[] };
export type WorktreeNote = { path: string; branch: string | null; dive?: string | null };
/**
 * One commit of the compacted branch: its bucket (as core labels it, `root(hero)`, `feat(x)`, `misc`), its subject and
 * message, the files it sets to their end state, and the original commits that fed it (`<short sha> <subject>`, oldest first).
 */
export type BucketCommit = { bucket: string; subject: string; message: string; files: string[]; sources: string[]; sha?: string };
export type Plan = {
	effort: string;
	branch: string;
	trunk: string;
	remote: string;
	/** origin/<branch> before the push. */
	old: string | null;
	/** What the lease push holds origin's branch to: `old`, else the lease a close replaces. */
	lease: string | null;
	base: string | null;
	/** Commits on the branch the trunk lacks, records included. */
	commits: number;
	records: number;
	/** The compacted commits, in the order written. */
	buckets: BucketCommit[];
	/** The whole-branch re-check (core's check-commit-subjects over trunk..branch) run before compacting; mode `off`: none, the hero's check off. */
	subjects: { mode: string | null; why: string; commits: number } | null;
	/** How the commits were built: by bucket (the running core has the commit-subjects functions), else by feat, replaying each feat's commits or, when they interleave, by files. */
	how: "by-buckets" | "by-commits" | "by-files" | null;
	/** Dives still packed on the branch: listed, never touched. */
	packed: string[];
	refusals: Refusal[];
	tree: { rebased: string | null; compacted: string | null; equal: boolean; branch?: string } | null;
	/** The compacted tip, when the plan is clean. */
	tip: string | null;
	notes: string[];
};

export type PlanOpts = {
	main: string;
	pilot: string;
	effort: { name: string; branch: string };
	remote?: string;
	/** Skips the fetch (tests that set the remote refs themselves). */
	noFetch?: boolean;
	/**
	 * Plans the branch as if origin had this commit (the lease too): an iteration's close, on a dry run, plans the effort's
	 * branch as it will be once fast-forwarded to the iteration.
	 */
	at?: string;
	/**
	 * The lease the push holds, when origin's branch isn't `at`: a close started over after review replaces its own
	 * earlier compaction on origin, which the iteration doesn't hold, so that branch is never fast-forwarded to `at`.
	 */
	lease?: string;
	/**
	 * What the whole-branch re-check reads, when not `at`: a close re-checks the iteration as origin has it, before katy's
	 * own merge of the trunk into it.
	 */
	checkHead?: string;
	/** The gist after a bucket's prefix, by the bucket's label (`root(hero)`, `feat(x)`, `misc`, `katy`): `--gist:<bucket> <text>`. */
	gists?: Record<string, string>;
};

/** The worktrees of the hero (the main checkout included) whose branch records to `branch`, with any dive on deck there. */
export async function worktreesOn(main: string, branch: string): Promise<{ path: string; branch: string | null; dive: string | null; home: string | null }[]> {
	const targets = await recordTargets(main);
	const target = `refs/heads/${branch}`;
	const homes = [...targets].filter(([b, t]) => !DIVE_BRANCH.test(b) && (t === target || b === branch)).map(([b]) => b);
	const out: { path: string; branch: string | null; dive: string | null; home: string | null }[] = [];
	for (const w of parseWorktrees((await git(main, ["worktree", "list", "--porcelain"])).stdout)) {
		if (w.prunable || !existsSync(w.path)) continue;
		const b = w.branch;
		if (!b) continue;
		const dive = b.match(DIVE_BRANCH);
		if (dive) {
			// A dive branch's token is sha256(<toplevel>/<home branch>/<email>): it records to whichever home matches.
			const email = (await out1(w.path, ["config", "user.email"])) ?? "";
			const top = (await out1(w.path, ["rev-parse", "--show-toplevel"])) ?? w.path;
			const home = homes.find((h) => diverToken(top, h, email) === dive[1] || diverToken(w.path, h, email) === dive[1]);
			if (home) out.push({ path: resolve(w.path), branch: b, dive: b.slice(-36), home });
			continue;
		}
		if (homes.includes(b)) out.push({ path: resolve(w.path), branch: b, dive: null, home: b });
	}
	return out;
}

/** Where a doc can live: the primary root's `kb/`, or an effort root's folder `efforts/<name>/` (docs minted while it's current). */
const DOC_DIR = String.raw`(?:kb|efforts\/[^/\s]+)`;
/** A doc's path (anywhere in the tree), capturing its id. */
const DOC_PATH = new RegExp(String.raw`(?:^|\/)${DOC_DIR}\/([0-9a-f-]{36})\.md$`);
/** A link's key line (`  - <doc path>.md:`), capturing the id it points at. */
const DOC_LINK_KEY = new RegExp(String.raw`(?:^|[\s/])${DOC_DIR}\/([0-9a-f-]{36})\.md:\s*$`);

/**
 * Dives whose docs are still in the tree at `rev` (`kb/<id>.md` or `efforts/<name>/<id>.md`, anywhere), landed or not:
 * legacy's, by the `landed.dive` and `packed.dive` links their feats hold; work's (`kind: dive`), by `meta.outcome`
 * (landed; absent: still open).
 */
export async function divesAt(main: string, rev: string): Promise<{ landed: string[]; packed: string[] }> {
	const files = new Set((await must(main, ["ls-tree", "-r", "--name-only", rev])).split("\n").flatMap((p) => p.match(DOC_PATH)?.[1] ?? []));
	const grep = await git(main, ["grep", "-h", "-B1", "-E", "^\\s+rel:\\s*(landed|packed)\\.dive\\s*$", rev, "--", "*.md"]);
	const landed = new Set<string>();
	const packed = new Set<string>();
	let last: string | null = null;
	for (const line of grep.stdout.split("\n")) {
		const key = line.match(DOC_LINK_KEY);
		if (key) {
			last = key[1]!;
			continue;
		}
		const rel = line.match(/rel:\s*(landed|packed)\.dive/);
		if (rel && last && files.has(last)) (rel[1] === "landed" ? landed : packed).add(last);
		last = null;
	}
	// work's dives: `kind: dive` with an `outcome` once over.
	const kinds = await git(main, ["grep", "-l", "-E", "^kind: (work:)?dive$", rev, "--", "*.md"]);
	for (const hit of kinds.stdout.split("\n").filter(Boolean)) {
		const path = hit.slice(rev.length + 1);
		const id = path.match(DOC_PATH)?.[1];
		if (!id || landed.has(id) || packed.has(id)) continue;
		const text = (await git(main, ["show", `${rev}:${path}`])).stdout;
		const fm = text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
		const outcome = fm.match(/^ {2}outcome: (\S+)/m)?.[1];
		if (outcome === "landed") landed.add(id);
		else if (!outcome) packed.add(id);
	}
	return { landed: [...landed].sort(), packed: [...packed].sort() };
}

/**
 * The whole plan, changing no ref and no working tree: the check (no dive on deck, no dirty or ahead worktree recording to
 * the branch), the condense check (no landed dive left undropped), the whole-branch re-check of commit subjects (core's
 * check-commit-subjects over trunk..branch, so a commit pushed with `--no-verify` stops it), and the compaction (the commits
 * replayed onto the trunk as a rebase would, then rebuilt as one commit per bucket, core's classifier deciding each file's),
 * with the tree check. Writes commit objects only.
 */
export async function planPush(o: PlanOpts): Promise<Plan> {
	const { main } = o;
	const branch = o.effort.branch;
	const remote = o.remote ?? "origin";
	const trunk = await trunkOf(main);
	const plan: Plan = { effort: o.effort.name, branch, trunk, remote, old: null, lease: null, base: null, commits: 0, records: 0, buckets: [], subjects: null, how: null, packed: [], refusals: [], tree: null, tip: null, notes: [] };
	if (!o.noFetch) {
		const f = await git(main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`, `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
		if (f.code !== 0) {
			plan.refusals.push({ step: "check", why: `couldn't fetch ${trunk} and ${branch} from ${remote}: ${f.stderr.trim().split("\n").pop() ?? ""}` });
			return plan;
		}
	}
	plan.old = await out1(main, ["rev-parse", "-q", "--verify", `${o.at ?? `refs/remotes/origin/${branch}`}^{commit}`]);
	plan.base = await out1(main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${trunk}^{commit}`]);
	if (!plan.old || !plan.base) {
		plan.refusals.push({ step: "check", why: `origin has no ${plan.old ? trunk : branch}` });
		return plan;
	}
	plan.lease = o.lease ?? plan.old;

	// 1. The check: nothing on deck, nothing uncommitted or unpushed, in any worktree recording to the branch.
	const on = await worktreesOn(main, branch);
	const decks = on.filter((w) => w.dive);
	if (decks.length) plan.refusals.push({ step: "check", why: `a dive is on deck recording to ${branch}: pack or land it first`, items: decks.map((w) => `${w.path}: dive ${w.dive}`) });
	const dirty: string[] = [];
	const ahead: string[] = [];
	for (const w of on) {
		const st = await out1(w.path, ["status", "--porcelain", "--untracked-files=no"]);
		if (st === null || st) dirty.push(w.path);
		const n = Number((await out1(w.path, ["rev-list", "--count", "HEAD", `^${plan.old}`])) ?? "0");
		if (!w.dive && n > 0) ahead.push(`${w.path} (${w.branch}): ${n} commit${n === 1 ? "" : "s"} not on origin/${branch}`);
	}
	if (dirty.length) plan.refusals.push({ step: "check", why: "uncommitted changes in a worktree recording to the branch: commit or stash them first", items: dirty });
	if (ahead.length) plan.refusals.push({ step: "check", why: `a worktree holds commits origin/${branch} lacks: push them (or drop them) first`, items: ahead });

	// 2. Condense: katy records finished dives' learnings in their docs and drops them before Push; this only checks.
	// Only the branch's own: a dive the trunk already holds landed and undropped is the trunk's to tidy.
	const dives = await divesAt(main, plan.old);
	const onTrunk = await divesAt(main, plan.base);
	dives.landed = dives.landed.filter((d) => !onTrunk.landed.includes(d));
	// An open (packed or held) dive whose doc the branch changed: its ref was cut from the branch's history, which the
	// compaction rewrites, so jumping it after the push would replay commits that live on under other hashes and conflict
	// (as three packed dives once were). Refused, listed: land, bail or drop them first.
	// Every copy of a dive's doc counts (its id in kb/ and an effort's folder alike): a change to any of them is a change.
	const blobs = async (rev: string) => {
		const out = new Map<string, string>();
		for (const l of (await must(main, ["ls-tree", "-r", rev])).split("\n")) {
			const [, blob, path] = l.match(/^\S+ blob (\S+)\t(.*)$/) ?? [];
			const id = path?.match(DOC_PATH)?.[1];
			if (blob && id) out.set(id, [out.get(id), `${path} ${blob}`].filter(Boolean).join("\n"));
		}
		return out;
	};
	const [onBranch, onBase] = [await blobs(plan.old), await blobs(plan.base)];
	dives.packed = dives.packed.filter((d) => !onTrunk.packed.includes(d) || onBranch.get(d) !== onBase.get(d));
	plan.packed = dives.packed;
	if (dives.landed.length) plan.refusals.push({ step: "condense", why: "landed dives not yet dropped: drop them first (katy condenses)", items: dives.landed });
	if (dives.packed.length) plan.refusals.push({ step: "condense", why: `open dives recorded on ${branch}: their refs were cut from the history the push rewrites, so none could be jumped after it; land, bail or drop them first`, items: dives.packed });

	// 3. The re-check, only when the hero's config (at the history compacted) turns the check on for the branch: the
	// branch's whole history since the trunk, as core's pre-push hook judges a push. Every commit on it passed that hook
	// unless pushed with --no-verify: such a commit stops the push here, named with the subject it needs. Off, nothing is
	// re-checked. Either way the compaction is by bucket when the running core has the functions (buckets by default),
	// else by feat, which needs nothing of core; the check on with no such core is refused.
	const setting = await subjectsSetting(main, { rev: plan.old, branch, trunk });
	const core: CoreRef | null = coreSubjects();
	if (setting.on) {
		if (!core) {
			plan.subjects = { mode: null, why: CORE_TOO_OLD, commits: 0 };
			plan.refusals.push({ step: "subjects", why: CORE_TOO_OLD });
			return plan;
		}
		const checked = await recheck(main, { base: plan.base, head: o.checkHead ?? plan.old, branch, trunk, remote });
		plan.subjects = { mode: checked.mode, why: checked.why, commits: checked.commits };
		if (!checked.ok) plan.refusals.push({ step: "subjects", why: `${branch} holds commits core's commit-subjects check refuses (pushed with --no-verify?): fix them (reword or split) and push them with the hook, then run again`, items: checked.refusals });
	} else plan.subjects = { mode: "off", why: setting.why, commits: 0 };

	// 4. Compact: replay onto the trunk (the rebase), then rebuild per bucket (or, on a core without the functions, per feat); the trees must match.
	// A commit the trunk holds under another hash (the same patch: an earlier compaction merged by rebase) goes, as a
	// rebase drops it: an iteration that took the effort's branch after such a merge holds those commits, saying nothing new.
	const upstream = await onTrunkAlready(main, plan.base, plan.old);
	const all = await commitsOf(main, `${plan.base}..${plan.old}`);
	const commits = all.filter((c) => !upstream.has(c.sha));
	if (upstream.size) plan.notes.push(`${upstream.size} commit${upstream.size === 1 ? "" : "s"} origin/${trunk} already holds under other hashes left out, as a rebase drops them`);
	plan.commits = commits.length;
	plan.records = commits.filter((c) => isRecordCommit(c.subject)).length;
	const grouped = core ? null : groupCommits(commits);
	if (grouped?.unclear.length) plan.refusals.push({ step: "compact", why: "commits with no feat label whose files no one feat owns: label them (reword) first", items: grouped.unclear.map((c) => `${c.sha.slice(0, 10)} ${c.subject}`) });
	if (!commits.length) {
		plan.refusals.push({ step: "compact", why: `${branch} holds nothing ${trunk} lacks: nothing to push` });
		return plan;
	}
	// Merges: the replay below takes each commit's change against its first parent, so what a merge commit itself resolves
	// (callers updated for a trunk rename) is in no replayed commit. On the trunk's tip the branch's own tree is the truth
	// the compaction must equal; off it, a range with merges can't be replayed faithfully, so it is refused.
	const onTip = (await git(main, ["merge-base", "--is-ancestor", plan.base, plan.old])).code === 0;
	const merges = ((await out1(main, ["rev-list", "--merges", `${plan.base}..${plan.old}`])) ?? "").split("\n").filter(Boolean);
	if (merges.length && !onTip) {
		plan.refusals.push({ step: "compact", why: `${branch} holds merge commits and isn't on origin/${trunk}'s tip: bring origin/${trunk} in (merge or rebase) first, so the compaction can check it against the branch's own tree`, items: merges.map((m) => m.slice(0, 10)) });
		return plan;
	}
	// Fixed dates and identity per run, so the plan reads the same however long it takes.
	const when = new Date().toISOString();
	const env: Record<string, string> = { GIT_COMMITTER_DATE: when, GIT_AUTHOR_DATE: when };
	const rebased = await replay(main, plan.base, commits, env);
	if ("conflict" in rebased) {
		plan.refusals.push({ step: "compact", why: `${branch} doesn't rebase cleanly onto origin/${trunk}: rebase it by hand first`, items: [`${rebased.conflict.sha.slice(0, 10)} ${rebased.conflict.subject}: ${rebased.why}`] });
		return plan;
	}
	// On the trunk's tip the branch's own tree is what the push must keep: it holds what merges resolved, which no replayed
	// commit carries. Off it (no merges, checked above), the rebased tree is.
	const want = onTip ? await must(main, ["rev-parse", `${plan.old}^{tree}`]) : rebased.tree;
	if (!core) return byFeat(plan, { main, branch, grouped: grouped!, rebased, want, onTip, merges, env, gists: o.gists ?? {} });
	plan.how = "by-buckets";
	const built = await byBuckets(main, plan.base, want, commits, core, capeBuckets(main, core.id), o.gists ?? {}, env, `${plan.base}..${plan.old}`);
	if ("why" in built) {
		plan.refusals.push({ step: "compact", why: built.why, ...(built.items ? { items: built.items } : {}) });
		return plan;
	}
	plan.buckets = built.buckets;
	const compactTree = await must(main, ["rev-parse", `${built.tip}^{tree}`]);
	// Each bucket's files are set to their end state in `want`, so what a merge resolved is kept: the compacted tree must be it.
	const equal = compactTree === want;
	plan.tree = { rebased: rebased.tree, compacted: compactTree, equal, ...(onTip ? { branch: want } : {}) };
	if (!equal) {
		plan.refusals.push({ step: "compact", why: onTip ? `the compacted tree isn't the branch's own tree: ${merges.length ? `work its merge commits (${merges.map((m) => m.slice(0, 10)).join(", ")}) resolved would be lost` : "something would be lost"}; nothing pushed` : "the compacted tree isn't the rebased tree: nothing pushed", ...(merges.length ? { items: merges.map((m) => m.slice(0, 10)) } : {}) });
		return plan;
	}
	// A compacted commit must pass the check it will be pushed through: each touches one bucket, by core's classifier at its
	// own tree. Only refused with the hero's check on (no check judges the push otherwise): off, it is a note.
	const strays = built.buckets.flatMap((b) => {
		const got = core.lib.commitBuckets(main, b.sha!, capeBuckets(main, core.id)).files.filter((f) => core.lib.bucketLabel(f.bucket) !== b.bucket);
		return got.length ? [`${b.subject}: ${got.map((f) => `${f.path} is ${core.lib.bucketLabel(f.bucket)}`).join(", ")}`] : [];
	});
	if (strays.length && !setting.on) plan.notes.push(`a compacted commit touches files of another bucket at its own tree (the hero's check is off, so it goes as it is): ${strays.join("; ")}`);
	else if (strays.length) {
		plan.refusals.push({ step: "compact", why: "a compacted commit would touch files of another bucket at its own tree (a link or root changes between buckets): split the branch's commits by hand", items: strays });
		return plan;
	}
	// Only a clean plan has a tip to push: any refusal leaves nothing to push.
	if (!plan.refusals.length) plan.tip = built.tip;
	return plan;
}

export type FeatCommit = { feat: string; commits: number; records: number; subjects: string[]; files: number; message: string; sha?: string };

const featCommit = (g: Group, message: string): FeatCommit => ({
	feat: g.feat,
	commits: g.commits.length,
	records: g.commits.filter((c) => isRecordCommit(c.subject)).length,
	subjects: g.commits.filter((c) => !isRecordCommit(c.subject) && !isBookkeeping(c.subject)).map((c) => c.subject),
	files: new Set(g.commits.flatMap((c) => c.files)).size,
	message,
});

type FeatBuilt = { tip: string; feats: FeatCommit[] };

/** One commit per feat, each its commits' changes replayed together in order; a conflict names the commit that didn't apply. */
async function byCommits(main: string, base: string, groups: Group[], env: Record<string, string>, o: { branch: string; old: string; gists: Record<string, string> }): Promise<FeatBuilt | { conflict: string }> {
	let tip = base;
	let tree = await must(main, ["rev-parse", `${base}^{tree}`]);
	const feats: FeatCommit[] = [];
	for (const g of groups) {
		const r = await replay(main, tip, g.commits, env);
		if ("conflict" in r) return { conflict: `${r.conflict.sha.slice(0, 10)} ${r.conflict.subject}: ${r.why}` };
		const fc = featCommit(g, featMessage(g, { ...o, gist: o.gists[groupLabel(g)] }));
		feats.push(fc);
		if (r.tree === tree) continue; // records only, no change of its own: no commit
		tree = r.tree;
		tip = await must(main, ["commit-tree", r.tree, "-p", tip, "-F", "-"], fc.message, env);
		fc.sha = tip;
	}
	return { tip, feats };
}

/**
 * One commit per feat, by files: each file the branch changes (base to the rebased tip) belongs to the feat whose commits
 * touch it most (ties: the later); feat k's commit sets its files to their end state. Built in a temporary index, never a
 * working tree. A feat left with no file of its own still gets its commit (empty), so the history reads by feat.
 */
async function byFiles(main: string, base: string, rebasedTip: string, groups: Group[], env: Record<string, string>, o: { branch: string; old: string; gists: Record<string, string> }): Promise<FeatBuilt> {
	const raw = await must(main, ["diff", "--no-renames", "--raw", "--no-abbrev", "-z", base, rebasedTip]);
	const parts = raw.split("\0");
	const entries = new Map<string, string>(); // path -> "mode sha"
	for (let k = 0; k + 1 < parts.length; k += 2) {
		const head = parts[k]!.replace(/^:/, "").split(" ");
		const path = parts[k + 1]!;
		if (!path || head.length < 5) continue;
		entries.set(path, head[4]!.startsWith("D") ? "0 0000000000000000000000000000000000000000" : `${head[1]} ${head[3]}`);
	}
	const count = new Map<string, Map<number, number>>();
	groups.forEach((g, i) => {
		for (const c of g.commits) for (const p of c.files) if (entries.has(p)) count.set(p, (count.get(p) ?? new Map()).set(i, (count.get(p)?.get(i) ?? 0) + 1));
	});
	const owner = new Map<string, number>();
	// KATY.md goes in the `katy:` commit whenever there is one, so that commit touches KATY.md alone, as a hero takes it.
	const katy = groups.findIndex((g) => g.feat === KATY_LABEL);
	for (const p of entries.keys()) {
		if (katy >= 0 && p === KATY_FILE) {
			owner.set(p, katy);
			continue;
		}
		let best = groups.length - 1;
		let n = -1;
		for (const [i, c] of count.get(p) ?? []) if (c > n || (c === n && i > best)) [best, n] = [i, c];
		owner.set(p, best);
	}
	const dir = mkdtempSync(join(tmpdir(), "katy-push-"));
	const index = join(dir, "index");
	const env2 = { ...env, GIT_INDEX_FILE: index };
	let tip = base;
	const feats: FeatCommit[] = [];
	try {
		await must(main, ["read-tree", base], undefined, env2);
		for (let i = 0; i < groups.length; i++) {
			const g = groups[i]!;
			const mine = [...owner].filter(([, k]) => k === i).map(([p]) => p);
			const lines = mine.map((p) => `${entries.get(p)}\t${p}`);
			if (lines.length) await must(main, ["update-index", "--index-info"], `${lines.join("\n")}\n`, env2);
			const tree = await must(main, ["write-tree"], undefined, env2);
			const note = mine.length ? "" : "\n(No file of its own: its changes are in files shared with other feats, carried by the feat that changed each most.)\n";
			const fc = featCommit(g, featMessage(g, { ...o, gist: o.gists[groupLabel(g)] }) + note);
			fc.files = mine.length;
			tip = await must(main, ["commit-tree", tree, "-p", tip, "-F", "-"], fc.message, env);
			fc.sha = tip;
			feats.push(fc);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	return { tip, feats };
}

/**
 * The rest of a plan by feat (a core without the commit-subjects functions, the hero's check off), as katy:push compacted before mechanical subjects: one
 * commit per feat, first by replaying each feat's commits together, else (feats' commits interleave on shared files) by
 * files, each changed file's end state in the feat that changed it most; then the tree check. Each feat commit is listed
 * as a bucket commit, its bucket the group's label (`feat(<name>)`, `root(<scope>)`, `katy`).
 */
async function byFeat(plan: Plan, o: { main: string; branch: string; grouped: Grouped; rebased: { tip: string; tree: string }; want: string; onTip: boolean; merges: string[]; env: Record<string, string>; gists: Record<string, string> }): Promise<Plan> {
	const { main, grouped, rebased, want, onTip, merges, env } = o;
	const base = plan.base!;
	const old = plan.old!;
	const labels = grouped.groups.map(groupLabel);
	const unknown = Object.keys(o.gists).filter((key) => !labels.includes(key));
	if (unknown.length) {
		plan.refusals.push({ step: "compact", why: `--gist names groups this push writes no commit for: ${unknown.join(", ")}; its groups are ${labels.join(", ")}` });
		return plan;
	}
	const opts = { branch: o.branch, old, gists: o.gists };
	plan.how = "by-commits";
	let built = await byCommits(main, base, grouped.groups, env, opts);
	if ("conflict" in built) {
		plan.how = "by-files";
		plan.notes.push(`feats' commits interleave on shared files (${built.conflict}), so each changed file's end state goes in the feat whose commits changed it most`);
		built = await byFiles(main, base, rebased.tip, grouped.groups, env, opts);
	}
	const tip = built.tip;
	let parent = base;
	for (const f of built.feats) {
		const g = grouped.groups.find((each) => each.feat === f.feat)!;
		const files = f.sha ? (await must(main, ["diff-tree", "--no-commit-id", "--no-renames", "--name-only", "-r", parent, f.sha])).split("\n").filter(Boolean) : [];
		if (f.sha) parent = f.sha;
		plan.buckets.push({ bucket: groupLabel(g), subject: f.message.split("\n")[0]!, message: f.message, files, sources: g.commits.map((c) => `${c.sha.slice(0, 7)} ${c.subject}`), ...(f.sha ? { sha: f.sha } : {}) });
	}
	const compactTree = await must(main, ["rev-parse", `${tip}^{tree}`]);
	const equal = compactTree === want && rebased.tree === want;
	plan.tree = { rebased: rebased.tree, compacted: compactTree, equal, ...(onTip ? { branch: want } : {}) };
	if (!equal) {
		plan.refusals.push({ step: "compact", why: onTip ? `the compacted tree isn't the branch's own tree: ${merges.length ? `work its merge commits (${merges.map((m) => m.slice(0, 10)).join(", ")}) resolved would be lost` : "something would be lost"}; nothing pushed` : "the compacted tree isn't the rebased tree: nothing pushed", ...(merges.length ? { items: merges.map((m) => m.slice(0, 10)) } : {}) });
		return plan;
	}
	// Only a clean plan has a tip to push: any refusal leaves nothing to push.
	if (!plan.refusals.length) plan.tip = tip;
	return plan;
}

/** Each commit's full message, by sha, for a range. */
async function messagesOf(main: string, range: string): Promise<Map<string, string>> {
	const log = await must(main, ["log", "--no-merges", "--format=%x01%H%x00%B", range]);
	const out = new Map<string, string>();
	for (const chunk of log.split("\x01").filter((c) => c.trim())) {
		const at = chunk.indexOf("\0");
		if (at > 0) out.set(chunk.slice(0, at).trim(), chunk.slice(at + 1));
	}
	return out;
}

type Built = { tip: string; buckets: BucketCommit[] };

/**
 * One commit per bucket (goal mechanical-commit-subjects): every file the branch changes, base to `tree`, falls in the bucket
 * core's classifier gives it at the final tree (a deleted file at the trunk's), as if the whole branch were one commit; the
 * buckets go in core's order (root(hero), each root in `roots:` order, each feat as it first appeared, cape buckets, agents,
 * misc), each commit setting its files to their end state, in a temporary index, never a working tree. A commit's subject is
 * its bucket's prefix and a gist: `--gist:<bucket>`'s, else the one non-bookkeeping commit that fed it, else `update <n> docs`;
 * its body lists the commits that fed it (those touching its files), oldest first, with their short hashes, then the union of
 * their Signed-off-by lines. Tool Co-Authored-By trailers are dropped.
 */
async function byBuckets(main: string, base: string, tree: string, commits: Commit[], core: CoreRef, declared: CapeBucket[], gists: Record<string, string>, env: Record<string, string>, range: string): Promise<Built | { why: string; items?: string[] }> {
	const raw = await must(main, ["diff", "--no-renames", "--raw", "--no-abbrev", "-z", base, tree]);
	const parts = raw.split("\0");
	const entries = new Map<string, string>(); // path -> "mode sha"
	for (let k = 0; k + 1 < parts.length; k += 2) {
		const head = parts[k]!.replace(/^:/, "").split(" ");
		const path = parts[k + 1]!;
		if (!path || head.length < 5) continue;
		entries.set(path, head[4]!.startsWith("D") ? "0 0000000000000000000000000000000000000000" : `${head[1]} ${head[3]}`);
	}
	if (!entries.size) return { why: "the branch changes nothing the trunk lacks: nothing to push" };
	// The whole branch as one commit on the trunk: core classifies its files at the final tree, deleted ones at the trunk's.
	const whole = await must(main, ["commit-tree", tree, "-p", base, "-m", "katy:push classifies the branch"], undefined, env);
	let classified: CommitBuckets;
	try {
		classified = core.lib.commitBuckets(main, whole, declared);
	} catch (error) {
		return { why: `core's classifier could not read the branch: ${(error as Error).message}` };
	}
	const bucketOf = new Map(classified.files.map((f) => [f.path, f.bucket]));
	const label = (b: Bucket) => core.lib.bucketLabel(b);
	// First appearance in the original history decides the order among feats; files no commit touched (a merge's) come last.
	const seen: Bucket[] = [];
	for (const c of commits) for (const p of c.files) if (bucketOf.has(p)) seen.push(bucketOf.get(p)!);
	seen.push(...classified.files.map((f) => f.bucket));
	const order = core.lib.orderBuckets(seen);
	const unknown = Object.keys(gists).filter((key) => !order.some((b) => label(b) === key));
	if (unknown.length) return { why: `--gist names buckets this push writes no commit for: ${unknown.join(", ")}; its buckets are ${order.map(label).join(", ")}` };
	const messages = await messagesOf(main, range);
	const dir = mkdtempSync(join(tmpdir(), "katy-push-"));
	const index = join(dir, "index");
	const env2 = { ...env, GIT_INDEX_FILE: index };
	let tip = base;
	const out: BucketCommit[] = [];
	try {
		await must(main, ["read-tree", base], undefined, env2);
		for (const bucket of order) {
			const files = [...entries.keys()].filter((p) => bucketOf.get(p)?.prefix === bucket.prefix);
			if (!files.length) continue;
			const fed = commits.filter((c) => c.files.some((p) => files.includes(p)));
			const said = fed.filter((c) => !isRecordCommit(c.subject) && !isBookkeeping(c.subject));
			const gist = gists[label(bucket)]?.trim() || (said.length === 1 ? gistOf(said[0]!.subject) : "") || `update ${files.length} ${files.every((p) => p.endsWith(".md")) ? (files.length === 1 ? "doc" : "docs") : files.length === 1 ? "file" : "files"}`;
			const subject = `${bucket.prefix} ${gist.replace(/\s+/g, " ")}`;
			const sources = fed.map((c) => `${c.sha.slice(0, 7)} ${c.subject}`);
			const signed: string[] = [];
			for (const c of fed) for (const line of (messages.get(c.sha) ?? "").split("\n")) if (/^Signed-off-by:\s*\S/i.test(line.trim()) && !signed.includes(line.trim())) signed.push(line.trim());
			const message = `${[subject, "", ...sources, ...(signed.length ? ["", ...signed] : [])].join("\n")}\n`;
			await must(main, ["update-index", "--index-info"], `${files.map((p) => `${entries.get(p)}\t${p}`).join("\n")}\n`, env2);
			const written = await must(main, ["write-tree"], undefined, env2);
			tip = await must(main, ["commit-tree", written, "-p", tip, "-F", "-"], message, env);
			out.push({ bucket: label(bucket), subject, message, files, sources, sha: tip });
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
	return { tip, buckets: out };
}

/** How a lease push went: pushed, or refused with git's (and core's pre-push hook's) words verbatim. */
export type LeasePushed = { ok: true } | { ok: false; why: string; output: string };

/**
 * The lease push of a compacted branch, which katy runs itself once it has the pilot's word: `git push
 * --force-with-lease=<branch>:<lease> <remote> <tip>:refs/heads/<branch>`, never `--no-verify`, so core's pre-push hook (and
 * the worn capes' pre-push gates it runs) judge it as they judge any push; a refusal comes back with their words.
 */
export async function leasePush(main: string, o: { remote: string; branch: string; lease: string; tip: string }): Promise<LeasePushed> {
	const args = ["push", `--force-with-lease=${o.branch}:${o.lease}`, o.remote, `${o.tip}:refs/heads/${o.branch}`];
	const r = await git(main, args);
	if (r.code === 0) return { ok: true };
	const output = `${r.stdout}${r.stderr}`.trim();
	return { ok: false, why: output.split("\n").filter(Boolean).pop() ?? `exit ${r.code}`, output };
}

export type Realigned = { path: string; branch: string; result: "reset" | "current" | "skipped"; from?: string; why?: string };

/** Moves each clean worktree recording to the branch, whose branch is at or behind the old tip, onto the new tip (`git reset --keep`). */
export async function realign(main: string, branch: string, old: string, tip: string): Promise<Realigned[]> {
	const out: Realigned[] = [];
	for (const w of await worktreesOn(main, branch)) {
		if (w.dive || !w.branch) continue;
		const head = (await out1(w.path, ["rev-parse", "HEAD"])) ?? "";
		if (head === tip) {
			out.push({ path: w.path, branch: w.branch, result: "current" });
			continue;
		}
		const st = await out1(w.path, ["status", "--porcelain", "--untracked-files=no"]);
		if (st) {
			out.push({ path: w.path, branch: w.branch, result: "skipped", from: head, why: "uncommitted changes" });
			continue;
		}
		if ((await git(w.path, ["merge-base", "--is-ancestor", head, old])).code !== 0) {
			out.push({ path: w.path, branch: w.branch, result: "skipped", from: head, why: `holds commits the old tip lacks: git -C ${w.path} rebase --onto ${tip.slice(0, 12)} ${old.slice(0, 12)}` });
			continue;
		}
		const r = await git(w.path, ["reset", "-q", "--keep", tip]);
		out.push(r.code === 0 ? { path: w.path, branch: w.branch, result: "reset", from: head } : { path: w.path, branch: w.branch, result: "skipped", from: head, why: r.stderr.trim().split("\n").pop() ?? "reset failed" });
	}
	return out;
}

// ---- the pushed state: what katy pushed, kept until the PR is described

/** Where a push katy made is kept until katy:push has described its PR (a rerun finishes it, pushing nothing). */
export const pendingFile = (main: string) => join(main, ".nosedive", "local", "katy", "push.json");
/**
 * A prepared push. An iteration's close (`katy:push --close-iteration`) adds `iteration` (the one it closes) and `source`
 * (the iteration's tip the effort's branch was fast-forwarded to), and, once the PR is described, `phase: merge` and the
 * PR's `pr` id: the next run waits for that PR to merge, then cuts the next iteration. While it waits, `watch` is the PR
 * watch on that PR (lib/katy/close-continue.ts), so katy's wait hands back the close once the PR merges.
 */
export type Pending = { effort: string; branch: string; old: string; tip: string; at: string; iteration?: { n: number; branch: string }; source?: string; phase?: "push" | "merge"; pr?: string | null; done?: boolean; watch?: CloseWatch };
/** The PR watch a close waiting for its PR to merge set (katy-rpc 1.28.15): its id, the PR's URL and the katy thread it reports to. */
export type CloseWatch = { id: string; pr: string; thread: string; at: string };
export function readPending(main: string): Pending | null {
	try {
		return JSON.parse(readFileSync(pendingFile(main), "utf8")) as Pending;
	} catch {
		return null;
	}
}
export function writePending(main: string, p: Pending) {
	mkdirSync(dirname(pendingFile(main)), { recursive: true });
	writeFileSync(pendingFile(main), `${JSON.stringify(p, null, 2)}\n`);
}
export const clearPending = (main: string) => rmSync(pendingFile(main), { force: true });

/** Where the pilot's words a lease push spent are kept: each request (or Wrap up for me) authorizes one push. */
export const wordsFile = (main: string) => join(main, ".nosedive", "local", "katy", "push-words.json");
/** The most spent words kept: the oldest are forgotten first. */
const WORDS_KEPT = 500;
export function spentWords(main: string): string[] {
	try {
		const read = JSON.parse(readFileSync(wordsFile(main), "utf8")) as unknown;
		return Array.isArray(read) ? read.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}
export function spendWord(main: string, id: string): void {
	const kept = spentWords(main).filter((each) => each !== id);
	mkdirSync(dirname(wordsFile(main)), { recursive: true });
	writeFileSync(wordsFile(main), `${JSON.stringify([...kept, id].slice(-WORDS_KEPT), null, 2)}\n`);
}

/** Whether origin now has the prepared tip (`pushed`), still the old one (`waiting`), or moved on (`moved`: plan again). */
export async function pendingState(main: string, pending: Pending, remote = "origin"): Promise<"pushed" | "waiting" | "moved"> {
	await git(main, ["fetch", "-q", remote, `+refs/heads/${pending.branch}:refs/remotes/origin/${pending.branch}`]);
	const now = await out1(main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${pending.branch}^{commit}`]);
	return now === pending.tip ? "pushed" : now === pending.old ? "waiting" : "moved";
}
