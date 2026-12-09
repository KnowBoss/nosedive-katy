import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { KatyError } from "./channel.ts";
import { canMove, type Effort, type EffortOpts, effortName, localBranchOf, modeOf, readEfforts, switchEffort, writeMarker } from "./efforts.ts";
import { branchOfRef, git, headBranch, out1, parseWorktreeList, recordTargets, trunkOf, why } from "./gitx.ts";
import type { Hero } from "./hero.ts";
import { currentBrainEffort, switchBrain } from "./live-state.ts";
import { pilotByGitEmail } from "./state.ts";

// The effort switchover (goal katy-effort-switchover, Dan Stace, 2026-12-09: "the effort switcher should send a request
// to katy and start the switchover in a new thread, telling the pilot to please stand by while their environment is
// prepared"; "then [katy] will set up the pilot's git environment and update the ui to reflect the new state after it's
// done"; "this should include stuff like ensuring nosedive.hero is set in git config"). A script, no session: only a
// dirty tree needs judgment, and the script never settles one itself (it fails, listing the files; katy's session asks).
// Ported from team-nosedive's `bridge --effort` (capes/bridge, effort.bridge 01a25154, frozen 2026-12-09): its refusals,
// the local branch made from origin, the split record target, the context swapped per effort and the state saved; the
// marker now moves last, so the `effort` event (and the app) follows only once the environment is ready.

/** The git config key naming the hero a checkout belongs to: its id, in the main checkout's repo config (worktrees share it). */
export const HERO_KEY = "nosedive.hero";

export type SwitchPlan = { o: EffortOpts; to: string; effort: Effort | null; from: string | null };

/**
 * Checks a switch before anything is written: `to` is `main` or an effort root of this pilot's. Throws a KatyError
 * (`invalid`, `missing`, `refused`) naming why.
 */
export async function planSwitch(o: EffortOpts, to: string): Promise<SwitchPlan> {
	const name = to.trim();
	if (name !== "main") {
		const bad = effortName(name);
		if (bad) throw new KatyError(bad, 400, "invalid");
	}
	const efforts = await readEfforts(o);
	const effort = name === "main" ? null : (efforts.find((e) => e.name === name) ?? null);
	if (name !== "main" && !effort) throw new KatyError(`There is no effort named ${name} (katy:efforts lists them).`, 404, "missing");
	if (effort && effort.pilot !== o.pilot) throw new KatyError(`${name} is ${effort.pilot}'s this week, not ${o.pilot}'s (a handover changes the effort's pilot).`, 409, "refused");
	const mode = await modeOf(o, efforts);
	return { o, to: name, effort, from: mode.mode === "effort" ? mode.effort.name : mode.mode === "main" ? "main" : null };
}

export type Worktree = { path: string; branch: string; context: string | null };
export type Outcome = {
	state: "ready" | "failed";
	to: string;
	from: string | null;
	branch?: string;
	heroPr?: number | null;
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

const label = (to: string) => (to === "main" ? "main (main mode: no effort and no PR in context)" : `the ${to} effort`);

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
	return r.stdout.split("\n").filter(Boolean).map((l) => l.slice(3)).slice(0, 20);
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

/** The hero's worktrees that record to `branch` on origin (an effort's), each with its CONTEXT.md's first line. */
async function worktreesOf(main: string, branch: string): Promise<Worktree[]> {
	const targets = await recordTargets(main);
	const list = parseWorktreeList((await git(main, ["worktree", "list", "--porcelain"])).stdout);
	const out: Worktree[] = [];
	for (const w of list) {
		if (!w.branch || resolve(w.path) === resolve(main) || w.prunable) continue;
		if (branchOfRef(targets.get(w.branch)) !== branch) continue;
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
	/** The incoming effort's BRAIN.md from the pilot's state, when this machine has no copy. */
	incoming?: (effort: string) => Promise<string | null>;
	/** The remote (origin unless a test names one). */
	remote?: string;
};

/**
 * Prepares the pilot's git environment for `plan.to`, in order: `nosedive.hero` (set before anything moves), can the
 * checkout move (never stashing, resetting or forcing), fetch, the switch (fast-forwarding a branch strictly behind), the checks, the brain and the
 * state, the effort's worktrees, and last the marker. Never throws: the outcome says what failed.
 */
export async function prepareSwitch(hero: Hero, plan: SwitchPlan, opts: PrepareOptions = {}): Promise<Outcome> {
	const { o, to, effort, from } = plan;
	const main = o.main;
	const remote = opts.remote ?? o.remote ?? "origin";
	const did: string[] = [];
	const fix: string[] = [];
	const start: string | null = await headBranch(main);
	let branch: string | null = start;
	let moved = false;
	try {
		// 1. nosedive.hero: a checkout that names another hero is not this one's to move; unset, it is set first.
		const held = await out1(main, ["config", "--local", "--get", HERO_KEY]);
		if (held && held !== hero.id) throw new Failed(`this checkout's git config says it belongs to the hero ${held} (${HERO_KEY}), not ${hero.id}`, "hero-mismatch", [`If ${main} really is this hero's checkout, run \`git -C ${main} config ${HERO_KEY} ${hero.id}\` and ask again.`]);
		// Set before anything moves: a checkout that moved with the config unset would disagree with the marker.
		if (!held) {
			const set = await git(main, ["config", "--local", HERO_KEY, hero.id]);
			if (set.code !== 0 || (await out1(main, ["config", "--local", "--get", HERO_KEY])) !== hero.id) throw new Failed(`couldn't set ${HERO_KEY}${set.code !== 0 ? `: ${why(set)}` : ""}`, "config", [`Check that \`git -C ${main} config ${HERO_KEY} ${hero.id}\` works (a read-only or locked .git/config?), then ask again.`]);
			did.push(`Set \`${HERO_KEY}\` to this hero's id.`);
		}
		// 2. Can it move? Only when it has to.
		const trunk = await trunkOf(main);
		const target = effort ? await localBranchOf(main, effort) : trunk;
		if (!(target && branch === target)) {
			const blocked = await canMove(main);
			if (blocked) {
				const files = /uncommitted/.test(blocked) ? await dirtyFiles(main) : [];
				throw new Failed(blocked.replace(/: commit or stash them first$/, ""), files.length ? "dirty" : "busy", files.length ? [`Uncommitted changes in: ${files.map((f) => `\`${f}\``).join(", ")}.`, "Commit them on their branch (or set them aside yourself), then ask again. Or tell me here how you want them kept: I never stash on my own."] : ["Finish or abort it, then ask again."]);
			}
		}
		// 3. Fetch what the switch needs; offline, it goes on with what is local and says so.
		const fetchBranches = [trunk, ...(effort ? [effort.branch] : [])];
		const fetched = await git(main, ["fetch", "-q", remote, ...fetchBranches.map((b) => `+refs/heads/${b}:refs/remotes/${remote}/${b}`)]);
		if (fetched.code === 0) did.push(`Fetched ${fetchBranches.map((b) => `\`${b}\``).join(" and ")} from ${remote}.`);
		else fix.push(`Couldn't fetch from ${remote} (${why(fetched)}): I used what's local.`);
		if (!(await out1(main, ["symbolic-ref", "-q", `refs/remotes/${remote}/HEAD`]))) {
			const head = await git(main, ["remote", "set-head", remote, "--auto"]);
			if (head.code === 0) did.push(`Set \`${remote}/HEAD\` (katy finds the trunk through it).`);
			else fix.push(`\`${remote}/HEAD\` isn't set and \`git remote set-head ${remote} --auto\` failed (${why(head)}): katy takes \`main\` as the trunk.`);
		}
		// 4. The switch, the marker held back until the end.
		let s;
		try {
			s = await switchEffort(o, to, { mark: false, forward: true, held: true });
		} catch (error) {
			throw new Failed((error as Error).message, "refused");
		}
		branch = s.branch;
		moved = s.switched;
		did.push(s.switched ? `Switched the main checkout to \`${s.branch}\`.` : `The main checkout was already on \`${s.branch}\`.`);
		if (s.forwarded) did.push(`Fast-forwarded \`${s.branch}\` by ${s.forwarded} commit${s.forwarded === 1 ? "" : "s"}.`);
		if (s.diverged) fix.push(`\`${s.branch}\` has ${s.diverged.ahead} commit${s.diverged.ahead === 1 ? "" : "s"} its upstream lacks and is ${s.diverged.behind} behind: I left it as it is; rebase it when you're ready.`);
		// 6. Checked, never changed.
		const email = await out1(main, ["config", "user.email"]);
		if (!(await pilotByGitEmail(hero, {}).catch(() => null))) fix.push(`\`user.email\` (${email ?? "unset"}) names no pilot doc: set it to your pilot doc's \`meta.git-email\` so katy knows you.`);
		const common = await out1(main, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
		const hooks = await out1(main, ["config", "--get", "core.hooksPath"]);
		const wantHooks = common ? join(common, "nosedive-hooks") : null;
		if (!hooks || !wantHooks || resolve(isAbsolute(hooks) ? hooks : join(main, hooks)) !== resolve(wantHooks) || !existsSync(join(wantHooks, "pre-push"))) fix.push("nosedive's pre-push gate isn't installed here (`core.hooksPath`): run `nosedive seed`.");
		if ((await out1(main, ["config", "--bool", "--get", "extensions.worktreeConfig"])) !== "true") fix.push("`extensions.worktreeConfig` is off, so katy's roster can't record who works in which worktree. Katy never turns it on: it changes how git reads every worktree of this repo.");
		// 7. The brain and the state.
		const brainFrom = currentBrainEffort(hero) ?? from ?? "main";
		try {
			const b = await switchBrain(hero, brainFrom, to, { incoming: () => (opts.incoming ? opts.incoming(to) : Promise.resolve(null)) });
			if (b.swapped) did.push(`BRAIN.md is ${to === "main" ? "main mode's" : `${to}'s`} now (${b.source === "new" ? "a fresh one" : b.source === "state" ? "from your state" : "this machine's copy"}); ${brainFrom === "main" ? "main mode's" : `${brainFrom}'s`} is kept.`);
		} catch (error) {
			fix.push(`Couldn't swap BRAIN.md: ${(error as Error).message}.`);
		}
		if (opts.save) {
			const saved = (await opts.save(`switch from ${from ?? "none"} to ${to}`).catch((error: Error) => ({ error: error.message }))) as { pushed?: boolean; error?: string; commit?: string | null };
			if (saved?.error) fix.push(`Your state saved locally only (${saved.error}): the next save carries it.`);
			else did.push("Saved your state (claim, brains and worktree contexts).");
		}
		// 8. The effort as the switched branch has it (the fetch may have brought its PR), and its worktrees, for katy's
		// session to brief and start difits for.
		const now = effort ? ((await readEfforts(o).catch(() => [])).find((e) => e.name === effort.name) ?? effort) : null;
		const worktrees = now ? await worktreesOf(main, now.branch) : [];
		// 9. Last, the marker: the `effort` event, and the app, follow now.
		writeMarker(main, now ? now.name : null, branch);
		const config = await configOf(main, branch);
		return { state: "ready", to, from, branch, heroPr: now?.heroPr ?? null, config, did, fix, worktrees, text: readyText(to, branch, now, config, did, fix, worktrees) };
	} catch (error) {
		const f = error instanceof Failed ? error : new Failed((error as Error).message, "failed");
		// Say where the checkout really is, whatever step threw.
		const head = await headBranch(main).catch(() => branch);
		if (head !== start) [moved, branch] = [true, head];
		const config = await configOf(main, branch).catch(() => ({}));
		return { state: "failed", to, from, ...(branch ? { branch } : {}), error: f.message, code: f.code, config, did, fix: [...f.fix, ...fix], worktrees: [], text: failedText(to, from, f, moved, branch, did, [...f.fix, ...fix]) };
	}
}

const bullets = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n");

function readyText(to: string, branch: string | null, effort: Effort | null, config: Record<string, string | null>, did: string[], fix: string[], worktrees: Worktree[]): string {
	const where = effort ? `**${to}**, on \`${branch}\` (recording to \`${effort.branch}\`${effort.heroPr ? `, PR #${effort.heroPr}` : ", no PR yet"})` : `**main** (main mode, no effort or PR in context), on \`${branch}\``;
	const block = ["```", ...Object.entries(config).map(([k, v]) => `${k} ${v ?? "(unset)"}`), "```"].join("\n");
	const parts = [`Ready: you're on ${where}.`, bullets(did), `The main checkout's git config:\n${block}`];
	if (worktrees.length) parts.push(`This effort's worktrees:\n${bullets(worktrees.map((w) => `\`${w.path}\` (\`${w.branch}\`)${w.context ? `: ${w.context}` : ""}`))}`);
	if (fix.length) parts.push(`Worth fixing:\n${bullets(fix)}`);
	return parts.join("\n\n");
}

function failedText(to: string, from: string | null, f: Failed, moved: boolean, branch: string | null, did: string[], fix: string[]): string {
	const stay = moved ? `The checkout did move to \`${branch}\`, but I haven't marked the switch done, so the app stays on ${from ?? "where it was"}.` : `Nothing moved: you're still on ${from === "main" ? "main" : from ?? `\`${branch ?? "a detached HEAD"}\``}.`;
	const parts = [`I couldn't prepare your environment for ${label(to)}: ${f.message}.`, stay];
	if (did.length) parts.push(`What I did before it failed:\n${bullets(did)}`);
	if (fix.length) parts.push(`What you can do:\n${bullets(fix)}`);
	else parts.push("Fix that, then pick the effort again.");
	return parts.join("\n\n");
}
