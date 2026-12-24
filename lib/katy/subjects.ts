import { readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./gitx.ts";

// Mechanical commit subjects (goal mechanical-commit-subjects), katy's side: the files a commit touches decide its subject.
// The classifier and the check are core's library functions (commit-buckets, check-commit-subjects), never katy's own:
// katy:push compacts a branch with core's commitBuckets and orderBuckets, and re-checks a whole branch with core's
// checkCommitSubjects before it compacts, describes the PR or asks to merge. Core is reached as it runs katy: the capes
// it hands an action (`ctx.capes`, core first) or the core it loaded katy's bundle with; a test hands it a built core.

/** One bucket a touched file falls in, as core's commit-buckets gives it: `prefix` is the subject's start, colon included. */
export type Bucket = { kind: string; name: string; prefix: string; rank: number };
/** A file name a worn cape declares as a bucket, at any depth, in worn-cape order. */
export type CapeBucket = { file: string; bucket: string; cape: string };
/** A commit's touched files, each in its bucket. */
export type CommitBuckets = { sha: string; short: string; subject: string; files: { path: string; bucket: Bucket }[] };
/** check-commit-subjects' verdict on a range: which check ran and why, how many commits, every refusal. */
export type Verdict = { mode: "mechanical" | "crud"; why: string; commits: number; refusals: string[] };

/** The core library functions katy uses, typed here so katy builds against a core without them (it then refuses). */
export type SubjectsLib = {
	commitBuckets(repoDir: string, commit: string, capeBuckets?: CapeBucket[]): CommitBuckets;
	orderBuckets(buckets: Bucket[]): Bucket[];
	bucketLabel(bucket: Bucket): string;
	checkCommitSubjects(range: { dir: string; base: string; head: string; branch?: string | null; remote?: string; core: unknown }): Promise<Verdict>;
};
/** The running core: its id (whose builds of the worn capes count) and its library functions. */
export type CoreRef = { id: string | null; core: unknown; lib: SubjectsLib };

const NEEDED = ["commitBuckets", "orderBuckets", "bucketLabel", "checkCommitSubjects"] as const;

/** What katy says when the running core has no commit-subjects functions. */
export const CORE_TOO_OLD = "the running nosedive core has no commit-subjects functions (checkCommitSubjects, commitBuckets): update nosedive to a core with mechanical commit subjects, then run again";

let learnt: CoreRef | null = null;

/** The library a core cape (or a built core module) carries: its `named` exports, else the module's own. */
function libOf(core: unknown): SubjectsLib | null {
	if (!core || typeof core !== "object") return null;
	const named = (core as { named?: Record<string, unknown> }).named;
	for (const from of [named, core as Record<string, unknown>]) {
		if (from && NEEDED.every((name) => typeof from[name] === "function")) return from as unknown as SubjectsLib;
	}
	return null;
}

const refOf = (core: unknown): CoreRef | null => {
	const lib = libOf(core);
	if (!lib) return null;
	const id = (core as { id?: unknown }).id;
	return { id: typeof id === "string" ? id : null, core, lib };
};

/** Learns the running core from the capes core runs an action with (`ctx.capes`, core first), as cli.ts's entry points do. */
export function learnCore(capes: readonly unknown[] | undefined): void {
	const found = capes?.length ? refOf(capes[0]) : null;
	if (found) learnt = found;
}

/** Sets the core to use (a test's built core module), or forgets it with null. */
export function useCore(core: unknown): void {
	learnt = core === null ? null : refOf(core);
}

/** The running core's commit-subjects functions: the learnt core, else the one core loaded katy with; null when it has none. */
export function coreSubjects(): CoreRef | null {
	return learnt ?? refOf((globalThis as { __nosediveCore?: unknown }).__nosediveCore);
}

/** A quid in a path. */
const QUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/**
 * The repo ids of the capes the hero wears, in worn order: its primary root's `*.cape` links (never `supersedes.cape`), the
 * primary root being the `roots:` entry named by the config's `id`, else the first. Read from the working tree, as core reads them.
 */
export function wornCapeRepos(main: string): string[] {
	let config = "";
	try {
		config = readFileSync(join(main, ".nosedive", "config.yaml"), "utf8").replace(/\r\n/g, "\n");
	} catch {
		return [];
	}
	const id = /^id:\s*["']?([0-9a-f-]{36})/m.exec(config)?.[1]?.toLowerCase();
	const block = /^roots:[ \t]*\n((?:[ \t]+.*\n?)*)/m.exec(config)?.[1] ?? "";
	const flow = /^roots:[ \t]*\[(.*)\]/m.exec(config)?.[1] ?? "";
	const roots = [...block.split("\n"), ...flow.split(",")].map((line) => /([^\s"'{}[\],:]+\.md)/.exec(line.replace(/^\s*-\s*(root:\s*)?/, ""))?.[1]).filter((path): path is string => !!path);
	const primary = roots.find((path) => QUID.exec(path)?.[1]?.toLowerCase() === id) ?? roots[0];
	if (!primary) return [];
	let doc = "";
	try {
		doc = readFileSync(join(main, primary), "utf8").replace(/\r\n/g, "\n");
	} catch {
		return [];
	}
	const fm = /^---\n([\s\S]*?)\n---/.exec(doc)?.[1] ?? "";
	const out: string[] = [];
	let key: string | null = null;
	for (const line of fm.split("\n")) {
		const k = /^\s*-\s+["']?([^"'\s]+)["']?:\s*$/.exec(line);
		if (k) {
			key = k[1]!;
			continue;
		}
		const rel = /^\s+rel:\s*["']?([\w.-]+)["']?\s*$/.exec(line)?.[1];
		if (rel && key && rel.split(".").at(-1) === "cape" && rel !== "supersedes.cape") {
			const repo = QUID.exec(key)?.[1]?.toLowerCase();
			if (repo && !out.includes(repo)) out.push(repo);
			key = null;
		}
	}
	return out;
}

type Build = { repo?: string; core?: string; builtAt?: string; shortName?: string; buckets?: Record<string, string> };

/**
 * The file names the worn capes declare as commit buckets, in worn-cape order, from what their builds for the running core
 * recorded in the hero's cape manifest (`.nosedive/capes/manifest.json`): each worn cape's newest such build. The first
 * declaration of a file name wins, as core's classifier takes it.
 */
export function capeBuckets(main: string, coreId: string | null): CapeBucket[] {
	let builds: Build[] = [];
	try {
		const read = JSON.parse(readFileSync(join(main, ".nosedive", "capes", "manifest.json"), "utf8")) as unknown;
		builds = Array.isArray(read) ? (read as Build[]) : [];
	} catch {
		return [];
	}
	const out: CapeBucket[] = [];
	for (const repo of wornCapeRepos(main)) {
		const build = builds
			.filter((b) => b && b.repo?.toLowerCase() === repo && (!coreId || b.core === coreId))
			.sort((a, b) => String(a.builtAt ?? "").localeCompare(String(b.builtAt ?? "")))
			.at(-1);
		for (const [file, bucket] of Object.entries(build?.buckets ?? {})) {
			if (typeof bucket === "string" && !out.some((each) => each.file === file)) out.push({ file, bucket, cape: build?.shortName ?? repo });
		}
	}
	return out;
}

/** A re-check's outcome: `refusals` is every refusal core's check gave (none: it passed), `why` which check ran and why. */
export type Recheck = { ok: boolean; mode: Verdict["mode"] | null; why: string; commits: number; refusals: string[] };

/**
 * Re-checks a whole branch as core's pre-push hook checks a push (check-commit-subjects), from `base` (the trunk) to `head`
 * (the branch), against the hero's config at `head`: so a commit pushed with `--no-verify` is caught before katy compacts,
 * describes the PR or asks to merge. With no core functions it fails closed, saying so.
 */
export async function recheck(main: string, o: { base: string; head: string; branch: string; remote?: string }): Promise<Recheck> {
	const ref = coreSubjects();
	if (!ref) return { ok: false, mode: null, why: CORE_TOO_OLD, commits: 0, refusals: [CORE_TOO_OLD] };
	try {
		const verdict = await ref.lib.checkCommitSubjects({ dir: main, base: o.base, head: o.head, branch: o.branch, remote: o.remote ?? "origin", core: ref.core });
		return { ok: verdict.refusals.length === 0, mode: verdict.mode, why: verdict.why, commits: verdict.commits, refusals: verdict.refusals };
	} catch (error) {
		const why = `the commit-subjects check could not run: ${(error as Error).message}`;
		return { ok: false, mode: null, why, commits: 0, refusals: [why] };
	}
}

/**
 * Re-checks origin's copy of a branch against origin's trunk, fetching both first (a ref origin lacks is no range: passed,
 * saying so). What describing a PR or asking to merge runs.
 */
export async function recheckOrigin(main: string, o: { trunk: string; branch: string; remote?: string }): Promise<Recheck> {
	const remote = o.remote ?? "origin";
	await git(main, ["fetch", "-q", remote, `+refs/heads/${o.trunk}:refs/remotes/origin/${o.trunk}`, `+refs/heads/${o.branch}:refs/remotes/origin/${o.branch}`]);
	const has = async (ref: string) => (await git(main, ["rev-parse", "-q", "--verify", `${ref}^{commit}`])).code === 0;
	const [base, head] = [`refs/remotes/origin/${o.trunk}`, `refs/remotes/origin/${o.branch}`];
	if (!(await has(base)) || !(await has(head))) return { ok: true, mode: null, why: `origin has no ${(await has(base)) ? o.branch : o.trunk}: nothing to check`, commits: 0, refusals: [] };
	return recheck(main, { base, head, branch: o.branch, remote });
}
