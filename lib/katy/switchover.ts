import { appendFileSync, existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { type KatyChannel, KatyError } from "./channel.ts";
import { BRAIN_MIGRATION, canMove, type Effort, type EffortOpts, effortName, reservedEffort, localBranchOf, localOf, iterationOf, modeOf, readEfforts, readMarker, readSwitching, SWITCH_MAX_MS, SwitchBlocked, type Switching, switchEffort, switchingFile, takeSwitching, writeMarker } from "./efforts.ts";
import { coreNext, type NextRun, readEffortTree } from "./effort-tree.ts";
import { branchOfRef, git, headBranch, out1, parseWorktreeList, recordTargets, trunkOf, why, withGitDetached, withGitTimeout } from "./gitx.ts";
import type { Hero } from "./hero.ts";
import { HERO_MODE, isHeroMode } from "./hero-mode.ts";
import { type BrainRef, brainRef, currentBrainEffort, migrateBrains, switchBrain } from "./live-state.ts";
import { pilotByGitEmail } from "./state.ts";

// The effort switchover (goal katy-effort-switchover): the effort switcher sends a request to katy, which starts the
// switchover in a new thread, asking the pilot to stand by while their environment is prepared; katy then sets up the
// pilot's git environment (nosedive.hero in git config and the like) and the app shows the new state once it is done.
// A script, no session: only a
// dirty tree needs judgment, and the script never settles one itself (it fails, listing the files; katy's session asks).
// Ported from an earlier bridge cape's `bridge --effort`: its refusals,
// the local branch made from origin, the split record target, the context swapped per effort and the state saved; the
// marker now moves last, so the `effort` event (and the app) follows only once the environment is ready.

/** The git config key naming the hero a checkout belongs to: its id, in the main checkout's repo config (worktrees share it). */
export const HERO_KEY = "nosedive.hero";

/** `helper`: the effort is another pilot's, so this pilot helps on it; its pilot stays theirs. */
export type SwitchPlan = { o: EffortOpts; to: string; effort: Effort | null; from: string | null; helper: boolean };

/**
 * Checks a switch before anything is written: `to` is `hero` (or its old name `main`) or any effort root. Another
 * pilot's effort is switched to as its helper (`helper`), never changing its pilot (one worked on the trunk too: the
 * marker keeps it current for the helper). Throws a KatyError (`invalid`, `missing`, `reserved`) naming why.
 */
export async function planSwitch(o: EffortOpts, to: string): Promise<SwitchPlan> {
	const given = to.trim();
	const hero = isHeroMode(given);
	if (!hero) {
		const bad = effortName(given);
		if (bad) throw new KatyError(bad, 400, "invalid");
	}
	const efforts = await readEfforts(o);
	// `hero` is reserved: an effort that took the name first is never switched to by it, nor mistaken for the hero mode.
	if (hero && efforts.some((e) => e.name === given)) throw new KatyError(reservedEffort(given), 409, "reserved");
	// The hero mode is `hero` from here on, whichever name was given: the switch's thread, events and outcome say so.
	const name = hero ? HERO_MODE : given;
	const effort = hero ? null : (efforts.find((e) => e.name === name) ?? null);
	if (!hero && !effort) throw new KatyError(`There is no effort named ${name} (katy:efforts lists them).`, 404, "missing");
	const mode = await modeOf(o, efforts);
	return { o, to: name, effort, from: mode.mode === "effort" ? mode.effort.name : mode.mode === "hero" ? HERO_MODE : null, helper: !!effort && effort.lead !== o.pilot };
}

export type Worktree = { path: string; branch: string; context: string | null };
export type Outcome = {
	state: "ready" | "failed";
	to: string;
	from: string | null;
	branch?: string;
	heroPr?: number | null;
	/** True when `to` is another pilot's effort, which this pilot now helps on; its pilot is unchanged. */
	helper: boolean;
	error?: string;
	code?: string;
	/** The main checkout's git config that nosedive and katy rely on, as it is after the switchover (null: unset). */
	config: Record<string, string | null>;
	/** What it changed, in order. */
	did: string[];
	/** What the pilot may want to fix: checked, never changed. */
	fix: string[];
	worktrees: Worktree[];
	/** The message katy says in the thread. */
	text: string;
};

const label = (to: string) => (isHeroMode(to) ? "the hero (no effort and no PR in context, on the trunk)" : `the ${to} effort`);

/** Katy's first message in the switchover's thread. */
export const standBy = (to: string) => `Please stand by while your environment is prepared for ${label(to)}. I'll say here when it's ready.`;

class Failed extends Error {
	readonly code: string;
	readonly fix: string[];
	constructor(message: string, code: string, fix: string[] = []) {
		super(message);
		this.code = code;
		this.fix = fix;
	}
}

/** The checkout's changed tracked files (what blocks a switch), at most 20. */
async function dirtyFiles(main: string): Promise<string[]> {
	const r = await git(main, ["status", "--porcelain", "--untracked-files=no"]);
	return r.stdout.split("\n").filter(Boolean).map((l) => l.slice(3).replace(/^.* -> /, "")).slice(0, 20);
}

/** The git config keys the switchover sets or checks, as they are now. */
async function configOf(main: string, branch: string | null): Promise<Record<string, string | null>> {
	const keys = [HERO_KEY, ...(branch ? [`branch.${branch}.remote`, `branch.${branch}.merge`, `branch.${branch}.pushRemote`] : []), "core.hooksPath", "extensions.worktreeConfig", "user.email"];
	const out: Record<string, string | null> = {};
	for (const key of keys) {
		const v = await out1(main, ["config", "--get", key]);
		if (v !== null || !key.startsWith("branch.") || key.endsWith(".merge")) out[key] = v;
	}
	return out;
}

/**
 * The hero's worktrees that record to `branch` on origin (an effort's) or to an iteration of it (`<branch>.<n>`, unless that
 * is one of `others`' own branch), each with its CONTEXT.md's first line.
 */
async function worktreesOf(main: string, branch: string, others: readonly { branch: string }[] = []): Promise<Worktree[]> {
	const targets = await recordTargets(main);
	const list = parseWorktreeList((await git(main, ["worktree", "list", "--porcelain"])).stdout);
	const out: Worktree[] = [];
	for (const w of list) {
		if (!w.branch || resolve(w.path) === resolve(main) || w.prunable) continue;
		const target = branchOfRef(targets.get(w.branch));
		if (target !== branch && !(iterationOf(branch, target) && !others.some((x) => x.branch === target))) continue;
		let context: string | null = null;
		try {
			context = readFileSync(join(w.path, ".nosedive", "local", "CONTEXT.md"), "utf8").split("\n").find((l) => l.trim() && !/^orchestrator:/.test(l))?.trim().slice(0, 160) ?? null;
		} catch {}
		out.push({ path: w.path, branch: w.branch, context });
	}
	return out;
}

export type PrepareOptions = {
	/** Saves the pilot's state (claim, brains, contexts); its failure is reported, never fatal. */
	save?: (reason: string) => Promise<{ pushed?: boolean; error?: string } | unknown>;
	/** The incoming brain (its key, an effort's id or `hero`, and its effort's name) from the pilot's state, when this machine has no copy. */
	incoming?: (brain: BrainRef) => Promise<string | null>;
	/** The remote (origin unless a test names one). */
	remote?: string;
	/**
	 * Each git call's deadline inside the switch, in ms (default `KATY_SWITCH_GIT_TIMEOUT_MS`, else 60 s): a stalled fetch
	 * or state push fails that step instead of holding the switch, and its lock.
	 */
	gitTimeoutMs?: number;
	/** The switch's lock: checked before the checkout moves and before the marker, so a switch whose lock was taken over (it ran past SWITCH_MAX_MS) stops instead of racing the new one. */
	lock?: { ours: () => boolean };
	/** nosedive's `next` for the effort's root, quoted in the brain (default: `npx -y nosedive@dev --at <root> next` in the main checkout). */
	next?: NextRun;
};

/** The git deadline a switch runs under. */
export function switchGitTimeout(opts: PrepareOptions = {}, env: NodeJS.ProcessEnv = process.env): number {
	const fromEnv = Number(env.KATY_SWITCH_GIT_TIMEOUT_MS);
	return opts.gitTimeoutMs ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 60_000);
}

/** Where the checkout's HEAD is, said exactly: its branch and commit, or the detached commit. */
async function whereHead(main: string): Promise<string> {
	const branch = await headBranch(main).catch(() => null);
	const sha = await out1(main, ["rev-parse", "--short", "HEAD"]);
	return branch ? `\`${branch}\` (${sha ?? "?"})` : `a detached HEAD at ${sha ?? "?"}`;
}

/**
 * Prepares the pilot's git environment for `plan.to`, in order: `nosedive.hero` (set before anything moves), can the
 * checkout move (never stashing, resetting or forcing), fetch, the switch (a branch strictly behind fast-forwarded first,
 * so git refuses the one checkout whole when untracked files are in the way), the checks, the brain and the state, the
 * effort's worktrees, and last the marker. A failure after the checkout moved switches it back (never forced) and puts
 * the brain back; if that fails too, it says exactly where HEAD is. Network git calls have a deadline. Never throws: the
 * outcome says what failed.
 */
export async function prepareSwitch(hero: Hero, plan: SwitchPlan, opts: PrepareOptions = {}): Promise<Outcome> {
	return withGitDetached(() => prepare(hero, plan, opts));
}

async function prepare(hero: Hero, plan: SwitchPlan, opts: PrepareOptions): Promise<Outcome> {
	// The deadline is for the network steps (the fetches, set-head, the state's read and its save, whose fetch and push it
	// bounds, its local plumbing with them): the checkout itself is never killed half-way.
	const net = <T>(fn: () => Promise<T>) => withGitTimeout(switchGitTimeout(opts), fn);
	const { o, to, effort, from } = plan;
	const main = o.main;
	const remote = opts.remote ?? o.remote ?? "origin";
	const did: string[] = [];
	const fix: string[] = [];
	const start: string | null = await headBranch(main);
	const startSha = await out1(main, ["rev-parse", "HEAD"]);
	let branch: string | null = start;
	let moved = false;
	let brainSwap: { from: BrainRef; to: BrainRef } | null = null;
	// The branch this switch moved the checkout to: the only move it ever undoes (any other is the pilot's own).
	let switchedTo: string | null = null;
	try {
		// 1. nosedive.hero: a checkout that names another hero is not this one's to move; unset, it is set first.
		const held = await out1(main, ["config", "--local", "--get", HERO_KEY]);
		if (held && held !== hero.id) throw new Failed(`this checkout's git config says it belongs to the hero ${held} (${HERO_KEY}), not ${hero.id}`, "hero-mismatch", [`If ${main} really is this hero's checkout, run \`git -C ${main} config ${HERO_KEY} ${hero.id}\` and ask again.`]);
		// 2. Can it move? Only when it has to.
		let trunk = await trunkOf(main);
		const local = effort ? await localOf(main, effort) : null;
		const target = effort ? (local?.branch ?? null) : trunk;
		if (!(target && branch === target)) {
			const blocked = await canMove(main);
			if (blocked) {
				const files = /uncommitted/.test(blocked) ? await dirtyFiles(main) : [];
				throw new Failed(blocked.replace(/: commit or stash them first$/, ""), files.length ? "dirty" : "busy", files.length ? [`Uncommitted changes in: ${files.map((f) => `\`${f}\``).join(", ")}.`, "Commit them on their branch (or set them aside yourself), then ask again. Or tell me here how you want them kept: I never stash on my own."] : [/dive is on deck/.test(blocked) ? "Pack or land the dive, then ask again." : /isn't a git checkout/.test(blocked) ? "Check the hero's main checkout is a git repository, then ask again." : "Finish or abort it, then ask again."]);
			}
		}
		// Set once the checkout may move, before anything moves: a checkout that moved with the config unset would disagree with the marker.
		if (!held) {
			const set = await git(main, ["config", "--local", HERO_KEY, hero.id]);
			if (set.code !== 0 || (await out1(main, ["config", "--local", "--get", HERO_KEY])) !== hero.id) throw new Failed(`couldn't set ${HERO_KEY}${set.code !== 0 ? `: ${why(set)}` : ""}`, "config", [`Check that \`git -C ${main} config ${HERO_KEY} ${hero.id}\` works (a read-only or locked .git/config?), then ask again.`]);
			did.push(`Set \`${HERO_KEY}\` to this hero's id.`);
		}
		// origin/HEAD, when missing (katy finds the trunk through it): only once the checkout may move, then the trunk again.
		if (!(await out1(main, ["symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`]))) {
			const head = await net(() => git(main, ["remote", "set-head", remote, "--auto"]));
			if (head.code === 0) did.push(`Set \`${remote}/HEAD\` (katy finds the trunk through it).`);
			else fix.push(`\`${remote}/HEAD\` isn't set and \`git remote set-head ${remote} --auto\` failed (${why(head)}): katy takes \`main\` as the trunk.`);
		}
		trunk = await trunkOf(main);
		// 3. Fetch what the switch needs, each branch on its own (one missing on the remote doesn't cost the other); offline
		// or stalled past the deadline, it goes on with what is local and says so.
		// A local branch recording to an iteration of the effort (`<effort branch>.<n>`) keeps it: that branch is fetched too.
		const fetchBranches = [trunk, ...(effort ? [effort.branch] : []), ...(local?.iteration ? [local.iteration.branch] : [])];
		const fetched: string[] = [];
		for (const b of fetchBranches) {
			const f = await net(() => git(main, ["fetch", "-q", remote, `+refs/heads/${b}:refs/remotes/${remote}/${b}`]));
			if (f.code === 0) fetched.push(`\`${b}\``);
			else fix.push(`Couldn't fetch \`${b}\` from ${remote} (${why(f)}): I used what's local.`);
		}
		if (fetched.length) did.push(`Fetched ${fetched.join(" and ")} from ${remote}.`);
		// 4. The switch, the marker held back until the end.
		if (opts.lock && !opts.lock.ours()) throw new Failed("this switch's lock was taken over (it ran too long): another switch may be moving the checkout", "taken-over");
		let s;
		try {
			s = await switchEffort(o, to, { mark: false, forward: true, held: true, fetched: true });
		} catch (error) {
			if (error instanceof SwitchBlocked) throw new Failed(error.message.replace(/^can't switch to \S+: /, ""), error.code, [`Untracked files in the way: ${error.files.map((f) => `\`${f}\``).join(", ")}.`, "Move or delete them (or commit them on their branch), then ask again. I never delete or overwrite them myself."]);
			const message = (error as Error).message.replace(/^can't switch to \S+: /, "");
			// The tree turned dirty after the check above (the pilot editing meanwhile): the dirty-tree flow, files listed.
			if (/uncommitted changes/.test(message)) {
				const files = await dirtyFiles(main);
				throw new Failed(message.replace(/: commit or stash them first$/, ""), "dirty", [...(files.length ? [`Uncommitted changes in: ${files.map((f) => `\`${f}\``).join(", ")}.`] : []), "Commit them on their branch (or set them aside yourself), then ask again. Or tell me here how you want them kept: I never stash on my own."]);
			}
			throw new Failed(message, (error as { code?: unknown }).code === "worktree" ? "worktree" : "refused");
		}
		branch = s.branch;
		moved = s.switched;
		if (s.switched) switchedTo = s.branch;
		if (s.left?.length) did.push(`Made \`${s.branch}\` from the current trunk: ${s.left.map((l) => `\`${l.branch}\` (${l.ahead} commit${l.ahead === 1 ? "" : "s"} the trunk lacks, ${l.behind} behind)`).join(", ")} had diverged, so I left ${s.left.length === 1 ? "it" : "them"} untouched.`);
		if (s.forwarded) did.push(`Fast-forwarded \`${s.branch}\` by ${s.forwarded} commit${s.forwarded === 1 ? "" : "s"}.`);
		did.push(s.switched ? `Switched the main checkout to \`${s.branch}\`.` : `The main checkout was already on \`${s.branch}\`.`);
		if (s.diverged) fix.push(`\`${s.branch}\` has ${s.diverged.ahead} commit${s.diverged.ahead === 1 ? "" : "s"} its upstream lacks and is ${s.diverged.behind} behind: I left it as it is; rebase it when you're ready.`);
		if (s.behind) fix.push(`\`${s.branch}\` is ${s.behind.count} commit${s.behind.count === 1 ? "" : "s"} behind its upstream; I didn't fast-forward it (${s.behind.why}). Clear that, then ask again or pull.`);
		// 5. Checked, never changed.
		const email = await out1(main, ["config", "user.email"]);
		if (!(await pilotByGitEmail(hero, {}).catch(() => null))) fix.push(`\`user.email\` (${email ?? "unset"}) names no pilot doc: set it to your pilot doc's \`meta.git-email\` so katy knows you.`);
		const common = await out1(main, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
		const hooks = await out1(main, ["config", "--get", "core.hooksPath"]);
		const wantHooks = common ? join(common, "nosedive-hooks") : null;
		if (!hooks || !wantHooks || resolve(isAbsolute(hooks) ? hooks : join(main, hooks)) !== resolve(wantHooks) || !existsSync(join(wantHooks, "pre-push"))) fix.push("nosedive's pre-push gate isn't installed here (`core.hooksPath`): run `nosedive seed`.");
		if ((await out1(main, ["config", "--bool", "--get", "extensions.worktreeConfig"])) !== "true") fix.push("`extensions.worktreeConfig` is off, so katy's roster can't record who works in which worktree. Katy never turns it on: it changes how git reads every worktree of this repo.");
		// 6. The effort as the switched branch has it (the fetch may have brought its PR or new feats), then the brain,
		// which opens with what katy reads of the effort's tree (never the hero mode's), and the state.
		// Brains are keyed by effort id (the hero mode by `hero`; an older katy's `main` moves there): an older katy's, by name, move to the id first.
		const efforts = await readEfforts(o).catch(() => [] as Effort[]);
		const now = effort ? (efforts.find((e) => e.name === effort.name) ?? effort) : null;
		try {
			// The outgoing brain's key (the marker's, else the mode's) is taken: no name folder moves onto it.
			migrateBrains(hero, efforts, from ?? HERO_MODE);
			const brainFrom = brainRef(currentBrainEffort(hero) ?? from ?? HERO_MODE, efforts);
			const brainTo = effort ? brainRef(effort.id || effort.name, [effort, ...efforts]) : brainRef(HERO_MODE, efforts);
			const tree = now ? () => readEffortTree(main, now, { next: opts.next ?? coreNext(main) }) : undefined;
			const b = await switchBrain(hero, brainFrom, brainTo, { incoming: (ref) => (opts.incoming ? net(() => opts.incoming!(ref)) : Promise.resolve(null)), ...(tree ? { tree } : {}) });
			if (b.swapped) {
				brainSwap = { from: brainFrom, to: brainTo };
				const mine = (ref: BrainRef) => (ref.key === HERO_MODE ? "the hero's" : `${ref.name}'s`);
				const opens = b.tree === "summary" ? ", opening with the effort's summary" : b.tree === "since" ? ", opening with the effort's summary and what changed since you were last here" : b.tree === "unchanged" ? ", opening with the effort's summary; its tree hasn't changed since you were last here" : "";
				did.push(`BRAIN.md is ${mine(brainTo)} now (${b.source === "new" ? b.replaced ? `a fresh one, linking ${mine(brainFrom)}` : "a fresh one" : b.source === "state" ? "from your state" : "this machine's copy"}${opens}); ${mine(brainFrom)} is kept.`);
			}
		} catch (error) {
			fix.push(`Couldn't swap BRAIN.md: ${(error as Error).message}.`);
		}
		if (opts.save) {
			const save = opts.save;
			const saved = (await net(() => save(`switch from ${from ?? "none"} to ${to}`)).catch((error: Error) => ({ error: error.message }))) as { pushed?: boolean; error?: string; commit?: string | null; offline?: boolean };
			if (saved?.error) fix.push(saved.offline && saved.commit ? `Your state saved locally only (${saved.error}): the next save carries it.` : `Your state wasn't saved (${saved.error}): nothing of this save is kept; the next save tries again.`);
			else did.push("Saved your state (claim, brains and worktree contexts).");
		}
		// 7. The effort's worktrees, for katy's session to brief and start difits for.
		const worktrees = now ? await worktreesOf(main, now.branch, efforts) : [];
		// 8. Last, the marker: the `effort` event, and the app, follow now.
		if (opts.lock && !opts.lock.ours()) throw new Failed("this switch's lock was taken over (it ran too long): another switch may be moving the checkout", "taken-over");
		writeMarker(main, now ? now.name : null, branch, { ...(now?.id ? { id: now.id } : {}), ...(o.pilot ? { pilot: o.pilot } : {}), helper: plan.helper });
		const config = await configOf(main, branch);
		return { state: "ready", to, from, branch, heroPr: now?.heroPr ?? null, helper: plan.helper, config, did, fix, worktrees, text: readyText(to, branch, now, config, did, fix, worktrees, plan.helper) };
	} catch (error) {
		const f = error instanceof Failed ? error : new Failed((error as Error).message, "failed");
		// Whatever step threw: if the checkout moved, put it (and the brain) back where it started, never forced.
		const head = await headBranch(main).catch(() => branch);
		const headSha = await out1(main, ["rev-parse", "HEAD"]);
		let back: string | null = null;
		// Taken over: the checkout is the other switch's now; never move it from here. Only this switch's own move is undone:
		// HEAD anywhere else was moved by the pilot meanwhile, and stays (said below).
		const elsewhere = head !== start || (start === null && headSha !== startSha);
		if (elsewhere && !(switchedTo && head === switchedTo)) {
			moved = false;
			if (f.code !== "taken-over") f.fix.unshift(`HEAD is on ${await whereHead(main)}: moved since the switch began, not by me, so I left it there.`);
		} else if (f.code !== "taken-over" && elsewhere) {
			moved = true;
			const r = start ? await git(main, ["switch", "-q", start]) : startSha ? await git(main, ["switch", "-q", "--detach", startSha]) : { code: 1, stdout: "", stderr: "no start to go back to" };
			if (r.code === 0) {
				back = start ? `\`${start}\`` : `the detached ${startSha!.slice(0, 7)}`;
				branch = start;
			} else {
				branch = head;
				f.fix.unshift(`I couldn't switch back (${why(r)}): HEAD is on ${await whereHead(main)}, not where it was (${start ? `\`${start}\`` : `the detached ${startSha?.slice(0, 7) ?? "?"}`}). Switch it yourself, or ask me again.`);
			}
		}
		if (brainSwap && f.code !== "taken-over" && (back || !moved)) {
			try {
				await switchBrain(hero, brainSwap.to, brainSwap.from, { link: false });
			} catch (e) {
				fix.push(`Couldn't put BRAIN.md back: ${(e as Error).message}.`);
			}
		}
		const config = await configOf(main, branch).catch(() => ({}));
		return { state: "failed", to, from, ...(branch ? { branch } : {}), helper: plan.helper, error: f.message, code: f.code, config, did, fix: [...f.fix, ...fix], worktrees: [], text: failedText(to, from, f, moved, back, await whereHead(main), did, [...f.fix, ...fix]) };
	}
}

const bullets = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n");

/** What the ready message says when another pilot leads the effort: this pilot helps on it, and its lead stays theirs. */
export const helperText = (effort: Pick<Effort, "name" | "lead">) => `You're helping on ${effort.name}: it stays ${effort.lead}'s, its lead (only a handover, \`katy:effort --assign\`, changes its lead). Push your work to its branch plainly; compacting it (\`katy:push\`) and its PR (\`katy:pr --ensure\`, \`--attach\`) are ${effort.lead}'s.`;

function readyText(to: string, branch: string | null, effort: Effort | null, config: Record<string, string | null>, did: string[], fix: string[], worktrees: Worktree[], helper = false): string {
	const where = effort ? `**${to}**, on \`${branch}\` (recording to \`${effort.branch}\`${effort.heroPr ? `, PR #${effort.heroPr}` : ", no PR yet"})` : `**the hero** (no effort or PR in context, on the trunk), on \`${branch}\``;
	const block = ["```", ...Object.entries(config).map(([k, v]) => `${k} ${v ?? "(unset)"}`), "```"].join("\n");
	const parts = [`Ready: you're on ${where}.${helper && effort ? ` ${helperText(effort)}` : ""}`, bullets(did), `The main checkout's git config:\n${block}`];
	if (worktrees.length) parts.push(`This effort's worktrees:\n${bullets(worktrees.map((w) => `\`${w.path}\` (\`${w.branch}\`)${w.context ? `: ${w.context}` : ""}`))}`);
	if (fix.length) parts.push(`Worth fixing:\n${bullets(fix)}`);
	return parts.join("\n\n");
}

function failedText(to: string, from: string | null, f: Failed, moved: boolean, back: string | null, where: string, did: string[], fix: string[]): string {
	const stay = !moved
		? /moved since the switch began, not by me/.test(fix.join("\n")) ? `I moved nothing: HEAD is on ${where}, where you put it.` : `Nothing moved: you're still on ${isHeroMode(from) ? "the hero" : from ?? where}.`
		: back
			? `The checkout had moved; I switched it back to ${back}, so you're still on ${isHeroMode(from) ? "the hero" : from ?? back} and the app stays there.`
			: f.code === "taken-over"
				? `Another switch took over; I left the checkout to it: HEAD is on ${where}.`
				: `The checkout moved and I couldn't switch it back: HEAD is on ${where}. I haven't marked the switch done.`;
	const parts = [`I couldn't prepare your environment for ${label(to)}: ${f.message}.`, stay];
	if (did.length) parts.push(`What I did before it failed${moved && back ? " (then undid the switch)" : ""}:\n${bullets(did)}`);
	if (fix.length) parts.push(`What you can do:\n${bullets(fix)}`);
	else parts.push("Fix that, then pick the effort again.");
	return parts.join("\n\n");
}

// ---- what a switch couldn't write, and switches whose rpc died

/** Where a switch logs what it couldn't write (a note, the session's outcome): katy:status lists the last day's. */
export const switchIssuesFile = (main: string) => join(main, ".nosedive", "local", "katy", "switch-issues.jsonl");
export type SwitchIssue = { at: string; thread?: string; to: string; what: string; error: string };

/** Logs what a switch couldn't write, for the next katy:status (and on stderr). Never throws. */
export function logSwitchIssue(main: string, issue: Omit<SwitchIssue, "at">): void {
	const line = { at: new Date().toISOString(), ...issue };
	try {
		mkdirSync(dirname(switchIssuesFile(main)), { recursive: true });
		appendFileSync(switchIssuesFile(main), `${JSON.stringify(line)}\n`);
	} catch {}
	try {
		if (!process.stderr.listenerCount("error")) process.stderr.on("error", () => undefined); // an app that's gone (EPIPE)
		process.stderr.write(`katy: the switch to ${issue.to} couldn't write ${issue.what}: ${issue.error}\n`);
	} catch {}
}

/** How long katy:status lists a switch issue. */
export const SWITCH_ISSUE_DAYS = 1;

/**
 * The switch issues logged in the last day, newest last (at most 20): read, never consumed, so a status any process
 * asks for (a subagent's) leaves them for katy's session. The log keeps only the last day's.
 */
export function readSwitchIssues(main: string): SwitchIssue[] {
	const file = switchIssuesFile(main);
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		return [];
	}
	const since = Date.now() - SWITCH_ISSUE_DAYS * 86_400_000;
	const all = text.split("\n").filter(Boolean).flatMap((l) => {
		try {
			return [JSON.parse(l) as SwitchIssue];
		} catch {
			return [];
		}
	});
	const recent = all.filter((i) => Date.parse(i.at) >= since);
	if (recent.length < all.length) {
		try {
			const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}`;
			writeFileSync(tmp, recent.map((i) => `${JSON.stringify(i)}\n`).join(""));
			renameSync(tmp, file);
		} catch {}
	}
	return recent.slice(-20);
}

/**
 * A switch whose process died mid-way (its record's pid gone: katy:rpc killed, brij stopped it, a crash): says so in its
 * thread and to katy's session, switches the checkout back (never forced) when it moved and the marker never followed,
 * and removes the record. Answers what it found, or null when there was nothing to reap.
 */
export async function reapSwitch(hero: Hero, channel: KatyChannel, opts: { act?: boolean } = {}): Promise<{ to: string; thread?: string; head: string; back: boolean; since?: string } | null> {
	const file = switchingFile(hero.dir);
	let rec: Switching;
	try {
		rec = JSON.parse(readFileSync(file, "utf8")) as Switching;
	} catch {
		return null;
	}
	if (readSwitching(hero.dir) || typeof rec?.to !== "string") return null;
	// A save's brain migration that died under the lock: no switch, nothing to say or undo; the next taker clears it as stale.
	if (rec.to === BRAIN_MIGRATION) return null;
	// Only report (katy:status): reaping writes in the conversation and may move HEAD, so only a guarded path does it.
	if (opts.act === false) return { to: rec.to, ...(rec.thread ? { thread: rec.thread } : {}), head: await whereHead(hero.dir), back: false, since: rec.since };
	// Take it, so only one reaper speaks: moved aside, and only if what moved is the record read above.
	const aside = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.reap`;
	try {
		renameSync(file, aside);
	} catch {
		return null;
	}
	let same = false;
	try {
		const moved = JSON.parse(readFileSync(aside, "utf8")) as Switching;
		same = moved.pid === rec.pid && moved.since === rec.since;
	} catch {}
	if (!same) {
		// Someone took the lock between the read and the move: put their record back.
		try {
			linkSync(aside, file);
		} catch {}
		rmSync(aside, { force: true });
		return null;
	}
	// Undo under the lock (taken while the dead record is still aside), so no new switch moves HEAD or the brain meanwhile.
	let lock: ReturnType<typeof takeSwitching>;
	try {
		lock = takeSwitching(hero.dir, rec.to, {});
	} catch {
		// A new switch got in first: the dead one's thread is still told, nothing else is touched.
		logSwitchIssue(hero.dir, { ...(rec.thread ? { thread: rec.thread } : {}), to: rec.to, what: "the stopped switch's note (a new switch began first)", error: "katy:rpc ended mid-switch" });
		rmSync(aside, { force: true });
		return null;
	}
	rmSync(aside, { force: true });
	try {
		return await reap(hero, channel, rec);
	} finally {
		lock.release();
	}
}

async function reap(hero: Hero, channel: KatyChannel, rec: Switching): Promise<{ to: string; thread?: string; head: string; back: boolean }> {
	const main = hero.dir;
	const marker = readMarker(main);
	const marked = !!marker && marker.at >= rec.since;
	const head = await headBranch(main);
	let back = false;
	let line: string;
	if (marked) line = `The switch had finished (the effort marker says ${marker!.effort ?? HERO_MODE}); only its last word was lost. HEAD is on ${await whereHead(main)}.`;
	else if (rec.fromBranch !== undefined && head !== rec.fromBranch && (rec.fromBranch || rec.fromHead)) {
		// Back only from where the dead switch was going, and only soon after: HEAD anywhere else (or a record from long
		// ago) is the pilot's own doing since, never undone.
		const efforts = await readEfforts({ main, pilot: "" }).catch(() => []);
		const e = efforts.find((x) => x.name === rec.to);
		const target = isHeroMode(rec.to) ? await trunkOf(main) : e ? await localBranchOf(main, e) : null;
		const recent = Date.now() - Date.parse(rec.since) < SWITCH_MAX_MS;
		const blocked = !target || head !== target ? `HEAD is on ${await whereHead(main)}, not the switch's \`${target ?? rec.to}\`: moved since, so I leave it` : !recent ? `the switch began at ${rec.since}, too long ago to undo` : await canMove(main);
		const r = blocked ? null : rec.fromBranch ? await git(main, ["switch", "-q", rec.fromBranch]) : await git(main, ["switch", "-q", "--detach", rec.fromHead!]);
		back = r?.code === 0;
		const toRef = brainRef(rec.to, efforts);
		const fromRef = brainRef(rec.fromEffort ?? HERO_MODE, efforts);
		const marked = currentBrainEffort(hero);
		if (back && marked !== null && brainRef(marked, efforts).key === toRef.key && toRef.key !== fromRef.key) await switchBrain(hero, toRef, fromRef, { link: false }).catch(() => undefined);
		line = back
			? `The checkout had moved; I switched it back to ${rec.fromBranch ? `\`${rec.fromBranch}\`` : `the detached ${rec.fromHead!.slice(0, 7)}`}, where it started.`
			: `I didn't switch the checkout back (${blocked ?? (r ? why(r) : "?")}): HEAD is on ${await whereHead(main)}.`;
	} else line = `Nothing had moved: HEAD is on ${await whereHead(main)}.`;
	const text = `I stopped before the switch to ${isHeroMode(rec.to) ? "the hero" : `the ${rec.to} effort`} finished: katy:rpc ended mid-switch (brij stopped, or the process was killed). ${line} Ask again when you're ready.`;
	if (rec.thread) {
		try {
			await channel.note(text, rec.thread);
			await channel.effortOutcome(rec.thread, { to: rec.to, from: rec.fromEffort ?? "", branch: (await headBranch(main)) ?? "", state: marked ? "ready" : "failed", error: marked ? "" : "katy:rpc ended mid-switch", code: marked ? "" : "stopped", worktrees: "" });
		} catch (error) {
			logSwitchIssue(main, { thread: rec.thread, to: rec.to, what: "the stopped switch's note", error: (error as Error).message });
		}
	} else logSwitchIssue(main, { to: rec.to, what: "a stopped switch's note (it had no thread yet)", error: text });
	return { to: rec.to, ...(rec.thread ? { thread: rec.thread } : {}), head: await whereHead(main), back };
}
