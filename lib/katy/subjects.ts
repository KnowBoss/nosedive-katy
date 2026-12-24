import { readFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./gitx.ts";

// Mechanical commit subjects (goal mechanical-commit-subjects), katy's side: the files a commit touches decide its subject.
// The classifier and the check are core's library functions (commit-buckets, check-commit-subjects), never katy's own:
// katy:push compacts a branch with core's commitBuckets and orderBuckets, and re-checks a whole branch with core's
// checkCommitSubjects before it compacts, describes the PR or asks to merge. Core is reached as it runs katy: the capes
// it hands an action (`ctx.capes`, core first) or the core it loaded katy's bundle with; a test hands it a built core.
// Buckets by default: katy:push compacts by bucket whenever the running core has the functions, whatever the hero's
// setting, and by feat, as before, on a core without them. The re-check (and any refusal by subject) runs only when the
// hero turns the check on (`commit-subjects: { check: mechanical, branches: [...] }` in its config, a glob matching the
// branch): katy reads that itself (subjectsSetting), so it works on any core; a hero that turns it on, on a core without
// the functions, is refused, saying to update nosedive.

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

/** What katy says when the hero turns the check on and the running core has no commit-subjects functions. */
export const CORE_TOO_OLD = "this hero turns on commit-subjects; update nosedive: the running core has no commit-subjects functions (checkCommitSubjects, commitBuckets), so katy can't compact or check this branch by them";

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

/** A hero's `commit-subjects` setting, as katy reads its config: the mechanical check's branch globs, or off. */
export type SubjectsConfig = { check: "mechanical" | "off"; branches: string[] };

/** A YAML scalar's text: unquoted, its trailing comment dropped. */
const scalar = (text: string) => {
	const t = text.trim();
	const quoted = /^(["'])(.*?)\1/.exec(t);
	return quoted ? quoted[2]! : t.replace(/\s+#.*$/, "").trim();
};
/** A YAML flow list's items (`[a, "b"]`). */
const flowList = (text: string) => text.split(",").map(scalar).filter(Boolean);

/**
 * Reads `commit-subjects` from a hero config's text, as core's subjectsConfig does but without a YAML library, so katy
 * reads it on a core that predates it: absent (or null) is off; `check` mechanical with its `branches` globs, block or flow,
 * the mapping itself block or flow. Anything else but `check: mechanical` is off.
 */
export function readSubjectsConfig(text: string | undefined): SubjectsConfig {
	const off: SubjectsConfig = { check: "off", branches: [] };
	if (!text) return off;
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const at = lines.findIndex((line) => /^commit-subjects\s*:/.test(line));
	if (at < 0) return off;
	const rest = lines[at]!.replace(/^commit-subjects\s*:/, "").replace(/\s+#.*$/, "").trim();
	let check = "";
	let branches: string[] = [];
	if (rest.startsWith("{")) {
		const body = rest.replace(/^\{/, "").replace(/\}\s*$/, "");
		check = scalar(/(?:^|,)\s*check\s*:\s*([^,}]*)/.exec(body)?.[1] ?? "");
		branches = flowList(/branches\s*:\s*\[([^\]]*)\]/.exec(body)?.[1] ?? "");
	} else if (!rest) {
		const block: string[] = [];
		for (const line of lines.slice(at + 1)) {
			if (line.trim() && !/^\s/.test(line)) break;
			block.push(line);
		}
		for (let i = 0; i < block.length; i++) {
			const m = /^\s+(check|branches)\s*:\s*(.*)$/.exec(block[i]!);
			if (!m) continue;
			if (m[1] === "check") check = scalar(m[2]!);
			else if (m[2]!.trim().startsWith("[")) branches = flowList(m[2]!.trim().replace(/^\[/, "").replace(/\].*$/, ""));
			else
				for (const item of block.slice(i + 1)) {
					const each = /^\s+-\s+(.*)$/.exec(item);
					if (each) branches.push(scalar(each[1]!));
					else if (item.trim()) break;
				}
		}
	}
	return check === "mechanical" ? { check: "mechanical", branches: branches.filter(Boolean) } : off;
}

/** Whether a branch name matches a glob as `git branch --list` reads one (as core matches commit-subjects.branches). */
export function branchMatches(branch: string, glob: string): boolean {
	let pattern = "";
	for (let at = 0; at < glob.length; at++) {
		const char = glob[at]!;
		if (char === "*") pattern += ".*";
		else if (char === "?") pattern += ".";
		else if (char === "[" && glob.indexOf("]", at + 2) > 0) {
			const end = glob.indexOf("]", at + 2);
			const set = glob.slice(at + 1, end);
			pattern += `[${set.startsWith("!") ? `^${set.slice(1)}` : set}]`;
			at = end;
		} else pattern += char.replace(/[\\^$.|+(){}[\]]/g, "\\$&");
	}
	return new RegExp(`^${pattern}$`).test(branch);
}

/** Whether the hero checks `branch`'s commit subjects, and why (or why not). */
export type SubjectsSetting = { on: boolean; why: string };

/**
 * Whether the hero's config at `rev` turns the mechanical check on for `branch`: `commit-subjects.check` mechanical and a
 * glob of its `branches` matching, the trunk never (as core's pre-push hook decides). Read by katy itself, never by core.
 */
export async function subjectsSetting(main: string, o: { rev: string; branch: string; trunk?: string }): Promise<SubjectsSetting> {
	const shown = await git(main, ["show", `${o.rev}:.nosedive/config.yaml`]);
	const config = readSubjectsConfig(shown.code === 0 ? shown.stdout : undefined);
	if (config.check !== "mechanical") return { on: false, why: "commit-subjects is off in the hero's config: not re-checked" };
	if (o.trunk && o.branch === o.trunk) return { on: false, why: `${o.branch} is the trunk: not re-checked` };
	if (!config.branches.some((glob) => branchMatches(o.branch, glob))) return { on: false, why: `${o.branch} matches none of commit-subjects.branches (${config.branches.join(", ")}): not re-checked` };
	return { on: true, why: `commit-subjects.check is mechanical on ${o.branch}` };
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

/**
 * A re-check's outcome: `refusals` is every refusal core's check gave (none: it passed), `why` which check ran and why;
 * mode `off` when the hero's config leaves the check off for the branch, so nothing was checked.
 */
export type Recheck = { ok: boolean; mode: Verdict["mode"] | "off" | null; why: string; commits: number; refusals: string[] };

/**
 * Re-checks a whole branch as core's pre-push hook checks a push (check-commit-subjects), from `base` (the trunk) to `head`
 * (the branch), against the hero's config at `head`: so a commit pushed with `--no-verify` is caught before katy compacts,
 * describes the PR or asks to merge. Only when that config turns the check on for the branch (subjectsSetting): off, it
 * passes, checking nothing, on any core. On, with no core functions, it fails closed, saying to update nosedive.
 */
export async function recheck(main: string, o: { base: string; head: string; branch: string; trunk?: string; remote?: string }): Promise<Recheck> {
	const setting = await subjectsSetting(main, { rev: o.head, branch: o.branch, ...(o.trunk ? { trunk: o.trunk } : {}) });
	if (!setting.on) return { ok: true, mode: "off", why: setting.why, commits: 0, refusals: [] };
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
	return recheck(main, { base, head, branch: o.branch, trunk: o.trunk, remote });
}
