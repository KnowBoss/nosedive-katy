import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { KatyError } from "./channel.ts";
import { checkDive } from "./design-gate.ts";
import { assignEfforts, BRAIN_MIGRATION, bookkeepingCommit, createEffort, type Effort, effortAt, type EffortOpts, findWorkFor, type Iteration, iterationOf, listEfforts, localBranchOf, matchEfforts, matchWords, modeOf, retiredCtx, retiredWhy, readEfforts, renderEfforts, readSwitching, retireEffort, retireEffortInto, withCurrentPr } from "./efforts.ts";
import { ensurePr, type EnsureResult, withStates } from "./ensure.ts";
import { branchOfRef, git, headBranch, out1, parseWorktreeList, recordTargets, trunkOf } from "./gitx.ts";
import { docOfText, findHero, type Hero, heroChannel } from "./hero.ts";
import { armCloseWatch, CONTINUES_ENV } from "./close-continue.ts";
import { HERO_MODE, isHeroMode } from "./hero-mode.ts";
import { docRef } from "./asker.ts";
import { azProvider, ghProvider, originUrl, type Pr, type PrProvider, providerFor, type Runner } from "./pr.ts";
import { parsePrUrl } from "./pr-watch.ts";
import { verdict } from "./ready.ts";
import { clearPending, leasePush, type Pending, pendingState, type Plan, planPush, readPending, realign, spendWord, spentWords, writePending } from "./push.ts";
import { recheckOrigin } from "./subjects.ts";
import { BREAK_OPTIONS } from "./breaktime.ts";
import { broughtBy, type CloseRefusal, cutNext, mergeIn, nextIteration, pushIn } from "./close-iteration.ts";
import { pilotByGitEmail } from "./state.ts";

// Katy's team commands (slice 12: goals katy-efforts, katy-pr-provider, katy-push): efforts, the hero PR through a PR
// provider, and the compacting push. Each answers one JSON object, as every katy command does.

/** A refusal that says what was refused, step by step: `details` goes out with the failure's JSON. */
export class KatyRefusal extends KatyError {
	readonly details: Record<string, unknown>;
	constructor(message: string, details: Record<string, unknown>, code = "refused") {
		super(message, 409, code);
		this.details = details;
	}
}

/** Test seams: the CLI runner for gh and az, and fetch for an upload. */
export type TeamEnv = { cwd: string; env?: NodeJS.ProcessEnv; run?: Runner; fetch?: typeof fetch };

/** A `katy:` setting from the hero's `.nosedive/local/config.yaml`, then `.nosedive/config.yaml`. */
export function katySetting(hero: Hero, name: string): string | null {
	for (const file of [join(hero.local, "config.yaml"), join(hero.dir, ".nosedive", "config.yaml")]) {
		if (!existsSync(file)) continue;
		const block = /^katy:\s*\r?\n((?:[ \t]+.*\r?\n?)*)/m.exec(readFileSync(file, "utf8"))?.[1] ?? "";
		const value = new RegExp(`^[ \\t]+${name}:\\s*["']?([^"'\\r\\n]+?)["']?\\s*$`, "m").exec(block)?.[1];
		if (value) return value;
	}
	return null;
}

/** The pilot: `KATY_STATE_PILOT`, `katy: state-pilot:`, else the pilot doc whose git-email is this checkout's. */
export async function pilotOf(hero: Hero, env: NodeJS.ProcessEnv): Promise<string> {
	const pilot = env.KATY_STATE_PILOT || katySetting(hero, "state-pilot") || (await pilotByGitEmail(hero, env));
	if (!pilot) throw new KatyError(`Katy can't tell who the pilot is: no pilot doc in ${join(hero.dir, "kb")} has meta.git-email equal to git config user.email. Add one, or name the pilot (KATY_STATE_PILOT, or katy: state-pilot: in .nosedive/local/config.yaml).`, 400, "no-pilot");
	return pilot;
}

async function context(t: TeamEnv): Promise<{ hero: Hero; o: EffortOpts; env: NodeJS.ProcessEnv }> {
	const env = t.env ?? process.env;
	const hero = findHero(t.cwd, env);
	return { hero, o: { main: hero.dir, pilot: await pilotOf(hero, env) }, env };
}

/** The hero's PR provider: `KATY_PR_PROVIDER` or `katy: pr-provider:` (gh, az) over what origin's URL says. */
export async function heroProvider(hero: Hero, t: TeamEnv): Promise<{ provider: PrProvider } | { provider: null; hint: string }> {
	const env = t.env ?? process.env;
	return providerFor(await originUrl(hero.dir), { override: env.KATY_PR_PROVIDER || katySetting(hero, "pr-provider"), ...(t.run ? { run: t.run } : {}), ...(t.fetch ? { fetch: t.fetch } : {}) });
}

/** A PR katy opened for a branch of its own (a retire, a report), or why it couldn't. */
export type OpenedPr = { action: "found" | "created"; id: string | null; url: string | null } | { action: "failed"; hint: string };

/**
 * The open draft PR from `branch` into `target`, opened when there is none, so a commit katy made reaches the trunk by PR
 * (a hero's trunk may refuse direct pushes). Never publishes, completes or merges it. `failed` with a hint, never a throw.
 */
export async function openPr(chosen: { provider: PrProvider } | { provider: null; hint: string }, branch: string, target: string, title: string, body: string): Promise<OpenedPr> {
	if (!chosen.provider) return { action: "failed", hint: chosen.hint };
	const found = await chosen.provider.find(branch, target);
	if (found.status === "open") return { action: "found", id: found.id ?? null, url: found.url ?? null };
	if (found.status === "unknown") return { action: "failed", hint: found.hint ?? `couldn't look for a PR from ${branch} into ${target}` };
	const made = await chosen.provider.create(branch, target, title, body);
	return made.ok ? { action: "created", id: made.id ?? null, url: made.url ?? null } : { action: "failed", hint: made.hint };
}

const flag = (p: Record<string, unknown>, name: string) => {
	const camel = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
	return p[name] === true || p[camel] === true || p[name] === "true";
};
const text = (p: Record<string, unknown>, name: string): string | null => {
	const camel = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
	const v = p[name] ?? p[camel];
	if (typeof v === "number") return String(v);
	return typeof v === "string" && v.trim() ? v.trim() : null;
};
const fail = (e: unknown, code = "refused", status = 409): never => {
	if (e instanceof KatyError) throw e;
	throw new KatyError((e as Error).message, status, code);
};

// ---- efforts

/**
 * `katy:efforts`: the picker's rows (effort roots only) and the hero mode, the current one, its Find work, and markdown.
 * With `match` (what the pilot wants to focus on), also `matches`: the efforts whose name or gist share words with it.
 */
export async function effortsCommand(p: Record<string, unknown>, t: TeamEnv) {
	const { o } = await context(t);
	const given = p.match !== undefined && p.match !== null && p.match !== false;
	// A bare --match (core passes true) or anything but words is refused, never searched for as "true".
	const asked = given && typeof p.match === "string" ? p.match.trim() : null;
	const l = await listEfforts(o);
	// The words as matching reads them: a 2-letter one counts only as some effort name's own segment.
	const short = new Set(l.efforts.flatMap((e) => e.name.split("-").filter((seg) => seg.length === 2)));
	if (given && (asked === null || !matchWords(asked, short).size)) throw new KatyError("Say in words what the effort would be for: --match <words> (filler such as \"the\", \"effort\" or \"fix\" doesn't count).", 400, "invalid");
	// Retired or stale roots (retiredWhy) are never matched: of the efforts that match, those are listed apart, with why.
	const current = l.mode.mode === "effort" ? l.mode.effort.name : null;
	const found = asked !== null ? matchEfforts(l.efforts, asked) : [];
	// The matches, and every row off the trunk (its markdown says retired rather than branch only), are asked once each.
	const asks = [...new Set([...found.map((m) => m.name), ...l.efforts.filter((e) => !e.established).map((e) => e.name)])];
	const ctx = asks.length ? await retiredCtx(o.main, l.trunk) : null;
	const whys = ctx ? await Promise.all(asks.map((n) => retiredWhy(o.main, l.efforts.find((x) => x.name === n)!, ctx, current))) : [];
	const whyOf = new Map<string, string>();
	asks.forEach((n, i) => { if (whys[i]) whyOf.set(n, whys[i]!); });
	const retired = new Map(found.filter((m) => whyOf.has(m.name)).map((m) => [m.name, whyOf.get(m.name)!]));
	return {
		// Every root on HEAD, the trunk, the local branches, the effort branches on origin and this pilot's own pilot
		// branches, best first: recommend focusing on a strong one (weak: a mention) before minting another effort.
		...(asked !== null ? {
			matches: found.filter((m) => !retired.has(m.name)).map((m) => {
				const e = l.efforts.find((x) => x.name === m.name)!;
				return { ...m, gist: e.gist, branch: e.branch, lead: e.lead, pilot: e.lead, mine: e.mine, current: e.current };
			}),
			retired: [...retired].map(([name, why]) => ({ name, why })),
		} : {}),
		mode: l.mode.mode,
		effort: l.mode.mode === "effort" ? l.mode.effort.name : null,
		// The `--at` new docs are minted with while that effort is current (its root's quid); null in the hero mode.
		at: l.mode.mode === "effort" ? effortAt(l.mode.effort).at : null,
		// The iteration of the current effort the checkout records to (`<effort branch>.<n>`), else null.
		iteration: l.mode.mode === "effort" ? (l.mode.iteration ?? null) : null,
		branch: l.mode.branch,
		trunk: l.trunk,
		// Each row's heroPr is the current iteration's PR (null once it merged), lastPr the last merged; the root's
		// iterations themselves stay off the rows, so the rpc contract holds whichever form a root is in (katy#324).
		efforts: l.efforts.map(({ id: _i, findWork: _f, goals: _g, kind: _k, iterations: _it, legacyIterations: _li, currentIteration: _ci, ...r }) => r),
		findWork: findWorkFor(l.mode),
		markdown: renderEfforts(l, new Set(l.efforts.filter((e) => !e.established && whyOf.has(e.name)).map((e) => e.name))),
		// A switch in flight: the mode and branch above are where it started, until katy marks it ready.
		// A save's brain migration holds the same lock for a moment: no switch, so none shown.
		switching: ((s) => (s && s.to !== BRAIN_MIGRATION ? { to: s.to, since: s.since, ...(s.thread ? { thread: s.thread } : {}) } : null))(readSwitching(o.main)),
	};
}

/** Runs the effort switchover (katy:effort-switch's) for `name`, as `pilot` asking: what it answers. */
export type Switchover = (name: string, pilot: string) => Promise<Record<string, unknown>>;

/** Retags every thread (deleted ones aside) tagged `from` to `to`, as katy; `dryRun` only lists them. The threads' ids. */
export type Retag = (from: string, to: string, dryRun: boolean) => Promise<string[]>;

/**
 * `katy:effort`: switch, `--new`, `--assign`, `--retire` (`--into` another effort) or `--check`, by which param it has. A switch goes through
 * `switchover`, the one path that moves the main checkout (the switch-in-flight lock, `nosedive.hero`, its thread).
 */
export async function effortCommand(p: Record<string, unknown>, t: TeamEnv, switchover?: Switchover, retag?: Retag) {
	const { hero, o } = await context(t);
	const dryRun = flag(p, "dry-run");
	const made = text(p, "new");
	if (made) {
		const c = await createEffort(o, made, { branch: text(p, "branch"), lead: text(p, "lead"), pilot: text(p, "pilot"), from: text(p, "from") }).catch(fail);
		return { created: c };
	}
	const dash = text(p, "assign");
	if (dash) return await assignEfforts(o, dash, dryRun).catch(fail);
	const retiring = text(p, "retire");
	const into = text(p, "into");
	if (into && !retiring) throw new KatyError("--into goes with --retire <name>: katy:effort --retire <name> --into <effort>", 400, "invalid");
	if (retiring && into) {
		const r = await retireEffortInto(o, retiring, into, dryRun).catch(fail);
		// Its threads follow its work into the target: retagged by katy now (a subagent runs the printed pushes after, with the pilot's word), listed only on a dry run.
		const threads = retag ? await retag(retiring, into, dryRun) : [];
		const threadsNote = !threads.length ? null : dryRun ? `A real run retags these ${threads.length} thread(s) to ${into} as it builds the commit, before the pushes.` : `These ${threads.length} thread(s) are retagged to ${into} already, before the pushes: if the push to ${r.into.branch} fails, retag them back (katy:retag <session> <thread> ${retiring}).`;
		return { retired: { ...r, threads, ...(threadsNote ? { threadsNote } : {}) } };
	}
	if (retiring) {
		const e = (await readEfforts(o)).find((x) => x.name === retiring);
		if (!e) throw new KatyError(`no effort named ${retiring}`, 404, "missing");
		const chosen = await heroProvider(hero, t);
		const trunk = await trunkOf(o.main);
		const merged = chosen.provider ? await chosen.provider.merged(e.branch, trunk) : { merged: null, hint: chosen.hint };
		const r = await retireEffort(o, retiring, { merged: merged.merged, pr: merged.id ?? (e.heroPr ? String(e.heroPr) : null), ...(merged.hint ? { hint: merged.hint } : {}) }, dryRun).catch(fail);
		// A close of one of the effort's iterations still waiting in push.json (its last run, `--done`, clears it itself; this
		// is the fallback for one that never ran): once the retire commit is on origin (pushed, or landed), the effort is
		// gone, so no later push is refused for its close (refuseClobber). Never on the first run, which only builds the commit
		// the pilot may still decline to push.
		const pending = dryRun || !(r.pushed || r.landed) ? null : readPending(o.main);
		if (pending && pending.iteration && pending.branch === e.branch) clearPending(o.main);
		const closed = pending && pending.iteration && pending.branch === e.branch ? { closeDropped: pending.iteration.branch } : {};
		if (!r.pushed || r.landed || dryRun) return { retired: { ...r, ...closed } };
		// The retire commit is on its own branch: its PR into the trunk lands it (the trunk is never pushed).
		const body = `Retires the ${retiring} effort: its PR${r.pr ? ` ${r.pr}` : ""} from ${r.branch} merged, so its root and its roots line go.\n\nMerge as ${trunk}'s branch policy says (rebase and fast-forward where it allows only that).\n\nOpened by \`katy:effort --retire ${retiring}\`.`;
		return { retired: { ...r, ...closed, retirePr: await openPr(chosen, r.via, trunk, `root(${retiring}): retire the ${retiring} effort`, body) } };
	}
	const dive = text(p, "check");
	if (dive) {
		const v = checkDive(o.main, dive);
		if (!v.ok) throw new KatyRefusal(v.lines.join("\n"), { verdict: v }, "design-read-only");
		return { verdict: v };
	}
	const name = text(p, "name");
	if (!name) throw new KatyError("Give an effort's <name>, or hero.", 400, "invalid");
	if (!switchover) throw new KatyError("katy:effort <name> switches only through the switchover (katy:effort-switch).", 500, "internal");
	const r = await switchover(name, o.pilot);
	if (r.state === "failed") throw new KatyRefusal(`can't switch to ${name}: ${String(r.error ?? "the switchover failed")} (its thread says what to do)`, { thread: r.thread, to: r.to, from: r.from, ...(r.branch ? { branch: r.branch } : {}), fix: r.fix }, typeof r.code === "string" ? r.code : "failed");
	return r.state === "ready" ? { ...r, findWork: findWorkFor(await modeOf(o)) } : r;
}

// ---- the hero PR

/** Where the PR cache lives: `{branch, pr}`, refreshed every 5 minutes, on --refresh and after a push. */
const prCache = (main: string) => join(main, ".nosedive", "local", "katy", "pr.json");
export const PR_TTL = 5 * 60_000;

type CurrentPr = { mode: "hero"; trunk: string } | { mode: "effort" | "none"; effort: Effort | null; branch: string; trunk: string; iteration?: Iteration | null };

/** The PR in context: the current effort's branch, else the branch the checkout records to; none in the hero mode. */
async function current(o: EffortOpts): Promise<CurrentPr> {
	const mode = await modeOf(o);
	const trunk = await trunkOf(o.main);
	if (mode.mode === "hero") return { mode: "hero", trunk };
	if (mode.mode === "effort") return { mode: "effort", effort: mode.effort, branch: mode.effort.branch, trunk, iteration: mode.iteration ?? null };
	if (!mode.branch) throw new KatyError("the main checkout's HEAD is detached: no effort and no PR in context", 409, "no-effort");
	const target = (await out1(o.main, ["rev-parse", "--abbrev-ref", `${mode.branch}@{upstream}`]))?.replace(/^[^/]+\//, "") ?? mode.branch;
	return { mode: "none", effort: null, branch: target, trunk };
}

/** Looks the PR up and caches it, unless a fresh cache for the same branch is there. */
async function lookup(hero: Hero, t: TeamEnv, branch: string, trunk: string, refresh: boolean): Promise<Pr & { cached?: boolean }> {
	const file = prCache(hero.dir);
	if (!refresh) {
		try {
			const c = JSON.parse(readFileSync(file, "utf8")) as { branch: string; pr: Pr };
			if (c.branch === branch && Date.now() - Date.parse(c.pr.checkedAt) < PR_TTL) return { ...c.pr, cached: true };
		} catch {}
	}
	const chosen = await heroProvider(hero, t);
	const pr: Pr = chosen.provider ? await chosen.provider.find(branch, trunk) : { status: "unknown", branch, target: trunk, hint: chosen.hint, checkedAt: new Date().toISOString() };
	const { body: _body, ...kept } = pr;
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify({ branch, pr: kept }, null, 2)}\n`);
	return kept;
}

/**
 * An effort doc with `url` (the PR's URL) as its current iteration's `hero-pr` (withCurrentPr), and a deprecated
 * `meta.branch` renamed `meta.hero-branch` where it stands. `iteration`: the current iteration when the root names
 * none.
 */
export function withHeroPr(doc: string, url: string, iteration: number | null = null): string {
	const set = withCurrentPr(doc, url, iteration);
	return /^ {2}hero-branch:/m.test(set) ? set : set.replace(/^ {2}branch:/m, "  hero-branch:");
}

/**
 * The effort root edited by `edit` and committed as `message` on the local branch recording to the effort's branch: in
 * the main checkout when it has that branch out (that file only), else with plumbing on the branch (never one another
 * worktree has out). `what` names the change in a hint. Unchanged by the edit: nothing committed (`unchanged`). An
 * edit that throws writes nothing: a KatyError (a refusal) is thrown on, any other error is the hint (rewritable's).
 */
async function commitRoot(main: string, e: Effort, edit: (doc: string) => string, message: string, what: string): Promise<{ written: boolean; commit?: string; hint?: string; unchanged?: true }> {
	const apply = (doc: string): { text: string } | { hint: string } => {
		try {
			return { text: edit(doc) };
		} catch (err) {
			if (err instanceof KatyError) throw err;
			return { hint: (err as Error).message.replace("the effort root", e.path) };
		}
	};
	const local = await localBranchOf(main, e);
	if (!local) return { written: false, hint: `no local branch records to ${e.branch}: switch to ${e.name} and run it again to ${what}` };
	if ((await headBranch(main)) === local) {
		const path = join(main, e.path);
		if (!existsSync(path)) return { written: false, hint: `${e.path} isn't on ${local}` };
		if ((await out1(main, ["status", "--porcelain", "--", e.path])) !== "") return { written: false, hint: `${e.path} has uncommitted changes: couldn't ${what}` };
		const doc = readFileSync(path, "utf8");
		const edited = apply(doc);
		if ("hint" in edited) return { written: false, hint: edited.hint };
		const next = edited.text;
		if (next === doc) return { written: false, unchanged: true };
		writeFileSync(path, next);
		const r = await git(main, ["commit", "-q", "-m", message, "--", e.path]);
		if (r.code !== 0) return { written: false, hint: `git commit: ${r.stderr.trim().split("\n").pop()}` };
		return { written: true, commit: (await out1(main, ["rev-parse", "HEAD"])) ?? "" };
	}
	const out = parseWorktreeList((await git(main, ["worktree", "list", "--porcelain"])).stdout).find((w) => w.branch === local);
	if (out) return { written: false, hint: `${local} is checked out at ${out.path}: ${what} there` };
	const tip = await out1(main, ["rev-parse", "-q", "--verify", `refs/heads/${local}^{commit}`]);
	const doc = tip ? await out1(main, ["show", `${tip}:${e.path}`]) : null;
	if (!tip || doc === null) return { written: false, hint: `${e.path} isn't on ${local}` };
	const edited = apply(doc);
	if ("hint" in edited) return { written: false, hint: edited.hint };
	const next = `${edited.text.replace(/\n*$/, "")}\n`;
	if (next === `${doc.replace(/\n*$/, "")}\n`) return { written: false, unchanged: true };
	const commit = await bookkeepingCommit(main, tip, { files: new Map([[e.path, next]]), message });
	const r = await git(main, ["update-ref", `refs/heads/${local}`, commit, tip]);
	return r.code === 0 ? { written: true, commit } : { written: false, hint: `update-ref ${local}: ${r.stderr.trim()}` };
}

/**
 * Records PR `n` as the `hero-pr` of the effort's current iteration (`meta.current-iteration`'s entry; `iteration`, the
 * one the checkout records to, when the root names none), as its `url`: a commit on the local branch recording to the
 * effort's branch (commitRoot). A deprecated `meta.branch` is renamed `meta.hero-branch` in the same commit; the old
 * `iteration`, `hero-pr` and `past-prs` are left as they are, and a root on them alone is refused (rewritable). No URL from the host: nothing written, with why (an
 * iteration's `hero-pr` is a URL).
 */
export async function setHeroPr(main: string, e: Effort, n: number, url?: string | null, iteration: number | null = null): Promise<{ written: boolean; commit?: string; hint?: string }> {
	if (!url) return { written: false, hint: `the host gave no URL for PR ${n}: not recorded (an iteration's hero-pr is the PR's URL)` };
	if (e.heroPrUrl === url && !e.deprecated.includes("branch")) return { written: false };
	const r = await commitRoot(main, e, (doc) => withHeroPr(doc, url, iteration), `root(${e.name}): record its hero PR ${n}\n`, `record PR ${n}`);
	const { unchanged: _u, ...rest } = r;
	return rest;
}

/** Ensures the PR in context: creates or describes it, and records its number on the effort. */
export async function ensureCurrent(hero: Hero, o: EffortOpts, t: TeamEnv, opts: { dryRun?: boolean; overview?: string; iteration?: number } = {}): Promise<EnsureResult & { heroPr?: { written: boolean; commit?: string; hint?: string } }> {
	const c = await current(o);
	if (c.mode === "hero") return { status: "none", action: "hero-mode", branch: c.trunk, target: c.trunk, commits: 0, hint: "hero mode: no effort and no PR in context; switch to an effort (katy:effort <name>) to ensure its PR" };
	const chosen = await heroProvider(hero, t);
	if (!chosen.provider) return { status: "unknown", action: "failed", branch: c.branch, target: c.trunk, commits: 0, hint: chosen.hint };
	// Before describing the PR, the whole branch as origin has it is re-checked as core's pre-push hook checks a push (goal
	// mechanical-commit-subjects): a commit pushed with --no-verify is named here, and the PR isn't described.
	const checked = await recheckOrigin(o.main, { trunk: c.trunk, branch: c.branch, remote: o.remote });
	if (!checked.ok) return { status: "unknown", action: "refused", branch: c.branch, target: c.trunk, commits: 0, hint: `${c.branch} holds commits core's commit-subjects check refuses (pushed with --no-verify?), so its PR isn't described; fix them and push them with the hook:\n${checked.refusals.join("\n")}` };
	// The iteration it lands: the one being closed, else the one the checkout records to (else the root's meta.current-iteration).
	const iteration = opts.iteration ?? c.iteration?.n ?? null;
	const r = await ensurePr({ main: o.main, branch: c.branch, effort: c.effort?.name ?? null, root: c.effort?.path ?? null, iteration, ...(t.run ? { run: t.run } : {}), provider: chosen.provider, ...(opts.dryRun ? { dryRun: true } : {}), ...(opts.overview !== undefined ? { overview: opts.overview } : {}) });
	if (r.action !== "failed" && r.action !== "refused" && r.action !== "too-long" && !opts.dryRun) {
		await lookup(hero, t, c.branch, c.trunk, true).catch(() => undefined);
		const n = Number(r.id);
		if (c.effort && Number.isInteger(n) && n > 0) return { ...r, heroPr: await setHeroPr(o.main, c.effort, n, r.url, iteration) };
	}
	return r;
}

/** Open PRs of the feats in flight: each open dive's writable scopes, by repo, on its work branch. */
async function featPrs(hero: Hero, t: TeamEnv): Promise<Record<string, unknown>[]> {
	const kb = join(hero.dir, "kb");
	const wanted = new Map<string, { repo: string; branch: string; feat: string | null }>();
	let files: string[] = [];
	try {
		files = readdirSync(kb).filter((f) => f.endsWith(".md"));
	} catch {}
	for (const f of files) {
		const doc = readFileSync(join(kb, f), "utf8");
		const fm = doc.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "";
		if (!/^kind: (?:[\w-]+:)?dive$/m.test(fm) || /^ {2}outcome: /m.test(fm)) continue;
		const feat = fm.match(/^ {2}feat: (\S+)/m)?.[1] ?? null;
		const block = fm.match(/^scopes:\n((?:[ -].*\n?)*)/m)?.[1] ?? "";
		let repo: string | null = null;
		for (const l of block.split("\n")) {
			const k = l.match(/^ {0,2}- ([0-9a-f-]{36}):/);
			if (k) repo = k[1]!;
			const wb = l.match(/^\s+work-branch:\s*(\S+)/)?.[1] ?? l.match(/\bwork-branch:\s*([^,}\s]+)/)?.[1];
			if (wb && repo) wanted.set(`${repo} ${wb}`, { repo, branch: wb, feat });
		}
	}
	const out: Record<string, unknown>[] = [];
	for (const { repo, branch, feat } of wanted.values()) {
		const doc = join(hero.dir, ".nosedive", "repos", `${repo}.md`);
		const fm = existsSync(doc) ? (readFileSync(doc, "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? "") : "";
		const name = fm.match(/^name: (\S+)/m)?.[1] ?? repo;
		const url = fm.match(/^ {4}origin: (\S+)/m)?.[1] ?? fm.match(/^ {2}url: (\S+)/m)?.[1] ?? null;
		const trunk = fm.match(/^ {2}trunk: (\S+)/m)?.[1] ?? "main";
		const chosen = providerFor(url, { ...(t.run ? { run: t.run } : {}) });
		const pr: Pr = chosen.provider ? await chosen.provider.find(branch, trunk) : { status: "unknown", hint: chosen.hint, checkedAt: new Date().toISOString() };
		const { body: _b, ...kept } = pr;
		out.push({ kind: "feat", repo: name, repoId: repo, feat, ...kept, branch, target: trunk });
	}
	return out;
}

const where = (o: PrProvider["origin"]) => (o.host === "ado" ? `${o.org}/${o.project}/${o.repo}` : `${o.owner}/${o.repo}`);

/**
 * `katy:pr --ready-check [<ref>...] [--effort <name>]`: whether each PR is ready to ask the pilot to merge, read only.
 * A ref is a PR's URL (GitHub, a GitHub Enterprise host `KATY_GH_HOSTS` names, or Azure DevOps: `parsePrUrl`, as
 * `katy:agent --pr` records it), `owner/name#<n>` (GitHub, any repo) or `<n>`/`#<n>` (the hero's own origin, GitHub or
 * Azure DevOps); none names the current effort's PR (or `--effort`'s). A PR the host can't be asked about is not ready,
 * never an error.
 */
async function readyCheck(p: Record<string, unknown>, t: TeamEnv) {
	const given = (Array.isArray(p.ref) ? p.ref : p.ref === undefined ? [] : [p.ref]).map(String);
	const asked: { provider: PrProvider | null; hint?: string; repo: string; id: string }[] = [];
	let heroOf: Awaited<ReturnType<typeof heroProvider>> | undefined;
	const hero = async () => (heroOf ??= await heroProvider((await context(t)).hero, t));
	for (const ref of given) {
		if (/^[a-z][a-z\d+.-]*:\/\//i.test(ref.trim())) {
			const { ref: r } = parsePrUrl(ref, t.env ?? process.env);
			// The URL's host is always passed to gh, github.com included: a bare owner/repo goes to GH_HOST when it is set.
			const provider = r.host === "ado" ? azProvider({ host: "ado", org: r.org, project: r.project, repo: r.repo }, t.run, t.fetch) : ghProvider({ host: "github", owner: r.owner, repo: r.repo, hostname: r.hostname }, t.run);
			asked.push({ provider, repo: where(provider.origin), id: String(r.number) });
			continue;
		}
		const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(ref);
		if (m) {
			const [owner, repo] = m[1]!.split("/") as [string, string];
			asked.push({ provider: ghProvider({ host: "github", owner, repo }, t.run), repo: m[1]!, id: m[2]! });
			continue;
		}
		const n = /^#?(\d+)$/.exec(ref)?.[1];
		if (!n) throw new KatyError(`${ref} isn't a PR: write its URL, owner/name#<number>, or a number for the hero's origin`, 400, "invalid");
		const chosen = await hero();
		asked.push({ provider: chosen.provider, hint: "hint" in chosen ? chosen.hint : undefined, repo: chosen.provider ? where(chosen.provider.origin) : "", id: n });
	}
	if (!given.length) {
		const { hero: h, o } = await context(t);
		const c = await current(o);
		const named = text(p, "effort");
		const e = named ? (await readEfforts(o)).find((x) => x.name === named) : c.mode === "effort" ? c.effort : null;
		if (!e) throw new KatyError(named ? `no effort named ${named}` : "no current effort: name one with --effort <name>, or give a PR", named ? 404 : 409, named ? "missing" : "hero-mode");
		const chosen = await heroProvider(h, t);
		if (!chosen.provider) throw new KatyError(chosen.hint, 409, "no-provider");
		const pr = await chosen.provider.find(e.branch, c.trunk);
		if (pr.status !== "open" || !pr.id) throw new KatyError(`no open PR from ${e.branch} into ${c.trunk} (${pr.hint ?? pr.status})`, 404, "no-pr");
		asked.push({ provider: chosen.provider, repo: where(chosen.provider.origin), id: pr.id });
	}
	const prs: Record<string, unknown>[] = [];
	for (const a of asked) {
		const got = a.provider ? await a.provider.facts(a.id) : { ok: false as const, hint: a.hint ?? "no PR provider" };
		prs.push(got.ok ? verdict(a.repo, got.facts) : { repo: a.repo, number: Number(a.id), ready: false, blockers: [`unreadable: ${got.hint}`] });
	}
	return { prs };
}

/** `katy:pr`: the PR in context, `--ensure`, `--list`, `--attach <number>` or `--upload <file>`, by which param it has. */
export async function prCommand(p: Record<string, unknown>, t: TeamEnv) {
	if (flag(p, "ready-check")) return readyCheck(p, t);
	const { hero, o } = await context(t);
	if (flag(p, "ensure")) {
		if (!flag(p, "dry-run")) {
			const mode = await modeOf(o);
			if (mode.mode === "effort") refuseHelper(mode.effort, o.pilot, "katy:pr --ensure writes its PR's title and description, and its root's hero-pr");
		}
		const file = text(p, "overview");
		const overview = file === null ? undefined : readFileSync(isAbsolute(file) ? file : resolve(t.cwd, file), "utf8").replace(/\r\n/g, "\n").trim();
		const r = await ensureCurrent(hero, o, t, { dryRun: flag(p, "dry-run"), ...(overview !== undefined ? { overview } : {}) });
		if (r.action === "too-long") throw new KatyRefusal(`PR not ensured: ${r.hint ?? "too long"}`, { pr: r, length: r.length, cap: r.cap, cut: r.cut }, "too-long");
		if (r.action === "failed" || r.action === "refused") throw new KatyRefusal(`PR not ensured: ${r.hint ?? "unknown"}`, { pr: r }, r.action === "failed" ? "failed" : "refused");
		return { pr: r };
	}
	const c = await current(o);
	if (flag(p, "list")) {
		const hero_ = c.mode === "hero" ? null : { kind: "hero", effort: c.effort?.name ?? null, ...(await lookup(hero, t, c.branch, c.trunk, true)) };
		return { mode: c.mode, prs: [...(hero_ ? [hero_] : []), ...(await featPrs(hero, t))] };
	}
	const attach = text(p, "attach");
	if (attach) {
		const n = Number(attach.replace(/^#/, ""));
		if (!Number.isInteger(n) || n < 1) throw new KatyError(`${attach} isn't a PR number`, 400, "invalid");
		const named = text(p, "effort");
		const e = named ? (await readEfforts(o)).find((x) => x.name === named) : c.mode === "effort" ? c.effort : null;
		if (!e) throw new KatyError(named ? `no effort named ${named}` : "no current effort: name one with --effort <name>", 404, "missing");
		refuseHelper(e, o.pilot, "katy:pr --attach writes its root's hero-pr");
		const chosen = await heroProvider(hero, t);
		if (!chosen.provider) throw new KatyError(chosen.hint, 409, "no-provider");
		const got = await chosen.provider.get(String(n));
		if (!got.ok) throw new KatyError(got.hint, 404, "missing");
		if (got.pr.branch && got.pr.branch !== e.branch) throw new KatyError(`PR ${n} comes from ${got.pr.branch}, not ${e.name}'s branch ${e.branch}: an effort's hero PR comes from its branch`, 409, "refused");
		return { effort: e.name, pr: got.pr.id, state: got.pr.state, url: got.pr.url, heroPr: await setHeroPr(o.main, e, n, got.pr.url, (await iterationNow(o.main, e))?.n ?? null) };
	}
	const upload = text(p, "upload");
	if (upload) {
		if (c.mode === "hero") throw new KatyError("hero mode: no effort and no PR in context; switch to an effort (katy:effort <name>) first", 409, "hero-mode");
		const chosen = await heroProvider(hero, t);
		if (!chosen.provider) throw new KatyError(chosen.hint, 409, "no-provider");
		const pr = await chosen.provider.find(c.branch, c.trunk);
		if (pr.status !== "open" || !pr.id) throw new KatyError(`no open PR from ${c.branch} into ${c.trunk} to attach to (${pr.hint ?? pr.status}): run katy:pr --ensure first`, 409, "no-pr");
		const path = isAbsolute(upload) ? upload : resolve(t.cwd, upload);
		const bytes = readFileSync(path);
		try {
			return { uploaded: await chosen.provider.upload(pr.id, path, bytes) };
		} catch (e) {
			throw new KatyError((e as Error).message, 409, "refused");
		}
	}
	if (c.mode === "hero") return { mode: "hero", effort: null, pr: null, hint: "hero mode: no effort and no PR in context" };
	return { mode: c.mode, effort: c.effort?.name ?? null, heroPr: c.effort?.heroPr ?? null, heroPrUrl: c.effort?.heroPrUrl ?? null, lastPr: c.effort?.lastPr ?? null, iteration: c.iteration?.n ?? null, pr: await lookup(hero, t, c.branch, c.trunk, flag(p, "refresh")) };
}

/**
 * A helper on an effort another pilot leads leaves what rewrites its branch, its PR or its root to that effort's lead
 * (`katy:push`, `katy:pr --ensure`, `katy:pr --attach`): refused `helper` (403), naming them. Their dry runs still plan.
 * Nothing here changes who leads an effort: only a handover (`effort --assign`) does.
 */
export function refuseHelper(effort: Pick<Effort, "name" | "lead">, pilot: string, what: string): void {
	if (!effort.lead || effort.lead === pilot) return;
	throw new KatyError(`You're helping on ${effort.name}; its lead ${effort.lead} does this (${what}). Push your own work to its branch plainly and ask ${effort.lead} to run it.`, 403, "helper");
}

// ---- push

/**
 * `katy:push`: checks, condenses, re-checks the branch's commit subjects, compacts it into one commit per bucket and, on
 * the pilot's word (`--request <thread>`: their Push request, or their Wrap up for me answer), runs the lease push itself,
 * core's pre-push hook running; then realigns the clean worktrees and describes the PR (`katy:pr --ensure`). With no word it
 * plans and refuses (`no-word`), pushing nothing; `--dry-run` plans only. A push made whose PR wasn't described is finished
 * by the next run, which pushes nothing. `--close-iteration`, run from an iteration, closes it in one flow (`closeIteration`).
 * It never prints a push command: no one else pushes a hero branch for it.
 */
export async function pushCommand(p: Record<string, unknown>, t: TeamEnv) {
	const { hero, o } = await context(t);
	const dryRun = flag(p, "dry-run");
	const close = flag(p, "close-iteration");
	if (!close && flag(p, "done")) throw new KatyError("--done goes with --close-iteration: katy:push --close-iteration --done", 400, "invalid");
	const gists = gistsOf(p);
	const mode = await modeOf(o);
	if (mode.mode !== "effort") {
		const why = mode.mode === "hero" ? "hero mode: no effort and no PR in context; switch to an effort (katy:effort <name>) to push its branch" : `${mode.branch ?? "a detached HEAD"} records to no effort's branch`;
		throw new KatyRefusal(`push refused: ${why}`, { steps: [{ step: "check", ok: false, refusals: [{ step: "check", why }] }] });
	}
	if (mode.iteration && !close) {
		// An iteration is never force-pushed, and its commits reach the effort's branch only by merge: katy:push compacts and
		// force-pushes the effort's branch alone; from an iteration, only --close-iteration does, fast-forwarding it first.
		const why = `${mode.branch} records to ${mode.iteration.branch}, iteration ${mode.iteration.n} of ${mode.effort.name}: katy:push compacts and force-pushes ${mode.effort.branch} only, never an iteration; push the iteration's commits plainly, or close it (katy:push --close-iteration)`;
		throw new KatyRefusal(`push refused: ${why}`, { steps: [{ step: "check", ok: false, refusals: [{ step: "check", why }] }] }, "iteration");
	}
	if (close && !mode.iteration) {
		const why = `${mode.branch} records to ${mode.effort.branch}, ${mode.effort.name}'s own branch, not an iteration of it (<branch>.<n>): katy:push compacts it`;
		throw new KatyRefusal(`push refused: ${why}`, { steps: [{ step: "check", ok: false, refusals: [{ step: "check", why }] }] }, "no-iteration");
	}
	if (!dryRun) refuseHelper(mode.effort, o.pilot, close ? "katy:push --close-iteration fast-forwards, compacts and force-pushes its branch" : "katy:push compacts and force-pushes its branch");
	if (close && mode.iteration) return closeIteration(hero, o, t, { effort: mode.effort, iteration: mode.iteration, local: mode.branch, dryRun, done: flag(p, "done"), word: text(p, "request"), gists });
	const effort = { name: mode.effort.name, branch: mode.effort.branch };
	const remote = o.remote ?? "origin";
	const pending = readPending(o.main);
	if (!dryRun) refuseClobber(pending, null);
	// A close's pending push is --close-iteration's to finish.
	if (pending && !pending.iteration && pending.branch === effort.branch && !dryRun) {
		const state = await pendingState(o.main, pending, remote);
		if (state === "pushed") return finishPush(hero, o, t, effort, pending, []);
		if (state === "moved") clearPending(o.main);
	}
	const plan = await planPush({ main: o.main, pilot: o.pilot, effort, remote, gists });
	const steps = planSteps(plan, effort);
	if (plan.refusals.length) throw new KatyRefusal(`push refused: ${plan.refusals.map((r) => r.why).join("; ")}`, { steps });
	if (dryRun) return { step: "push", dryRun: true, steps, then: `katy:push --request <thread> pushes these commits itself, core's pre-push hook running, once the pilot asked for the push (the thread of their Push request)` };
	const word = await pilotWord(hero, o.main, text(p, "request"), { actions: ["push"], effort: effort.name, steps });
	const pushed = await leasePush(o.main, { remote, branch: effort.branch, lease: plan.lease!, tip: plan.tip! });
	const pushStep = { step: "push", ok: pushed.ok, branch: effort.branch, from: plan.lease, to: plan.tip, word: word.id, ...(pushed.ok ? {} : { output: pushed.output }) };
	if (!pushed.ok) throw new KatyRefusal(`push refused: the lease push of ${effort.branch} failed: ${pushed.why}`, { steps: [...steps, pushStep] }, "not-pushed");
	spendWord(o.main, word.id);
	const made: Pending = { effort: effort.name, branch: effort.branch, old: plan.lease!, tip: plan.tip!, at: new Date().toISOString() };
	writePending(o.main, made);
	return finishPush(hero, o, t, effort, made, [...steps, pushStep]);
}

/**
 * After a push katy made: realigns the clean worktrees on the new tip (first, so the PR's hero-pr commit, if ensure writes
 * one, lands on the new tip, not the old history), then describes the PR. push.json is kept until the PR is described.
 */
async function finishPush(hero: Hero, o: EffortOpts, t: TeamEnv, effort: { name: string; branch: string }, pending: Pending, before: Record<string, unknown>[]) {
	const moved = await realign(o.main, effort.branch, pending.old, pending.tip);
	const pr = await ensureCurrent(hero, o, t);
	const steps = [
		...before,
		{ step: "pushed", effort: effort.name, branch: effort.branch, from: pending.old, to: pending.tip },
		{ step: "realign", worktrees: moved },
		{ step: "describe", pr: { action: pr.action, id: pr.id ?? null, url: pr.url ?? null, title: pr.title ?? null, hint: pr.hint ?? null } },
	];
	if (pr.action === "failed" || pr.action === "refused") throw new KatyRefusal(`pushed, but the PR wasn't ensured: ${pr.hint ?? "unknown"}; katy:push again describes it, pushing nothing`, { steps }, "not-described");
	clearPending(o.main);
	return { step: "done", steps };
}

/**
 * `--gist:<bucket> <text>` (bound under `gist:`), or `gist: "<bucket>=<text>"` (one or a list): the gist after a bucket's
 * prefix, keyed by the bucket's label (`root(hero)`, `feat(<feat>)`, `misc`, a cape's bucket name).
 */
function gistsOf(p: Record<string, unknown>): Record<string, string> {
	const out: Record<string, string> = {};
	const add = (key: string, value: unknown) => {
		const k = key.trim();
		const v = typeof value === "string" ? value.trim() : "";
		if (!k || !v) throw new KatyError(`--gist:<bucket> <text> names a bucket and its gist, not ${JSON.stringify(`${key}=${String(value)}`)}`, 400, "invalid");
		out[k] = v;
	};
	const keyed = p["gist:"];
	if (keyed && typeof keyed === "object" && !Array.isArray(keyed)) for (const [k, v] of Object.entries(keyed as Record<string, unknown>)) add(k, v);
	for (const each of [p.gist, p.gists].flat()) {
		if (each === undefined || each === null || each === "" || each === true) continue;
		const at = String(each).indexOf("=");
		if (at < 1) throw new KatyError(`a gist is <bucket>=<text>, not ${JSON.stringify(String(each))}`, 400, "invalid");
		add(String(each).slice(0, at), String(each).slice(at + 1));
	}
	return out;
}

/** The pilot's word a lease push runs on: a request (or Wrap up for me answer) katy's log holds, not spent by another push. */
type PilotWord = { id: string; kind: "request" | "wrap-up"; user: string; at: string };

/**
 * The pilot's word for a lease push (goal mechanical-commit-subjects): `--request <id>` names, in katy's log, the pilot's
 * request (its id, which is its thread's: Push is `push`, Close iteration `close-iteration`), signed by a pilot, for this
 * effort when it names one; or their Wrap up for me answer on End of day's question. Each word authorizes one push: a word a
 * push spent is refused. With none, or another, nothing is pushed (`no-word`).
 */
async function pilotWord(hero: Hero, main: string, id: string | null, want: { actions: string[]; effort: string; steps: Record<string, unknown>[] }): Promise<PilotWord> {
	const refuse = (why: string): never => {
		throw new KatyRefusal(`push refused: ${why}`, { steps: [...want.steps, { step: "word", ok: false, refusals: [{ step: "word", why }] }] }, "no-word");
	};
	const asked = want.actions.map((a) => (a === "push" ? "Push" : "Close iteration")).join(" or ");
	if (!id) return refuse(`katy pushes a hero branch only on the pilot's word: run again with --request <thread>, the thread of their ${asked} request (or their Wrap up for me answer); the plan is in steps`);
	if (spentWords(main).includes(id)) return refuse(`the pilot's word ${id} was spent by an earlier push: each request authorizes one push; ask the pilot to ${asked} again`);
	const events = await heroChannel(hero).events();
	const signal = events.find((e) => e.kind === "signal" && (e.id === id || e.thread === id) && e.type === "request");
	if (signal && signal.kind === "signal") {
		const action = signal.data.action ?? "";
		const user = typeof signal.user === "string" ? signal.user.trim() : "";
		if (!want.actions.includes(action)) return refuse(`${id} is the pilot's ${action || "unnamed"} request, not a ${asked} request`);
		if (!user) return refuse(`${id} names no pilot: only a pilot's request is their word`);
		if (signal.data.effort && signal.data.effort !== want.effort) return refuse(`${id} asks for ${signal.data.effort}, not ${want.effort}: switch to it, or ask the pilot for ${want.effort}`);
		return { id, kind: "request", user, at: signal.at };
	}
	const answer = events.find((e) => e.kind === "answer" && e.id === id);
	if (answer && answer.kind === "answer") {
		const question = events.find((e) => e.kind === "question" && e.id === answer.question);
		const option = question && question.kind === "question" ? question.options?.find((each) => each.id === answer.option) : undefined;
		const user = typeof answer.user === "string" ? answer.user.trim() : "";
		if (question && question.kind === "question" && question.breaktime && option?.label === BREAK_OPTIONS[0] && user) return { id, kind: "wrap-up", user, at: answer.at };
		return refuse(`${id} is an answer, but not the pilot's ${BREAK_OPTIONS[0]}`);
	}
	return refuse(`katy's log holds no request or answer ${id}: name the thread of the pilot's ${asked} request`);
}

/**
 * Refuses (`pending`) to start a push or close while push.json holds another one's close waiting for its PR to merge
 * (`phase: merge`): writing over it would lose the PR and the iteration's tip that cutting the next iteration needs.
 * Any other pending push is replanned at no cost, so it may be replaced, as before.
 */
function refuseClobber(pending: Pending | null, mine: Pending | null): void {
	if (!pending || pending === mine || pending.phase !== "merge" || !pending.iteration) return;
	const why = `push.json holds ${pending.effort}'s close of ${pending.iteration.branch}, waiting for its PR${pending.pr ? ` ${pending.pr}` : ""} to merge: finish it first (switch back and run katy:push --close-iteration once it merged), or remove .nosedive/local/katy/push.json to drop it`;
	throw new KatyRefusal(`push refused: ${why}`, { steps: [{ step: "check", ok: false, refusals: [{ step: "check", why }] }] }, "pending");
}

/**
 * A close waiting for its PR to merge watches that PR (katy-rpc 1.28.15, lib/katy/close-continue.ts), set once and kept
 * in push.json: answered as `watch` (its id, the PR, its katy thread, `existing` when it was set already, or `error`).
 */
async function watchClose(hero: Hero, main: string, t: TeamEnv, url: string | null | undefined): Promise<{ watch?: Record<string, unknown> }> {
	const pending = readPending(main);
	if (!pending) return {};
	const r = await armCloseWatch(heroChannel(hero), main, pending, { url, ...(t.run ? { run: t.run } : {}), ...(t.env ? { env: t.env } : {}) });
	return { watch: "error" in r ? { error: r.error } : { id: r.watch.id, pr: r.watch.pr, thread: r.watch.thread, existing: r.existing } };
}

/**
 * A push plan's check, condense, subjects (the whole-branch re-check) and compact steps, as katy:push answers them. The
 * compact step lists the planned commits, each its subject, files and the original subjects that fed it: `--dry-run`'s plan.
 */
function planSteps(plan: Plan, effort: { name: string; branch: string }): Record<string, unknown>[] {
	return [
		{ step: "check", ok: !plan.refusals.some((r) => r.step === "check"), refusals: plan.refusals.filter((r) => r.step === "check") },
		{ step: "condense", ok: !plan.refusals.some((r) => r.step === "condense"), landed: plan.refusals.find((r) => r.step === "condense" && /^landed dives/.test(r.why))?.items ?? [], packed: plan.packed },
		{ step: "subjects", ok: !plan.refusals.some((r) => r.step === "subjects"), ...(plan.subjects ?? { mode: null, why: "not checked", commits: 0 }), refusals: plan.refusals.filter((r) => r.step === "subjects") },
		{ step: "compact", ok: !plan.refusals.some((r) => r.step === "compact"), effort: effort.name, branch: effort.branch, trunk: plan.trunk, commits: plan.commits, records: plan.records, into: plan.buckets.filter((b) => b.sha).length, buckets: plan.buckets.map((b) => ({ bucket: b.bucket, subject: b.subject, files: b.files, sources: b.sources })), how: plan.how, notes: plan.notes, tree: plan.tree, refusals: plan.refusals.filter((r) => r.step === "compact") },
	];
}

/**
 * `katy:push --close-iteration`, run from iteration n (katy#238), one flow, its state in push.json:
 * 1. Re-checks the iteration's commit subjects; merges the trunk (and the effort's branch, when the iteration lacks it)
 *    into the iteration in memory and plans the compaction of the effort's branch as katy:push does; `--dry-run` stops
 *    there, pushing nothing. On the pilot's word (`--request <thread>`, their Close iteration or Push request) it pushes the
 *    iteration plainly, fast-forwards the effort's branch to it (a plain push), and runs the compaction's lease push itself,
 *    core's pre-push hook running. 2. Once origin has the compacted tip (that same run, or the next): realigns, and
 *    describes the PR, titled `<effort title>: iteration <n>`.
 * 3. Once that PR merged: cuts iteration n+1 from the trunk, its root's `meta.iterations` and `meta.current-iteration` recorded, pushed with `-u`, the local
 *    branch on it. Until it merges, says so and changes nothing. With `--done` (kept in push.json from the run that gave
 *    it) it cuts nothing: the effort is done, and katy retires it.
 * Never force-pushes an iteration: only the effort's branch takes the lease push.
 */
async function closeIteration(hero: Hero, o: EffortOpts, t: TeamEnv, c: { effort: Effort; iteration: Iteration; local: string; dryRun: boolean; done?: boolean; word?: string | null; gists?: Record<string, string> }) {
	const { iteration, local, dryRun } = c;
	const effort = { name: c.effort.name, branch: c.effort.branch };
	const remote = o.remote ?? "origin";
	const next = nextIteration(effort.branch, iteration);
	const refuse = (r: CloseRefusal, steps: Record<string, unknown>[] = []): never => {
		throw new KatyRefusal(`close refused: ${r.why}`, { steps: [...steps, { step: r.step, ok: false, refusals: [r] }] }, r.step === "next" ? "not-cut" : "refused");
	};
	const pending = readPending(o.main);
	const mine = pending && pending.iteration && pending.branch === effort.branch && pending.iteration.n === iteration.n ? pending : null;
	refuseClobber(pending, mine);
	// A close-continue item's command names its watch (katy-rpc 1.28.15): it carries on only the close still waiting on it,
	// never starts closing the next iteration when the item was acted on late.
	const continues = (t.env ?? process.env)[CONTINUES_ENV];
	if (continues && !(mine?.phase === "merge" && mine.watch?.id === continues)) {
		const why = `no close of ${iteration.branch} waits on watch ${continues} any more: the close-continue item that named it is stale; nothing run`;
		throw new KatyRefusal(`close refused: ${why}`, { steps: [{ step: "check", ok: false, refusals: [{ step: "check", why }] }] }, "stale");
	}
	// --done (the pilot's "the effort is done"): once merged, no next iteration is cut. Kept in push.json, so a later run
	// without it (a resumed session) still cuts nothing.
	const done = Boolean(c.done || mine?.done);
	const after = done ? `nothing: the effort is done, so retire it (katy:effort --retire ${effort.name}, on the pilot's word)` : next.branch;
	// Said only when a next iteration will be cut: the cut is what recreates a deleted effort branch (katy#299).
	const sourceOk = done ? "" : `deleting its source branch on merge is fine: the close recreates it when it cuts ${next.branch}`;
	// A dry run under way says what the next real run does, never plans the first step again.
	if (mine && dryRun) {
		const then = mine.phase === "merge" ? `the next run checks whether PR ${mine.pr ?? "(none recorded)"} merged: if so it cuts ${after}; if ${iteration.branch} moved on since, it starts over with it; else it waits` : `the next run, once origin has ${mine.tip.slice(0, 12)} on ${effort.branch}, describes the PR; until then it plans again`;
		return { step: "pending", dryRun: true, iteration, next, phase: mine.phase ?? "push", pr: mine.pr ?? null, tip: mine.tip, then };
	}
	if (mine && mine.phase === "merge") {
		// 3. After the merge: the PR's state, else whether the trunk holds the compacted tip.
		const trunk = await trunkOf(o.main);
		const chosen = await heroProvider(hero, t);
		const got = mine.pr && chosen.provider ? await chosen.provider.get(mine.pr) : null;
		await git(o.main, ["fetch", "-q", remote, `+refs/heads/${iteration.branch}:refs/remotes/origin/${iteration.branch}`]);
		// The trunk holding the compacted tip counts as the merge only when the trunk was just fetched: a stale tracking ref
		// never does, as the cut may then recreate the effort's branch on origin.
		const fresh = (await git(o.main, ["fetch", "-q", remote, `+refs/heads/${trunk}:refs/remotes/origin/${trunk}`])).code === 0;
		const onTrunk = fresh && (await git(o.main, ["merge-base", "--is-ancestor", mine.tip, `refs/remotes/origin/${trunk}`])).code === 0;
		const state = got?.ok ? got.pr.state : onTrunk ? "merged" : null;
		const pr = { id: mine.pr ?? null, state, ...(got?.ok ? { url: got.pr.url } : got ? { hint: got.hint } : {}) };
		if (state === "closed") {
			clearPending(o.main);
			throw new KatyRefusal(`close refused: the PR${mine.pr ? ` ${mine.pr}` : ""} was closed unmerged: nothing cut; katy:push --close-iteration starts over`, { steps: [{ step: "merged", ok: false, pr }] }, "closed");
		}
		const merged = state === "merged" || onTrunk;
		// Review asked for more: the iteration moved on since the close, so the close starts over from step 1 with it.
		const onIter = await out1(o.main, ["rev-parse", "-q", "--verify", `refs/remotes/origin/${iteration.branch}^{commit}`]);
		const moved = !merged && !!onIter && !!mine.source && onIter !== mine.source;
		if (!merged && !moved) {
			// Asking the pilot to merge: the effort's branch as origin has it is re-checked first, as core's pre-push hook
			// checks a push, so a commit pushed with --no-verify since is named, never handed on for a merge.
			const checked = await recheckOrigin(o.main, { trunk, branch: effort.branch, remote });
			if (!checked.ok) throw new KatyRefusal(`close refused: ${effort.branch} holds commits core's commit-subjects check refuses (pushed with --no-verify?), so don't merge its PR yet: ${checked.refusals.join("\n")}`, { steps: [{ step: "merged", ok: false, pr }, { step: "subjects", ok: false, mode: checked.mode, why: checked.why, refusals: checked.refusals }] }, "subjects");
		}
		if (!merged && !moved) return { step: "waiting", steps: [{ step: "merged", ok: false, pr }], ...await watchClose(hero, o.main, t, got?.ok ? got.pr.url : mine.watch?.pr), then: `merge the PR (the pilot's word${sourceOk ? `; ${sourceOk}` : ""}); once it merged, katy:wait hands back a close-continue item: run katy:push --close-iteration again then: it cuts ${done ? after : `${next.branch} from ${trunk}`}; push more to ${iteration.branch} first and the close starts over with it` };
		if (merged && done) {
			clearPending(o.main);
			// The last iteration brings work too (katy#340): its work PRs, from the merged root on the trunk (else the
			// iteration's own tip), each with its state where the host told, so the retire can see what is still open.
			const root = (fresh ? await out1(o.main, ["show", `refs/remotes/origin/${trunk}:${c.effort.path}`]) : null) ?? (await out1(o.main, ["show", `refs/remotes/origin/${iteration.branch}:${c.effort.path}`]));
			const brings = await withStates(broughtBy(root, iteration.n), t.run);
			return { step: "done", done: true, steps: [{ step: "merged", ok: true, pr, brings }], then: `no iteration cut: the effort is done; retire it with katy:effort --retire ${effort.name}, on the pilot's word` };
		}
		if (merged) {
			const cut = await cutNext({ main: o.main, effort: { ...effort, path: c.effort.path }, iteration, local, source: mine.source ?? mine.old, remote, merged: true, mergedPr: { id: mine.pr ?? null, url: got?.ok ? got.pr.url : null } });
			if ("why" in cut) return refuse(cut, [{ step: "merged", ok: true, pr }]);
			clearPending(o.main);
			// What the closed iteration brings (katy#340, katy-rpc 1.28.20): its work PRs, each with its state where the host told.
			const brings = await withStates(cut.brings, t.run);
			return { step: "done", steps: [{ step: "merged", ok: true, pr }, { step: "next", ok: true, ...cut, brings }], then: `iteration ${cut.n} is open: ${local} records to ${cut.branch}` };
		}
		// Kept until the new close is planned: a refusal on the way leaves this one as it was.
	}
	// 2. Described: realign first (the hero-pr commit lands on the new tip), then the PR, titled for the iteration.
	const describe = async (made: Pending, before: Record<string, unknown>[]) => {
		const moved = await realign(o.main, effort.branch, made.old, made.tip);
		const pr = await ensureCurrent(hero, o, t, { iteration: iteration.n });
		const steps = [
			...before,
			{ step: "pushed", effort: effort.name, branch: effort.branch, from: made.old, to: made.tip },
			{ step: "realign", worktrees: moved },
			{ step: "describe", pr: { action: pr.action, id: pr.id ?? null, url: pr.url ?? null, title: pr.title ?? null, hint: pr.hint ?? null } },
		];
		if (pr.action === "failed" || pr.action === "refused" || pr.action === "too-long") throw new KatyRefusal(`pushed, but the PR wasn't ensured: ${pr.hint ?? "unknown"}; katy:push --close-iteration again describes it, pushing nothing`, { steps }, "not-described");
		writePending(o.main, { ...made, phase: "merge", pr: pr.id ?? null, ...(done ? { done: true } : {}) });
		return { step: "described", ...(done ? { done: true } : {}), iteration, next, steps, ...await watchClose(hero, o.main, t, pr.url), then: `once the pilot merges the PR${sourceOk ? ` (${sourceOk})` : ""}, katy:wait hands back a close-continue item: run katy:push --close-iteration again then: it cuts ${after}` };
	};
	if (mine && mine.phase !== "merge") {
		const state = await pendingState(o.main, mine, remote);
		if (state === "pushed") return describe(mine, []);
		if (state === "moved") clearPending(o.main);
	}
	// 1 and 2: merge in, push the iteration, fast-forward the effort's branch; then 3, the compaction and its lease push.
	// A close starting over after review: origin's effort branch is its own earlier compaction (the described tip, or the
	// lease a restart already printed), which the iteration doesn't hold; the new lease push replaces it.
	const replaces = !mine ? null : mine.phase === "merge" ? mine.tip : mine.source && mine.old !== mine.source ? mine.old : null;
	const merged = await mergeIn({ main: o.main, effort, iteration, remote, replaces });
	if ("why" in merged) return refuse(merged);
	const mergeStep = { step: "merge", ok: true, iteration: iteration.branch, from: merged.start, to: merged.tip, merges: merged.merges };
	const ffStep = (pushed: boolean) => ({ step: "fast-forward", ok: true, branch: effort.branch, from: merged.effort, to: merged.tip, pushed, ...(merged.replacing ? { replacing: merged.effort } : {}) });
	// The plan comes first, on the effort's branch as it will be once fast-forwarded: any refusal stops the close before
	// anything is pushed or moved. Its lease is that tip, which the fast-forward then puts on origin (or, starting over,
	// the earlier compaction the push replaces).
	const lease = merged.replacing ? merged.effort : merged.tip;
	// The whole-branch re-check reads the iteration's own commits (merged.start), before katy's merge of the trunk into it.
	const plan = await planPush({ main: o.main, pilot: o.pilot, effort, remote, at: merged.tip, lease, checkHead: merged.start, gists: c.gists ?? {} });
	if (plan.refusals.length) throw new KatyRefusal(`close refused: ${plan.refusals.map((r) => r.why).join("; ")}`, { steps: [mergeStep, ffStep(false), ...planSteps(plan, effort)] });
	if (dryRun) return { step: "close-iteration", dryRun: true, iteration, next, steps: [mergeStep, ffStep(false), ...planSteps(plan, effort)], then: `katy:push --close-iteration --request <thread> pushes ${iteration.branch} and fast-forwards ${effort.branch} (plain pushes), then pushes these commits itself with a lease, core's pre-push hook running, once the pilot asked (the thread of their Close iteration request)` };
	// Nothing is pushed without the pilot's word: the iteration and fast-forward pushes included, so a close never stops half-way for want of it.
	const word = await pilotWord(hero, o.main, c.word ?? null, { actions: ["close-iteration", "push"], effort: effort.name, steps: [mergeStep, ffStep(false), ...planSteps(plan, effort)] });
	const pushed = await pushIn({ main: o.main, effort, iteration, merged, remote });
	if ("why" in pushed) return refuse(pushed, [mergeStep]);
	const steps = [{ ...mergeStep, pushed: pushed.pushed.includes(iteration.branch) }, ffStep(pushed.pushed.includes(effort.branch)), ...planSteps(plan, effort)];
	const made: Pending = { effort: effort.name, branch: effort.branch, old: lease, tip: plan.tip!, at: new Date().toISOString(), iteration, source: merged.tip, phase: "push", ...(done ? { done: true } : {}) };
	const leased = await leasePush(o.main, { remote, branch: effort.branch, lease, tip: plan.tip! });
	const pushStep = { step: "push", ok: leased.ok, branch: effort.branch, from: lease, to: plan.tip, word: word.id, ...(leased.ok ? {} : { output: leased.output }) };
	if (!leased.ok) throw new KatyRefusal(`close refused: the lease push of ${effort.branch} failed: ${leased.why}`, { steps: [...steps, pushStep] }, "not-pushed");
	spendWord(o.main, word.id);
	writePending(o.main, made);
	return describe(made, [...steps, pushStep]);
}

// ---- threads by effort (chats grouped by effort, or none == main, so a pilot changing the effort in brij sees only
// katy chats related to it, or team-level ones like hero cleanup with no effort selected; a thread's effort comes from
// its feat, else the one current when it started)

/**
 * The effort the main checkout is on: katy's marker when it names HEAD's branch, else the mode as `pilot` sees it (null:
 * main or none).
 */
export async function currentEffortName(heroDir: string, pilot = ""): Promise<string | null> {
	const { effortOn, readMarker } = await import("./efforts.ts");
	const head = await headBranch(heroDir);
	const marker = readMarker(heroDir);
	if (marker && marker.branch && marker.branch === head) {
		if (marker.effort === null) return null;
		// The marker's effort counts only while it exists (by id too, when the marker has one) and HEAD still records to it;
		// one another pilot leads only by this pilot's own helper marker (as modeOf reads it: helperMarked). Else the mode decides.
		try {
			const efforts = await readEfforts({ main: heroDir, pilot });
			const e = efforts.find((x) => x.name === marker.effort && (!marker.id || !x.id || x.id === marker.id));
			const target = branchOfRef((await recordTargets(heroDir)).get(head));
			const theirs = !!e && e.lead !== pilot && !(marker.helper && marker.pilot === pilot);
			if (e && effortOn([e], [target, head]) && !theirs) return e.name;
		} catch {}
	}
	try {
		const mode = await modeOf({ main: heroDir, pilot });
		return mode.mode === "effort" ? mode.effort.name : null;
	} catch {
		return null;
	}
}

/** The effort `currentEffortName` names, whole (HEAD's root first): null in the hero mode, with none, or when its root can't be read. */
export async function currentEffort(heroDir: string, pilot = ""): Promise<Effort | null> {
	try {
		const name = await currentEffortName(heroDir, pilot);
		return name ? (await readEfforts({ main: heroDir, pilot })).find((e) => e.name === name) ?? null : null;
	} catch {
		return null;
	}
}

/** The iteration of `effort` the main checkout's branch records to (`<effort branch>.<n>`), else null. */
export async function iterationNow(heroDir: string, effort: Pick<Effort, "branch"> | null): Promise<Iteration | null> {
	if (!effort) return null;
	const head = await headBranch(heroDir).catch(() => null);
	return head ? iterationOf(effort.branch, branchOfRef((await recordTargets(heroDir).catch(() => new Map<string, string | null>())).get(head))) : null;
}

/** An `--effort` param as a thread's effort: `hero` (or its old name `main`) is null (team-level); absent is undefined. */
export function effortParam(p: Record<string, unknown>): string | null | undefined {
	const v = text(p, "effort");
	if (v === null) return undefined;
	return isHeroMode(v) ? null : v;
}

/** The effort a feat belongs to (its effort root links it, or an ancestor, `goals.feat`), else null. */
export async function effortOfFeatId(heroDir: string, feat: string): Promise<string | null> {
	const { effortOfFeat } = await import("./efforts.ts");
	const efforts = await readEfforts({ main: heroDir, pilot: "" }).catch(() => []);
	return (await effortOfFeat(heroDir, efforts, feat))?.name ?? null;
}

/**
 * The kb doc a thread's feat names, with its name: one in the main checkout's kb/ or an effort root's own folder (where
 * `--at` mints while that effort is current), else one in either on an effort's branch (a feat rides its effort until it
 * lands). Any other id (a kind's or repo's doc, or none) is refused.
 */
export async function featDoc(heroDir: string, id: unknown): Promise<{ id: string; name: string }> {
	const quid = typeof id === "string" ? id.trim().toLowerCase() : "";
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(quid)) {
		const here = docRef(quid, [heroDir]);
		if (here.path) return { id: quid, name: here.name || quid };
		const efforts = await readEfforts({ main: heroDir, pilot: "" }).catch(() => []);
		// kb/, or an effort root's own folder, where docs minted while that effort is current land (`--at`, katy-rpc 1.26.17).
		const dirs = [...new Set(["kb", ...efforts.map((e) => (e.path.includes("/") ? e.path.slice(0, e.path.lastIndexOf("/")) : "")).filter(Boolean)])];
		for (const dir of dirs.slice(1)) {
			const file = join(heroDir, dir, `${quid}.md`);
			const doc = existsSync(file) ? docOfText(readFileSync(file, "utf8"), quid) : null;
			if (doc) return doc;
		}
		const revs = [...efforts.map((e) => `refs/remotes/origin/${e.branch}`), ...(await Promise.all(efforts.map((e) => localBranchOf(heroDir, e, efforts)))).filter((b): b is string => !!b)];
		for (const rev of revs) {
			for (const dir of dirs) {
				const doc = docOfText(await out1(heroDir, ["show", `${rev}:${dir}/${quid}.md`]), quid);
				if (doc) return doc;
			}
		}
	}
	throw new KatyError(`${JSON.stringify(typeof id === "string" ? id : String(id))} isn't a doc in this hero (a feat is a kb doc's id).`, 404, "no-feat");
}

/** New open threads per effort (`hero` for untagged; `main` before katy-rpc 1.26.22), for an app's effort badges: a closed (resolved) or deleted thread
 * isn't counted, even with unread items, so the counts match the open threads an app shows. */
export function newByEffort(threads: readonly { new: boolean; state: string; effort: string | null }[]): Record<string, number> {
	const out: Record<string, number> = {};
	for (const t of threads) if (t.new && t.state === "open") out[t.effort ?? HERO_MODE] = (out[t.effort ?? HERO_MODE] ?? 0) + 1;
	return out;
}
