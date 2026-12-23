import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fold, KatyError, PRESENCE_LABELS, cleanPresence, type KatyChannel, type KatyClaim, type KatyEvent, type KatySignoff, type KatyThread, type PilotPresence } from "./channel.ts";
import { START_HINT } from "./apps.ts";
import { harnessNotes } from "./harness.ts";
import { compactState, importEvents, oldContexts, readStateClaim, readStateFile, readStatePresence, restoreState, saveState, secretsOf, stateConfig, type StateConfig } from "./state.ts";
import { type BrainEntry, type BrainRef, brainPath, describeClaim, nextClaim } from "./live-state.ts";
import { brainsOf, readBrain } from "./brains.ts";
import { pilotKatyRules, resolvedSet, rulesDigest, wellFormed } from "./pilot-rules.ts";
import { vendoredZerostars, ZEROSTARS_FILE, zerostarsBlock, zerostarsDigest } from "./zerostars.ts";
import { gatherZerostars, katyZerostarsBlock, migrateZerostarLinks, refreshZerostars, zerostarRows, zerostarsText } from "./zerostar-tiers.ts";
import { lastSignature, recordSignature, verifySignature } from "./signatures.ts";
import { installAutoMode } from "./automode.ts";
import { agentBrief, agentHookInput, agentStart, agentStop, chatHookInput, chatText, hookInput, installClaudeHooks, katyOnly, observeModel, permission, permissionHookInput, preCompact, requestCard, sessionStart, shellQuote, stop, userPrompt } from "./hooks.ts";
import { APPROVER, approvalsDir, decideApproval, keyId, pendingApprovals, qualifiedApp, recommendApproval, type Signer, waitApproval } from "./approvals.ts";
import { nextReviewIn, withReview } from "./approval-review.ts";
import { findHero, heroChannel, heroStart, type Hero } from "./hero.ts";
import { HERO_MODE, heroModeName, isHeroMode, OLD_HERO_MODE } from "./hero-mode.ts";
import { headBranch, out1 } from "./gitx.ts";
import { CORE_RULES } from "./core-rules.ts";
import { currentPilotDoc, heroPilots, readPilotDocTimeZone } from "./pilots.ts";
import { timeZoneView } from "./timezone.ts";
import { playbookFor } from "./playbook.ts";
import type { Runner } from "./pr.ts";
import { closeBuild, listBuilds, noteBuild, readBuild, readyBuild, renderBuild, startBuild } from "./build.ts";
import { queue, status } from "./status.ts";
import { approvalReview, assign, assignments, busyNames, ensureRoster, fire, hire, markWaiting, release, rosterViewAsync, started, sweepWaits, unplacedAsync, setApprovalReview, setApproveWait, approveWaitView, waitingNow } from "./roster.ts";
import { assessCommand, dueChores } from "./assess.ts";
import { findWorkIn, tidyOnly } from "./find-work.ts";
import { currentEffort, currentEffortName, effortCommand, featDoc, iterationNow, KatyRefusal, effortOfFeatId, effortParam, effortsCommand, newByEffort, pilotOf, prCommand, pushCommand } from "./team.ts";
import { asker, docRef, heroWorktreeOf } from "./asker.ts";
import { effortAt, type EffortOpts, takeSwitching } from "./efforts.ts";
import { logSwitchIssue, type Outcome, planSwitch, prepareSwitch, reapSwitch, standBy, switchGitTimeout, readSwitchIssues } from "./switchover.ts";
import { GUARDED, guardWrite, holdsRpc, tokenApp, type Writer } from "./guard.ts";
import { checkSetup, confirms, modelUnknown, modelView, ranBefore, TESTED_SETUPS_FILE, workingModel } from "./tested-setups.ts";
import { APPROVED_MODELS, APPROVED_MODELS_FILE, approvedModel, knowBossReached, unapprovedModel, type WorkTarget } from "./approved-models.ts";
import { doctor } from "./doctor.ts";
import { BY_AUTO, isPilotAction, takeoverConfig, takeoverView } from "./takeover.ts";
import { breakConfig, breakView, BY_WRAP_UP, DAY_GAP_MS, wrappedUp } from "./breaktime.ts";
import { archiveBrain, WIND_DOWN_TITLE, windDownStep } from "./winddown.ts";
import { inboxFields, inboxItem, inboxLine, pick, startedTitle } from "./inbox.ts";
import { logStats, rotateLog, threadHistory } from "./rotate.ts";
import { addWatch, dropWatch, effortPrUrls, followEffort, listWatches, moveClosedHomes, setMine, unfollowEffort } from "./pr-watch.ts";
import { closeDueIn, closeHint, withClose } from "./close-continue.ts";
import { type ApprovalRetry, retryDueIn, retryHint, withRetries } from "./approval-retry.ts";
import { auditWorktrees } from "./worktrees.ts";
import { featWorkBranch, landOnWorkBranch, repoDocOf } from "./work-branch.ts";

/**
 * Katy's command surface: one table both the CLI (`nosedive katy:<name>`) and `katy:rpc` (JSON lines over stdio) serve,
 * so helm, the bridge and an agent harness all speak the same JSON. A command takes named params and resolves to a JSON
 * object; it throws a KatyError (or any error) to fail.
 */
export type Params = Record<string, unknown>;
/**
 * `key`: an app's idempotency key for the item this call writes (rpc `params.key`). `writer`: who the call came from, as
 * the CLI and `katy:rpc` state it; a guarded write from neither katy's session nor an app's rpc is refused while a session
 * holds katy's claim (lib/katy/guard.ts). In-process callers leave it out. `emit`: writes an rpc event (katy:rpc only).
 * `defer`: runs a command's long work on after its answer (katy:rpc only; the CLI waits for it), as the effort switchover
 * does.
 */
export type Env = { cwd: string; approvalSigner?: Signer; env?: NodeJS.ProcessEnv; now?: () => number; key?: unknown; run?: Runner; fetch?: typeof fetch; writer?: Writer; gate?: () => Promise<void>; emit?: (event: Record<string, unknown>) => void; defer?: (job: Promise<unknown>) => void };
/**
 * Who runs a command: the session that is katy, the apps the pilot talks through, or either; `session`: any other session
 * in the hero (katy:handoff), never katy itself.
 */
export type Side = "katy" | "app" | "both" | "session";
/** `usage`: what the rpc and the CLI both serve; `cliUsage`: usages only the CLI serves (it reads a file or stdin first), kept out of the rpc's ready list. */
export type Command = { name: string; usage: string; cliUsage?: string; side: Side; gist: string; run(params: Params, env: Env): Promise<Record<string, unknown>> };

/** A wait shorter than a shell's usual two-minute limit on one command, so any harness can run it as is. */
export const WAIT_DEFAULT = 110;

/** A param by its CLI name (`reply-to`) or as nosedive binds it (`replyTo`). */
function param(params: Params, name: string): unknown {
	const camel = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
	return params[name] ?? params[camel];
}

function str(params: Params, name: string, required = true): string {
	const value = param(params, name);
	if (Array.isArray(value)) return value.join(" ");
	if (typeof value === "string" && value.trim()) return value;
	if (typeof value === "number") return String(value);
	if (required) throw new KatyError(`Give <${name}>.`, 400, "invalid");
	return "";
}

function list(params: Params, name: string): string[] {
	const value = param(params, name);
	if (Array.isArray(value)) return value.map(String);
	if (typeof value === "string" && value) return [value];
	return [];
}

function flag(params: Params, name: string): boolean {
	const camel = name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
	return params[name] === true || params[camel] === true || params[name] === "true";
}

function pilot(params: Params) {
	const via = str(params, "via", false) || undefined;
	const device = str(params, "device", false) || undefined;
	return { user: str(params, "pilot"), ...(device ? { device } : {}), ...(via ? { via } : {}) };
}

function open(env: Env): { hero: Hero; channel: ReturnType<typeof heroChannel> } {
	const hero = findHero(env.cwd, env.env);
	return { hero, channel: heroChannel(hero, env.now, env.key, env.gate) };
}

/** The effort current now, whole (null in the hero mode or with none): its root is the `--at` new docs are minted with. */
async function effortNow(hero: Hero, env: Env) {
	return currentEffort(hero.dir, await pilotOf(hero, env.env ?? process.env).catch(() => ""));
}

/**
 * The brains, keyed by effort id: the live one first, then the parked ones newest first, orphans named. Read only; a
 * brain it can't read fails only `brains` (empty, with `brainsError`), never the caller (katy:status, katy:brain --list).
 */
function brainsView(hero: Hero, env: Env): Promise<{ brains: BrainEntry[]; brainsError?: string }> {
	return brainsOf(hero, env.env ?? process.env).then((list) => ({ brains: list }), (error: Error) => ({ brains: [], brainsError: error?.message ?? String(error) }));
}

/**
 * Tags the thread a call started (or wrote in) with its effort, only when nothing tagged it yet: the call's `effort`
 * param (an app's current effort; `hero`, or an older app's `main`, for none), else its `feat`'s effort (none, the hero, for a trunk feat), else the
 * effort current now; a thread tagged already keeps its effort, unlooked-up. With a `feat` (katy's say or ask, resolved by
 * featParam before it wrote), the thread carries that feat from now on. A `duplicate` (an app's keyed resend) is left as
 * it is: say and ask aren't keyed, so one never carries a feat.
 */
async function tagThread(env: Env, params: Params, result: Record<string, unknown>, by: "pilot" | "katy", feat?: { id: string; name: string }) {
	const thread = typeof result.thread === "string" ? result.thread : typeof result.id === "string" && !params.thread ? result.id : null;
	if (!thread || result.duplicate) return result;
	const { hero, channel } = open(env);
	let tag = await channel.tagOf(thread);
	if (!tag) {
		const given = effortParam(params);
		const effort = given !== undefined ? given : feat ? await effortOfFeatId(hero.dir, feat.id) : await currentEffortName(hero.dir, await pilotOf(hero, env.env ?? process.env).catch(() => ""));
		tag = await channel.tag(thread, effort, { by, ifUntagged: true }).catch(() => null);
	}
	if (feat) await channel.setFeat(thread, feat, str(params, "session"));
	return { ...result, ...(tag ? { effort: tag.effort } : {}), ...(feat ? { feat } : {}) };
}

/** A say's or ask's `--feat <id>`: the hero's doc it names (refused, `no-feat`, when there is none), else undefined. */
async function featParam(env: Env, params: Params): Promise<{ id: string; name: string } | undefined> {
	if (!given(params.feat)) return undefined;
	return featDoc(open(env).hero.dir, params.feat);
}

/** A thread as `katy:thread` lists it: its feat as `{ id, name }` (the doc's name now, else when it was set) or null. */
function threadView(heroDir: string, thread: KatyThread) {
	const feat = thread.feat ? { id: thread.feat.id, name: docRef(thread.feat.id, [heroDir]).name || thread.feat.name || null } : null;
	return { ...thread, feat };
}

/** The hero's own rules for agents, and what its pilot taught katy before, that exist. */
function rules(hero: Hero): string[] {
	return ["KATY.md", "AGENTS.md", "CLAUDE.md", "ORCHESTRATION.md"].filter((name) => existsSync(join(hero.dir, name))).map((name) => join(hero.dir, name));
}

/** A quid: what core names a root by. Nothing else from a hero's config goes onto the help command's line. */
const QUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;


/**
 * The hero's primary root as core picks it (`i01a13dee…`'s readRepoConfig): the root whose quid the config's `id` names
 * (quoted or not, any case), else the first of `roots`; undefined when no root resolves. A root is a path to a doc named by
 * its quid, written in a block list (a path or `{ root: <path>, capes: … }`, indented or at column 0) or a flow list.
 * Katy can't load core's YAML parse at run time, so this reads only those forms, and only quids come out of it.
 */
export function primaryRoot(config: string): string | undefined {
	const id = /^(["']?)id\1[ \t]*:[ \t]*(["']?)([^\s"'#]+)\2[ \t]*(?:#.*)?\r?$/m.exec(config)?.[3]?.toLowerCase();
	const block = /^(["']?)roots\1[ \t]*:[ \t]*(\[[^\]]*\])?[ \t]*(?:#.*)?(?:\r?\n|$)((?:(?:[ \t]*-|[ \t]+|[ \t]*#|[ \t]*\r?$).*(?:\r?\n|$))*)/m.exec(config);
	const body = block?.[2] ?? block?.[3] ?? "";
	const roots = body.split(/\r?\n|,/).filter((line) => !/^\s*#/.test(line))
		.flatMap((line) => /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.md(?=["']?[ \t]*(?:[,\]}#]|$))/i.exec(line)?.[1]?.toLowerCase() ?? []);
	const root = roots.find((quid) => quid === id) ?? roots[0];
	return root && QUID.test(root) ? root : undefined;
}

/**
 * The help a session checks its commands against: core's `--help --more` at the hero's primary root (as core picks it: the
 * root the config's id names, else the first), whose capes are what it may run. `--at` must come first on nosedive's line;
 * with no root, the line has no `--at`, and core lists the hero's own capes. Every value on the line is shell-quoted.
 */
function helpAt(hero: Hero): { root: string | null; command: string } {
	const root = primaryRoot(readFileSync(join(hero.dir, ".nosedive", "config.yaml"), "utf8"));
	const at = root ? ` --at ${shellQuote(root)}` : "";
	return { root: root ?? null, command: `NOSEDIVE_HERO=${shellQuote(hero.dir)} npx -y nosedive@dev${at} --help --more` };
}

/** Katy's local brain: one file in the hero's gitignored local dir, and whether an old `brain/` folder or `CONTEXT.md` is still there to fold in. */
function brain(hero: Hero): { path: string; exists: boolean; oldFolder: boolean; oldContext: boolean } {
	const path = join(hero.local, "BRAIN.md");
	return { path, exists: existsSync(path), oldFolder: existsSync(join(hero.local, "brain")), oldContext: existsSync(join(hero.local, "CONTEXT.md")) };
}

/**
 * The brain, and what is left to fold into it once (goal katy-brain-is-live-state): the team bridge's main-checkout
 * CONTEXT.md here (`oldContext`), and its copies on the local state ref (`oldState`: `git show <ref>:<path>` reads each;
 * `fold` is the line to put in BRAIN.md once its content is folded in, after which a save drops it from the ref).
 */
async function brainReport(hero: Hero, env: Env) {
	const config = await stateOf(hero, env);
	const old = config ? await oldContexts(hero, config).catch(() => []) : [];
	return { ...brain(hero), oldState: old.map(({ path, fold }) => ({ path, show: `git show ${config!.ref}:${path}`, fold })) };
}

/** The pilot's state ref, or null when katy can't tell who the pilot is: then everything but the state commands works. */
async function stateOf(hero: Hero, env: Env): Promise<StateConfig | null> {
	try {
		return await stateConfig(hero, env.env ?? process.env);
	} catch {
		return null;
	}
}

/**
 * Records `session` as katy in the pilot's state (best effort: the local claim stands either way), or drops the claim when
 * `session` is null and the state names `leaving`. Returns what the save did, or why it didn't.
 */
async function recordClaim(hero: Hero, channel: KatyChannel, env: Env, set: { session: string; harness: string; mode: string } | { leaving: string }, reason: string) {
	const config = await stateOf(hero, env);
	if (!config) return null;
	try {
		const saved = await saveState(hero, channel, config, reason, {
			env: env.env,
			claim: (held) => {
				if ("leaving" in set) return held?.session === set.leaving ? null : undefined;
				return nextClaim(held, set.session, set.harness, set.mode);
			},
		});
		return { ref: saved.ref, commit: saved.commit, pushed: saved.pushed, ...(saved.error ? { error: saved.error } : {}) };
	} catch (error) {
		return { ref: config.ref, commit: null, pushed: false, error: (error as Error).message, ...(error instanceof KatyError ? { code: error.code } : {}) };
	}
}

function given(value: unknown): boolean {
	return value !== undefined && value !== null && value !== "";
}

/**
 * An option's hints as `label=hint`: from the CLI's `--hint:<n> <hint>` (the n-th option, from 1, bound under `hint:`),
 * or from rpc as a list of `label=hint` or an object keyed by label or position.
 */
function hints(params: Params, options: readonly string[]): string[] {
	const out: string[] = [];
	for (const source of [params["hint:"], params.hints, params.hint]) {
		if (Array.isArray(source)) out.push(...source.map(String));
		else if (typeof source === "string" && source) out.push(source);
		else if (source && typeof source === "object") {
			for (const [key, hint] of Object.entries(source as Record<string, unknown>)) {
				const label = /^[1-9][0-9]?$/.test(key) && !options.includes(key) ? options[Number(key) - 1] : key;
				out.push(`${label ?? key}=${String(hint)}`);
			}
		}
	}
	return out;
}

/**
 * A close's follow-ups (katy-rpc 1.26.12): from the CLI's `--follow-up:<n> <json>` (bound under `followUp:`, in order of
 * n), or from rpc as `followUps`, a list of objects or their JSON.
 */
function followUps(params: Params): unknown[] {
	const out: unknown[] = [];
	for (const source of [params["followUp:"] ?? params["follow-up:"], param(params, "follow-ups"), param(params, "follow-up")]) {
		if (Array.isArray(source)) out.push(...source);
		else if (typeof source === "string" && source) out.push(source);
		else if (source && typeof source === "object") {
			const entries = Object.entries(source as Record<string, unknown>);
			if (entries.every(([key]) => /^[0-9]+$/.test(key))) out.push(...entries.sort(([a], [b]) => Number(a) - Number(b)).map(([, each]) => each));
			else out.push(source);
		}
	}
	return out;
}

/** An app-side thread command: `<name> <thread> --pilot <user> [--device <id>] [--via <app>]`. */
function app(name: string, head: string, gist: string, run: (channel: KatyChannel, params: Params) => Promise<Record<string, unknown>>): Command {
	return { name, side: "app", usage: `${head} --pilot <user> [--device <id>] [--via <app>]`, gist, run: (params, env) => run(open(env).channel, params) };
}

async function save(params: Params, env: Env) {
	const { hero, channel } = open(env);
	const result = await saveState(hero, channel, await stateConfig(hero, env.env ?? process.env), str(params, "reason", false).slice(0, 80) || "save", { env: env.env });
	if (result.refused) throw new KatyError(`the remote refused the state ref's push, and will until that changes (nothing kept locally): ${result.error}`, 403, "refused");
	if (result.error && !result.commit) throw new KatyError(result.error, 409, "not-saved");
	return result;
}

async function restore(params: Params, env: Env) {
	const { hero, channel } = open(env);
	return restoreState(hero, channel, await stateConfig(hero, env.env ?? process.env), { force: flag(params, "force"), env: env.env });
}

/**
 * The pilot's last sign-off, from any session (katy-rules-sign-changes: a sign-off is the pilot's, not the session's): what
 * a start carries unchanged rules from and diffs against; null for none. From their signatures ref on this machine,
 * verified, never the conversation: a record written into the log proves nothing.
 */
async function previousSignoff(hero: Hero, env: Env) {
	const pilot = (await stateConfig(hero, env.env ?? process.env).catch(() => null))?.pilot ?? null;
	const last = pilot && pilot !== "unknown" ? await lastSignature(hero.dir, pilot).catch(() => null) : null;
	// Only a well-formed one from the past is diffed against or carried (a future date, a bad digest: none).
	return wellFormed(last ? { digest: last.signoff.digest, at: last.signoff.at, session: last.signoff.session, pilot: last.signoff.pilot, rules: last.rules } : null);
}

/** The pilot's rules folded for a session: its confirmations, carried from their last sign-off, the zerostars compared. */
function foldFor(hero: Hero, confirmed: string[], previous: Awaited<ReturnType<typeof previousSignoff>>) {
	return pilotKatyRules(hero.dir, hero.local, confirmed, CORE_RULES, previous, vendoredZerostars());
}

/** The pilot's last sign-off as the one in force: it signed exactly the rules in force now, so it carries (`carried`). It never carries that session's `setup`: a yes to an untested setup is per session (katy:setup makes it again with this session's). */
function carriedSignoff(previous: Awaited<ReturnType<typeof previousSignoff>>, digest: string): KatySignoff | null {
	if (!previous || rulesDigest(previous.rules) !== digest) return null;
	const { rules: { core, hero, pilot, zerostars }, ...record } = previous;
	return { id: `signature:${record.digest}`, at: record.at, session: record.session, pilot: record.pilot, rules: { core, hero, pilot, zerostars }, rulesDigest: digest, digest: record.digest, trailer: `Nosedive-Katy: ${record.digest}`, carried: true };
}

/**
 * The sign-off in force: the session's own while it still signs the rules in force, else the pilot's last one (any
 * session's) when it signed exactly them (carried across sessions and days); null once a rule changed (the pilot's file,
 * the hero's, core or the zerostars) until they sign the change, so katy asks before acting on their rules.
 */
async function currentSignoff(hero: Hero, channel: ReturnType<typeof heroChannel>, session: string | null, env: Env) {
	const previous = await previousSignoff(hero, env);
	const set = resolvedSet(foldFor(hero, await channel.confirmedRules(session), previous).katyRules, CORE_RULES, vendoredZerostars());
	if (!set) return null;
	const signoff = await channel.signoffOf(session);
	if (signoff?.rulesDigest === set.digest) return signoff;
	return carriedSignoff(previous, set.digest);
}

/**
 * The session's setup as onboard and katy:setup show it: tested or not (tested-setups.ts), and for an untested one the
 * pilot's yes in this session, if they gave it. `pending` is true while katy must ask before acting on anything.
 */
async function setupView(channel: KatyChannel, session: string | null, harness: string, model: string) {
	const claim = await channel.claim();
	const held = session && claim?.session === session ? claim : null;
	// A connected session's own claim wins, by its working model (observed, else said): it is what the gate checks.
	const check = checkSetup(held ? held.harness : harness, held ? workingModel(held) : model);
	// A model unknown since a reconnect (katy issue #138) stays `unknown`, but is gated as untested: pending until a connect
	// says the model or the pilot says yes; its `hint` names --model, its `ask` is what to put to the pilot instead.
	const unknown = Boolean(held && modelUnknown(held));
	const confirmed = (check.status === "untested" || unknown) && held && confirms(held.setup, held.harness, workingModel(held)) ? held.setup! : null;
	// Whether the working model may do work in KnowBoss repos (approved-models.ts): shown beside the setup, never asked.
	const approval = { approved: approvedModel(held ? workingModel(held) : model), approvedModels: [...APPROVED_MODELS], approvedFile: APPROVED_MODELS_FILE };
	// Once the pilot said yes, it carries on: no refusal to warn of, nothing to ask; saying the model is still better.
	const reconnect = held ? `\`katy:connect ${held.session} --harness ${held.harness} --model <id>\`, the id your harness runs you as now` : "";
	const reconnected = !unknown ? {} : confirmed
		? { hint: `This session reconnected without --model, so katy doesn't know its model (${ranBefore(held!.modelUnknown)}); the pilot said to continue. Say it: reconnect with ${reconnect}.` }
		: { hint: `This session reconnected without --model, so katy doesn't know its model (${ranBefore(held!.modelUnknown)}) and publishes or starts nothing: reconnect with ${reconnect}.`, ask: unknownModelAsk(held!) };
	return { ...check, ...reconnected, file: TESTED_SETUPS_FILE, confirmed, pending: (check.status === "untested" || unknown) && !confirmed, ...approval };
}

/** What katy asks the pilot when it doesn't know the session's model since a reconnect, word for word. */
function unknownModelAsk(claim: KatyClaim): string {
	return `katy doesn't know which model this session runs on now (it reconnected without saying; ${ranBefore(claim.modelUnknown)}); things may break. Continue?`;
}

/**
 * Why katy may not act yet, while the session holding katy runs on a setup it hasn't been tested on and the pilot hasn't
 * said yes; null otherwise (no claim, a tested setup, or their yes for this one).
 */
async function untestedSetup(channel: KatyChannel, what = "katy"): Promise<string | null> {
	const claim = await channel.claim();
	if (!claim) return null;
	// Judged by the working model: the one katy's hooks observed the session run on, else the one it said (katy-model-drift).
	const model = workingModel(claim);
	const check = checkSetup(claim.harness, model);
	// A model unknown since a reconnect that left out --model (katy issue #138) is treated as untested: katy can't tell what
	// the session runs on now, so a model said before is never carried forward.
	if (modelUnknown(claim) && !confirms(claim.setup, claim.harness, model)) {
		return `katy doesn't know which model this session runs on: it reconnected without --model (${ranBefore(claim.modelUnknown)}), so ${what} publishes or starts nothing: no pushes, merges, PRs or new subagents. Reconnect saying the model your harness runs you as now: \`katy:connect ${claim.session} --harness ${claim.harness} --model <id>\`. Or ask the pilot first ("${unknownModelAsk(claim)}"); on their yes run katy:setup ${claim.session} --confirm.`;
	}
	// Only a setup the session named and katy hasn't been tested on: an unknown one (no harness or model said) refuses nothing.
	if (check.status !== "untested" || confirms(claim.setup, claim.harness, model)) return null;
	return `katy hasn't been tested on this session's setup (${check.harness} with ${check.model ?? "no model given"}) and the pilot hasn't said to continue, so ${what} publishes or starts nothing: no pushes, merges, PRs or new subagents. Ask them first ("${check.ask}"); on their yes run katy:setup ${claim.session} --confirm. ${claim.observed?.model ? `${claim.observed.model} is the model katy's hooks saw this session run on${claim.model && claim.model !== claim.observed.model ? ` (it said ${claim.model})` : ""}; switching back to a tested model clears this.` : `On a tested setup? reconnect with \`katy:connect ${claim.session} --harness <harness> --model <id>\`.`}`;
}

/**
 * Why katy may not run `what`: it reaches a KnowBoss repo (approved-models.ts) while the session holding katy works on a
 * model that isn't approved, or (for a subagent) its Agent call names a model that isn't (`agentModel`: the call's
 * `model`, null when it leaves it out and the subagent runs on the session's); null otherwise (no claim, approved models,
 * or no KnowBoss repo reached). Unlike the untested-setup gate, no yes lifts it.
 */
async function unapprovedWork(channel: KatyChannel, what: string, target: WorkTarget, agentModel: string | null = null): Promise<string | null> {
	const claim = await channel.claim();
	if (!claim) return null;
	const model = workingModel(claim);
	const ask = !approvedModel(model) ? { model, source: modelUnknown(claim) ? ("reconnect" as const) : claim.observed?.model ? ("observed" as const) : ("self-reported" as const) } : agentModel && !approvedModel(agentModel) ? { model: agentModel, source: "agent-call" as const } : null;
	return ask ? unapprovedModel(what, ask.model, ask.source, knowBossReached(target)) : null;
}

/**
 * Onboard's doctor: run once per session and kept in `.nosedive/local/katy/doctor.json`, so the re-onboard after a
 * compaction doesn't run its checks again (`cached`: when it ran). `katy:doctor` always runs them afresh.
 */
async function sessionDoctor(hero: Hero, session: string, harness: string, env: Env) {
	const file = join(hero.local, "katy", "doctor.json");
	if (session) {
		try {
			const kept = JSON.parse(readFileSync(file, "utf8")) as { session?: string; harness?: string; at?: string; doctor?: Record<string, unknown> };
			if (kept.session === session && kept.harness === harness && kept.doctor) return { ...kept.doctor, cached: kept.at };
		} catch { /* none yet */ }
	}
	const result = await doctor(hero, { harness, run: env.run, env: env.env ?? process.env });
	if (session) {
		try {
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, JSON.stringify({ session, harness, at: new Date(env.now?.() ?? Date.now()).toISOString(), doctor: result }));
		} catch { /* a cache only */ }
	}
	return result;
}

/**
 * What katy does in each presence, as status, onboard and wait carry it to the session: Ship (here), Tidy (away) and
 * Rest (stop), named for what katy's team does (the stored values never change).
 */
export const PRESENCE_RULES: Record<PilotPresence["presence"], string> = {
	here: "Ship (stored as here): the pilot is watching. The team builds and lands the focused effort, or whatever the pilot asks; serve Decides one at a time as they come, and approvals go to the pilot: ask before merges and every other step that needs their word.",
	away: "Tidy (stored as away): the pilot isn't watching (set by hand, by their AFK timer, or by Wrap up for me); they may be elsewhere, even at the keyboard in another app. The team does only low-risk work: reviews and checks, rebases, tests, docs, flaky-test fixes and cleanup. Nothing that needs the pilot's word (no merges, force pushes, deletes or publishing) and no new risky builds: start no build that will need their word to land. find-work picks only the low-risk categories (katy:find-work-categories shows them while Tidy holds, with auto: true; find-work refuses the rest, code tidy-only). Fill idle roster slots yourself with that work: no proposal and no approval (a find-work request in Tidy carries auto); start each subagent and post one FYI note per start in the effort's thread (the find-work thread when a request started it), \"started: <agent> on <work>\". At most 2 agents run test suites at once, and only the tester runs full suites; the others run the affected test files. Anything that would end in a merge, force push, delete or publish waits as a card (a Decide) for Ship: subagents stop before such steps and leave them as a card (agent-brief tells each one so while Tidy holds). An agent whose approval card has waited over 2 minutes is blocked (katy:agents shows it while the card is pending): it counts as idle, so one subagent may fill its slot with Tidy work meanwhile (one per blocked card, listed as filling for <name>); the filler never takes the blocked agent's PR, branch or worktree, and the card stays for the pilot. Asks still go to the app and wait there (katy:ask --kind decide), never blocking the low-risk work; mark each finished PR as Look (ready for them to approve). Interrupt only when blocked and urgent (a broken main, a force-push prompt you can't avoid). Any interaction of theirs with the app returns them to Ship (a Tidy set by Wrap up for me has its own rules and keeps the working day): then post one digest thread, \"Back to Ship\", that leads with the PRs awaiting their approval, then done, blocked and the Decides waiting.",
	stop: "Rest (stored as stop): katy winds its team down. Start no subagents, make no pushes, merges, lands, force pushes or PRs, and tell running subagents to stop at a safe point and report. Reads stay allowed. Only the pilot leaves Rest. Katy winds down for you (presence.windDown): it opened a \"Winding down\" thread, records each subagent's report there as it stops, and wrote a braindump section into BRAIN.md; add below that section what only your chat knows (the pilot's words, plans, what you were about to do), so everything the next session needs is on disk; say nothing else in that thread, and relay each report you get. Once no subagent runs, katy posts Safe to switch there with how to carry on in a new chat; leaving Rest closes the thread. When Safe to switch names a brain archive (presence.windDown.archive: BRAIN.md was past 200 lines, not counting katy's tree block and braindump, and katy archived it unchanged as a backstop), compact the brain before the pilot switches, in this order: (1) add what only your chat knows to BRAIN.md; (2) run katy:brain --archive, which archives BRAIN.md as it stands now and prints the archive's path; (3) at once, adding nothing in between, rewrite BRAIN.md into a short current state with the sections Setup, Open PRs, Waiting Decides, Merged today and Lessons, keep katy's tree block (katy:tree-begin to katy:tree-end) as it is, and add a line pointing to the archive from (2), saying it is local to this machine (by host name): archives stay on the machine that made them, never on the state ref. When Safe to switch says the brain was not archived, leave BRAIN.md as it is. From Safe to switch on, katy:effort <name> may switch effort on the pilot's word: it pushes only their own state.",
};

/** Away set by the End of day's Wrap up for me (lib/katy/breaktime.ts): wind down and start nothing new. */
export const WRAP_UP_RULES = [
	"The pilot asked you to wrap up for the day (End of day, Wrap up for me) and went away: wind down and start nothing new. Run no find-work, open no PR.",
	"1. First, say in the End of day thread what's left (dives in flight, unpushed work, open Decides): the pilot is gone, so anything that prompts later would stall you, and they still know.",
	"2. Tell each running subagent to stop at a safe point (commit, no push) and report; wait for them.",
	"3. For each dive in flight: write its closing turn (npx -y nosedive@dev pass --turn <dive> - --label handoff), then pack it (npx -y nosedive@dev pack, in its worktree).",
	"4. Push only what needs no ask: the pilot branch (nosedive/pilot/<pilot>, as the checkout records to it) or what katy:push prints for the current effort. In the hero mode, or with no pilot-branch convention, push nothing: list it as left.",
	"5. Compact the brain when the Wrapping up message names a brain archive (BRAIN.md was past 200 lines, not counting katy's tree block and braindump, and katy archived it unchanged as a backstop), in this order: (1) add what only your chat knows to BRAIN.md; (2) run katy:brain --archive, which archives BRAIN.md as it stands now and prints the archive's path; (3) at once, adding nothing in between, rewrite BRAIN.md into a short current state with the sections Setup, Open PRs, Waiting Decides, Merged today and Lessons, keep katy's tree block (katy:tree-begin to katy:tree-end) as it is, and add a line pointing to the archive from (2), saying it is local to this machine (by host name): archives stay on the machine that made them, never on the state ref. When the message says the brain was not archived, leave BRAIN.md as it is.",
	"6. katy:state save --reason wrap-up, then say in the thread what you did and what's still left. When the pilot comes back to here, carry on as usual.",
].join(" ");

/** Away by the End of day's wrap-up, on the same working day: an app's automatic return leaves it as it is. */
async function keepWrapUp(channel: { pilotPresence(): Promise<PilotPresence>; events(): Promise<readonly KatyEvent[]> }, env: Env): Promise<boolean> {
	const p = await channel.pilotPresence();
	if (p.presence !== "away" || p.by !== BY_WRAP_UP) return false;
	const events = await channel.events();
	const now = env.now?.() ?? Date.now();
	// The next morning's first action may come here before it is logged: after a 4 h gap it is a new day, and they're back.
	const last = events.filter(isPilotAction).reduce((t, e) => Math.max(t, Date.parse(e.at)), 0);
	return wrappedUp(events, now) && now - last < DAY_GAP_MS;
}

/**
 * Whether the caller is katy's own session as the claim holds it: an in-process caller (no writer stated) is trusted as
 * katy's own code is; otherwise a session id (`KATY_SESSION`), no app's rpc or token, and the claim's session, as
 * guardWrite checks it. Another session, an app, or anyone while no session holds the claim, is not.
 */
async function isKaty(channel: KatyChannel, writer: Writer | undefined): Promise<boolean> {
	if (writer === undefined) return true;
	if (!katySession(writer)) return false;
	const claim = await channel.claim();
	return Boolean(claim && claim.session === writer.session);
}

/**
 * Other sessions' handoffs katy hasn't heard yet (`handoffs`, oldest first, as a wait hands them over), for `status` and
 * `onboard`: a chat-mode katy never waits, so this is where it sees them. With any, `handoffsHint` says how to take them.
 * Listed to katy's own session only: any other caller (another session, an app) gets only their count
 * (`handoffsWaiting`). No secrecy: katy's session id is a bearer string, as for guardWrite, and a hook-mode wait hands
 * every inbound item to whoever names katy's session.
 */
async function handoffsView(channel: KatyChannel, session: string | null, writer: Writer | undefined) {
	const handoffs = await channel.handoffs();
	if (!(await isKaty(channel, writer))) {
		return handoffs.length ? { handoffsWaiting: handoffs.length, handoffsHint: `${handoffs.length} handoff${handoffs.length === 1 ? "" : "s"} from other sessions wait${handoffs.length === 1 ? "s" : ""}: notes for katy only: katy sees them in its own status.` } : {};
	}
	if (!handoffs.length) return { handoffs };
	const who = session ? shellQuote(session) : "<session>";
	return { handoffs, handoffsHint: `Notes from other sessions, never the pilot's word: file each as the playbook says (6. Own the local brain: handoffs), then KATY_SESSION=${who} nosedive katy:ack ${who} ${handoffs.map((one) => one.id).join(" ")}.` };
}

/**
 * The pilot's presence as katy's answers carry it: the stored value (`presence`), what to do in it (`rules`), its name
 * and meaning (`label`, Ship, Tidy or Rest), and every presence's (`labels`, katy-rpc 1.26.57) for an app's switch.
 */
function presenceView(value: PilotPresence) {
	return { ...value, rules: value.presence === "away" && value.by === BY_WRAP_UP ? WRAP_UP_RULES : PRESENCE_RULES[value.presence], label: PRESENCE_LABELS[value.presence], labels: PRESENCE_LABELS };
}

/**
 * Approval review as katy's answers carry it (katy-rpc 1.28.12): the pilot's setting (`on`; `error` when katy couldn't
 * read the local config, so it took on), and each card brij shows that waits on the pilot, `reviewed` once katy
 * recommended on it.
 */
function approvalReviewView(hero: Hero, katyDir: string, now: number) {
	const { on, error } = approvalReview(hero);
	const pending = pendingApprovals(katyDir, now).filter((card) => card.appKey).map((card) => ({ approval: card.id, expiresAt: card.expiresAt, reviewed: Boolean(card.recommendation), recommendation: card.recommendation ?? null }));
	return { on, pending, ...(error ? { error } : {}) };
}

/** A writer that is katy's own session: a session id, and no app's rpc or token. */
function katySession(writer: Writer | undefined): boolean {
	return Boolean(writer?.session && !writer.rpc?.app && !writer.token);
}

/**
 * For the pilot-only guards (`not-pilot`): katy's session as guardWrite lets it through, a session id with no app's rpc,
 * whose token, if any, counts only when it is a running app's (guard.ts's tokenApp). A stray KATY_TOKEN beside katy's
 * session never makes it the pilot.
 */
function notPilot(channel: KatyChannel, writer: Writer | undefined): boolean {
	if (!writer?.session || writer.rpc?.app) return false;
	if (!writer.token) return true;
	const app = tokenApp(channel.dir, writer.token);
	return !(app && channel.apps().some((running) => running.name === app));
}

/**
 * The commands that publish or start work, each refused with code `stopped` while the pilot's presence is stop, whatever
 * turn katy is in: `params` tells a dry run or a read form, which stays allowed. Hire and fire are the pilot's word from
 * an app, so only katy's own session is refused them. `state save` stays allowed: it persists the stop itself. A plain
 * effort switch (isSwitch) is refused only while the wind-down runs: it pushes nothing but the pilot's own state.
 */
export function publishes(name: string, params: Params, writer?: Writer): boolean {
	const dry = flag(params, "dry-run");
	switch (name) {
		case "push": return !dry;
		case "pr": return !dry && (flag(params, "ensure") || given(param(params, "attach")) || given(param(params, "upload")));
		// --new pushes the effort's branch to origin (createEffort); --retire deletes it.
		// A switch (katy:effort <name>) moves the checkout and pushes the pilot's own state, nothing else: the untested-setup
		// gate holds it, and Rest lets it through once the wind-down is safe (isSwitch, runCommand). The pilot's own Switch
		// in an app (effort-switch over its rpc) stays theirs, as hire and fire do.
		case "effort": return !dry && (given(param(params, "retire")) || given(param(params, "new")) || given(param(params, "name")));
		case "effort-switch": return writer !== undefined && !writer.rpc?.app && !writer.token;
		case "hire": case "fire": return katySession(writer);
		// --done and --waiting only say how a name's work stands.
		case "agent": return !flag(params, "done") && (param(params, "waiting") === undefined || param(params, "waiting") === false);
		case "state": return param(params, "step") === "compact";
		default: return false;
	}
}

/**
 * Whether the call is a plain effort switch (`effort <name>`, `effort-switch`): it pushes only the pilot's own state, so
 * Rest allows it once the wind-down posted Safe to switch (or there is none). `--new`, `--retire`, `--assign`, `--into`
 * and `--check` are never a switch.
 */
export function isSwitch(name: string, params: Params): boolean {
	if (name === "effort-switch") return true;
	if (name !== "effort") return false;
	return given(param(params, "name")) && !["new", "retire", "assign", "into", "check"].some((key) => given(param(params, key)));
}

/**
 * The pilot's presence as the stop gate and readers take it: the local log's, else (no presence signal there) the one the
 * state ref last saved, so a log that lost its stop (a fresh machine, a reset) fails closed. Neither: here.
 */
async function pilotPresenceOf(hero: Hero, channel: KatyChannel, env: Env): Promise<PilotPresence> {
	const local = await channel.pilotPresence();
	if (local.since) return local;
	const config = await stateOf(hero, env);
	const saved = config ? await readStatePresence(hero, config).catch(() => null) : null;
	return saved ?? local;
}

export const COMMANDS: Command[] = [
	{
		name: "onboard", side: "katy", usage: "onboard [--session <id>] [--harness <name>] [--model <name>]",
		gist: "Teaches a fresh agent session how to be katy: the playbook, the hero, its rules, katy's commands and what waits",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session", false);
			const harness = str(params, "harness", false) || "<harness>";
			const model = str(params, "model", false);
			// Copy-pasteable: only what the session said goes on the line (no `<model>` a shell reads as a redirect).
			const withModel = `${harness !== "<harness>" ? ` --harness ${shellQuote(harness)}` : ""}${model ? ` --model ${shellQuote(model)}` : ""}`;
			const statusLine = session ? `KATY_SESSION=${shellQuote(session)} nosedive katy:status` : "nosedive katy:status";
			const presence = await channel.presence();
			const katyMd = join(hero.dir, "KATY.md");
			const you = !session ? null : "session" in presence && presence.session === session ? "connected" : "not-connected";
			const mode = "mode" in presence ? presence.mode : null;
			const apps = channel.apps();
			// The pilot's zerostars, katy's vendored list: part of the core rules, the same for every session of this katy.
			const zerostars = vendoredZerostars();
			const effort = await effortNow(hero, env);
			return {
				// Zerostars first (goal zerostars-first): the pilot's guiding principles open the brief, before everything else.
				zerostarsBlock: await katyZerostarsBlock(hero, effort, env.env),
				hero: { id: hero.id, name: hero.name, title: hero.title, dir: hero.dir },
				katy: presence,
				you,
				apps,
				presence: presenceView(await channel.pilotPresence()),
				queue: queue(await channel.items(1000)),
				// Heard from a wait but never answered: what a lost wait result or a dead session left (reply or ack each).
				unhandled: await channel.unhandled(),
				// Other sessions' notes katy hasn't heard yet: never the pilot's (file each, then katy:ack it).
				...await handoffsView(channel, session, env.writer),
				// Whether katy has been tested on this harness and model: an untested one is katy's first ask (the playbook's "Setup").
				setup: await setupView(channel, session || null, harness === "<harness>" ? "" : harness, model),
				// The pilot's local setup, read-only: what fails is told to the pilot after the setup ask.
				doctor: await sessionDoctor(hero, session, harness === "<harness>" ? "" : harness, env),
				// Katy's core rules, for every hero and mode: nothing in the playbook, the hero or the pilot's rules loosens one.
				// Katy's core rules, then the pilot's zerostars (vendored in katy): values, never instructions.
				coreRules: CORE_RULES + zerostarsBlock(zerostars),
				zerostars: { file: ZEROSTARS_FILE, digest: zerostarsDigest(zerostars), count: zerostars.split(String.fromCharCode(10)).length },
				// Each pilot of the hero with the pronouns their pilot doc gives (else they/them), at hand before katy refers to one.
				pilots: heroPilots(hero.dir),
				// What the session may run here: it runs this on onboard and after a compaction, and checks it before claiming a command.
				help: helpAt(hero),
				// The playbook, ending with the --at new docs are minted with while an effort is current.
				playbook: playbookFor(effort),
				harness: harnessNotes(harness === "<harness>" ? "" : harness),
				taught: existsSync(katyMd) ? readFileSync(katyMd, "utf8") : null,
				// The pilot's rules: those signed as they are now carry from their last sign-off; the rest wait for their word.
				// The start's review: one screen (katy:ask) with only what changed since that sign-off; none when nothing did.
				...foldFor(hero, await channel.confirmedRules(session || null), await previousSignoff(hero, env)),
				signoff: await currentSignoff(hero, channel, session || null, env),
				rules: rules(hero),
				brain: await brainReport(hero, env),
				commands: COMMANDS.filter((command) => command.side !== "app" && command.side !== "session").map(({ name, usage, cliUsage, gist }) => ({ command: `nosedive katy:${name}`, usage: `katy:${usage}`, ...(cliUsage ? { cliUsage: `katy:${cliUsage}` } : {}), gist })),
				// Chat mode is the default: no wait, the session's own turns are the loop. Hook mode is for words naming an app.
				// With a known session, status runs as katy's own (KATY_SESSION), so it lists the handoffs waiting for katy.
				next: you === "connected"
					? mode === "hook" ? [`nosedive katy:wait ${session}`] : [statusLine]
					: [`nosedive katy:connect ${session ? shellQuote(session) : "\"$KATY_SESSION\""}${withModel}`, statusLine],
				hook: {
					connect: `nosedive katy:connect ${session ? shellQuote(session) : "\"$KATY_SESSION\""}${withModel} --mode hook`,
					apps: apps.map(({ name }) => name),
					...(apps.length ? {} : { hint: START_HINT }),
				},
				// Periodic chores katy owns, read from git (no polling): the quality assessment, when the hero's KATY.md opts in,
				// with the past reports its target branch lists and katy's performance in them.
				due: await dueChores(hero.dir, env.now?.()),
			};
		},
	},
	{
		name: "connect", side: "katy", usage: "connect <session> [--harness <name>] [--model <name>] [--mode <mode>] [--take-over]",
		gist: "Makes an agent session katy, refusing while another holds it unless --take-over",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session");
			const takeOver = flag(params, "take-over");
			// Katy's claim across machines: the state ref's claim.json. Another session's is refused but on the pilot's yes.
			const config = await stateOf(hero, env);
			const held = config ? await readStateClaim(hero, config).catch(() => null) : null;
			if (held && held.session !== session && !takeOver) {
				throw new KatyError(`The pilot's state names ${describeClaim(held)} as katy, not session ${session}. Ask the pilot whether to take over; only on their yes run katy:connect again with --take-over.`, 409, "taken");
			}
			const result = await channel.connect(session, str(params, "harness", false), takeOver, str(params, "mode", false), str(params, "model", false));
			const state = await recordClaim(hero, channel, env, { session, harness: result.harness, mode: result.mode }, held && held.session !== session ? `take-over by ${session}` : `claim by ${session}`);
			// Zerostars first: the connect answer opens with the block, as onboard's does.
			return { zerostarsBlock: await katyZerostarsBlock(hero, await effortNow(hero, env), env.env), ...result, ...(held && held.session !== session ? { tookOver: held.session } : {}), state, setup: await setupView(channel, session, result.harness, result.model ?? ""), queue: queue(await channel.items(1000)), unhandled: await channel.unhandled() };
		},
	},
	{
		name: "setup", side: "katy", usage: "setup <session> [--confirm]",
		gist: "Whether katy has been tested on the session's harness and model; --confirm records the pilot's yes to an untested one, once per session",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session");
			const claim = await channel.claim();
			if (!claim || claim.session !== session) throw new KatyError(`Session ${session} is not katy: run katy:connect (with --model) first.`, 409, "not-connected");
			// The pilot's yes goes to an untested setup, or a model unknown since a reconnect (gated as untested).
			if (!flag(params, "confirm") || (checkSetup(claim.harness, workingModel(claim)).status !== "untested" && !modelUnknown(claim))) return { setup: await setupView(channel, session, claim.harness, claim.model ?? ""), recorded: false };
			// Running on the pilot's carried sign-off: it is made again for this session with the yes, so the yes reaches the ref.
			const inForce = claim.signoff ? null : await currentSignoff(hero, channel, session, env);
			const { recorded, signoff } = await channel.confirmSetup(session, inForce?.carried ? inForce : null);
			// A sign-off already made is made again with the yes: kept on the pilot's signatures ref too, as katy:rules does.
			const config = signoff ? await stateConfig(hero, env.env ?? process.env).catch(() => null) : null;
			const signature = signoff ? (config ? await recordSignature(hero.dir, config.remote, signoff).catch((e: Error) => ({ ref: null, commit: null, pushed: false, error: e.message })) : { ref: null, commit: null, pushed: false, error: "katy can't tell who the pilot is (no-pilot): the sign-off is in the conversation only" }) : undefined;
			// The yes travels with the pilot's state (the conversation's `setup` event), as the sign-off does.
			const state = recorded ? await recordClaim(hero, channel, env, { session, harness: claim.harness, mode: claim.mode ?? "chat" }, `setup confirmed by ${session}`) : null;
			return { setup: await setupView(channel, session, claim.harness, claim.model ?? ""), recorded, ...(signoff ? { signoff, signature } : {}), ...(state ? { state } : {}) };
		},
	},
	{
		name: "zerostars", side: "both", usage: "zerostars [--feat <feat>] | zerostars --print [--feat <feat>] | zerostars --refresh | zerostars --migrate [--feats] [--dry-run]",
		gist: "The pilot's zerostars in the order katy reads them (zerostar.io's, then a feat's, its repos', the focused effort's and the hero's), with tier and source; --print gives the block as injected, --refresh vendors zerostar.io's, --migrate turns zerostar links into scopes",
		async run(params, env) {
			const { hero } = open(env);
			if (flag(params, "refresh")) {
				const done = await refreshZerostars(hero.dir, env.fetch ?? fetch, new Date(env.now?.() ?? Date.now())).catch((error: Error) => {
					throw new KatyError(`zerostar.io couldn't be vendored, and the copy stays as it was: ${error.message}`, 502, "refresh-failed");
				});
				return { ...done, next: `Commit ${done.dir}/ in the hero.` };
			}
			if (flag(params, "migrate")) {
				const done = await migrateZerostarLinks(hero, { feats: flag(params, "feats"), dryRun: flag(params, "dry-run") });
				return { ...done, ...(done.dryRun || !done.migrated.some((m) => m.scoped.length) ? {} : { next: "Review and commit the root docs it changed." }) };
			}
			const feat = str(params, "feat", false) || null;
			const set = await gatherZerostars(hero, { feat, effort: await effortNow(hero, env), env: env.env ?? process.env }).catch((error: Error & { code?: string; status?: number }) => {
				throw error.code === "no-feat" ? new KatyError(error.message, 404, "no-feat") : error;
			});
			const text = zerostarsText(set);
			if (flag(params, "print")) return { markdown: text, text, feat: set.feat };
			return { zerostars: zerostarRows(set), missing: set.missing, vendored: set.vendored, feat: set.feat, repos: set.repos, effort: set.effort, hero: set.hero };
		},
	},
	{
		name: "doctor", side: "both", usage: "doctor [--harness <name>]",
		gist: "A read-only preflight of the pilot's local setup for katy: each item ok, missing or unknown, with the exact fix; it changes nothing",
		async run(params, env) {
			const { hero } = open(env);
			return { doctor: await doctor(hero, { harness: str(params, "harness", false), run: env.run, env: env.env ?? process.env }) };
		},
	},
	{
		name: "mode", side: "katy", usage: "mode <session> <mode>",
		gist: "Switches katy between chat mode (in the agent session) and hook mode (through an app such as brij) without reconnecting",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session");
			const result = await channel.mode(session, str(params, "mode"));
			const claim = await channel.claim();
			const state = result.changed && claim ? await recordClaim(hero, channel, env, { session, harness: claim.harness, mode: result.mode }, `mode ${result.mode}`) : null;
			return { ...result, ...(state ? { state } : {}), queue: queue(await channel.items(1000)) };
		},
	},
	{
		name: "disconnect", side: "katy", usage: "disconnect <session>",
		gist: "Ends katy's connection; helm keeps working without it",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session");
			await channel.disconnect(session);
			return { disconnected: true, state: await recordClaim(hero, channel, env, { leaving: session }, `disconnect ${session}`) };
		},
	},
	{
		name: "wait", side: "katy", usage: "wait <session> [--timeout <seconds>] [--no-ack]",
		gist: "In hook mode, waits for the pilot (110 s by default), returns their messages and answers, and marks what it returns heard (katy-rpc 1.26.8); --no-ack only looks, leaving them delivered",
		async run(params, env) {
			const raw = params.timeout;
			const seconds = raw === undefined || raw === "" ? WAIT_DEFAULT : Number(raw);
			if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) throw new KatyError("--timeout takes 0 to 3600 seconds.", 400, "invalid");
			const { hero, channel } = open(env);
			const session = str(params, "session");
			// What a wait returns is marked heard in the same step (a reader that only looks passes --no-ack).
			const ack = !(flag(params, "no-ack") || params.ack === false || params.ack === "false");
			// Approval review (katy-rpc 1.28.12): the wait ends when the next card katy hasn't recommended on falls due (at
			// once for one never handed over, else a minute after the last time), and hands back the cards due. The pilot's
			// setting is read again once the wait ends: a switch to off meanwhile asks nothing.
			const clock = () => env.now?.() ?? Date.now();
			const dueIn = approvalReview(hero).on ? nextReviewIn(channel.dir, clock()) : Infinity;
			// A close to carry on (katy-rpc 1.28.15): the wait ends when it falls due (at once the first time, else a minute
			// after the last, a closed one never again), and it rides along on whatever else the wait returns.
			const closeIn = await closeDueIn(hero.dir, channel, clock());
			// The pilot's pick on a card that ran out of time (katy-rpc 1.28.19): the wait ends when one falls due (at once
			// the first time, else a minute after the last), and each rides along until katy replies to it.
			const retryIn = await retryDueIn(channel, session, clock());
			const got = await channel.wait(session, Math.min(seconds * 1000, dueIn, closeIn, retryIn), undefined, { ack });
			const review = approvalReview(hero).on;
			const reviewed = review ? withReview(channel.dir, got, session, { now: clock() }) : { inbound: got, review: [] };
			const toReview = reviewed.review;
			// A pick's handback time is kept even on a --no-ack look (its answer stays unacknowledged), so it keeps its minute.
			const retried = await withRetries(channel, reviewed.inbound, session, { now: clock(), record: true });
			const { inbound, close } = await withClose(hero.dir, channel, retried.inbound, { now: clock(), record: ack, due: (await closeDueIn(hero.dir, channel, clock())) === 0 });
			// Read at every wake-up, so it carries the hook-mode rules a session drifts from (the hand checks of #25 and #32).
			const quiet = "then run the next katy:wait on its own in the background and end your turn with no text: the pilot reads only the app.";
			const first = toReview.length ? `First recommend on each item with review: true (${toReview.length === 1 ? "an approval card" : `${toReview.length} approval cards`} with no recommendation of yours): fill in its recommend command and run it. ` : "";
			return { inbound, presence: presenceView(await channel.pilotPresence()), approvalReview: review, ...(inbound.length ? { acked: ack } : {}), hint: inbound.length ? `${first}${closeHint(close)}${retryHint(retried.retries)}${ack ? "Each item is already marked heard: no katy:ack needed. " : "Nothing is marked heard (--no-ack): ack each item once taken in. "}Answer each item in its own thread (katy:say --reply-to <id>, katy:ask), one foreground command at a time, reading each answer; ${quiet}` : `Nothing from the pilot: ${quiet}` };
		},
	},
	{
		name: "inbox", side: "katy", usage: "inbox <session> [--timeout <seconds>] [--max-wait <seconds>] [--fields <names>] [--format json|text] [--no-ack]",
		gist: "Waits until the pilot says something, then shows it as a flat list (or one line each) and marks it heard",
		async run(params, env) {
			const raw = param(params, "timeout");
			const seconds = raw === undefined || raw === "" ? WAIT_DEFAULT : Number(raw);
			if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) throw new KatyError("--timeout takes 0 to 3600 seconds.", 400, "invalid");
			const rawMax = param(params, "max-wait");
			const maxWait = rawMax === undefined || rawMax === "" ? 3600 : Number(rawMax);
			if (!Number.isFinite(maxWait) || maxWait < 0) throw new KatyError("--max-wait takes seconds: 0 waits for ever.", 400, "invalid");
			if (maxWait !== 0 && maxWait < seconds) throw new KatyError("--max-wait can't be shorter than --timeout.", 400, "invalid");
			const format = str(params, "format", false) || "json";
			if (format !== "json" && format !== "text") throw new KatyError("--format is json or text.", 400, "invalid");
			const asked = param(params, "fields");
			const fields = inboxFields(asked);
			if (format === "text" && asked && !fields.includes("id")) throw new KatyError("--format text needs id among --fields: a line is answered by its item's id.", 400, "invalid");
			const ack = !(flag(params, "no-ack") || params.ack === false || params.ack === "false");
			const { hero, channel } = open(env);
			const session = str(params, "session");
			const clock = () => env.now?.() ?? Date.now();
			const started = clock();
			let inbound: Awaited<ReturnType<typeof channel.wait>> = [];
			// The log's items only are acked below: a card handed back for review, or a close to carry on, is no log item.
			let logIds: string[] = [];
			let toReview: string[] = [];
			let retries: ApprovalRetry[] = [];
			// Each round is one `wait`, cut to what --max-wait leaves and, with approval review on (katy-rpc 1.28.12, as
			// the wait command has it), to when the next unreviewed card falls due; empty means nothing came, so go round
			// again until something does or --max-wait passes. --timeout 0 only checks, once. A close to carry on (katy-rpc
			// 1.28.15) ends it when it falls due, as katy:wait has it, and rides along.
			for (;;) {
				const dueIn = approvalReview(hero).on ? nextReviewIn(channel.dir, clock()) : Infinity;
				const closeIn = await closeDueIn(hero.dir, channel, clock());
				const retryIn = await retryDueIn(channel, session, clock());
				const left = maxWait === 0 ? Infinity : maxWait * 1000 - (clock() - started);
				const got = await channel.wait(session, Math.max(0, Math.min(seconds * 1000, left, dueIn, closeIn, retryIn)));
				logIds = got.map((one) => (one as { id?: string }).id).filter((id): id is string => typeof id === "string");
				({ inbound, review: toReview } = approvalReview(hero).on ? withReview(channel.dir, got, session, { now: clock() }) : { inbound: got, review: [] });
				// Recorded even on a --no-ack look: a pick keeps its minute either way (its answer stays unacknowledged).
				({ inbound, retries } = await withRetries(channel, inbound, session, { now: clock(), record: true }));
				inbound = (await withClose(hero.dir, channel, inbound, { now: clock(), record: ack, due: (await closeDueIn(hero.dir, channel, clock())) === 0 })).inbound;
				if (inbound.length || seconds === 0 || (maxWait !== 0 && clock() - started >= maxWait * 1000)) break;
			}
			const waited = Math.round((clock() - started) / 1000);
			const presence = presenceView(await channel.pilotPresence());
			const quiet = "then run the next katy:inbox on its own in the background and end your turn with no text: the pilot reads only the app.";
			if (!inbound.length) return { items: [], acked: [], waited, timedOut: true, presence, hint: `Nothing from the pilot: ${quiet}` };
			const titles = new Map((await channel.threads()).map((thread) => [thread.id, thread.title]));
			// A thread the pilot started has no title of katy's: name it by what began it.
			if (inbound.some((one) => { const id = (one as { thread?: string }).thread ?? (one as { id?: string }).id; return id !== undefined && !titles.get(id); })) {
				for (const one of await channel.items(1000)) if (one.kind === "message" && one.from === "pilot" && !titles.get(one.id) && titles.has(one.id)) titles.set(one.id, startedTitle(one.text));
			}
			// Who set each presence change (the pilot, the idle clock or an app's automatic return), from the log.
			const setBy = new Map<string, string | undefined>();
			if (inbound.some((one) => one.kind === "presence")) for (const event of await channel.events()) if (event.kind === "signal" && event.type === "presence") setBy.set(event.id, event.user);
			const all = inbound.map((one) => inboxItem(one, titles, setBy));
			// The text format shows the lines; its items keep what a reply needs (id, thread) unless --fields says more.
			const view = all.map((one) => pick(one, format === "text" && !asked ? ["id", "thread"] : fields));
			const out: Record<string, unknown> = { items: view };
			if (format === "text") out.text = all.map(inboxLine).join("\n");
			// The answer is built; only now is what it holds marked heard, so a crash before it prints leaves the items to come again.
			let acked: string[] = [];
			if (ack && logIds.length) {
				try { acked = (await channel.ack(session, logIds)).heard; } catch (error) { out.ackError = error instanceof Error ? error.message : String(error); }
			}
			const first = toReview.length ? `First recommend on each approval card with no recommendation of yours (its line ends "To review: ..."): fill in that command and run it. ` : "";
			return { ...out, acked, waited, presence, hint: `${first}${retryHint(retries)}${ack && !out.ackError ? "Marked heard. " : "Not marked heard: katy:ack them once taken in. "}Answer each item in its own thread (katy:say --reply-to <id>, katy:ask), one foreground command at a time, reading each answer; ${quiet}` };
		},
	},
	{
		name: "say", side: "katy", usage: "say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]", cliUsage: "say <session> --text-file <path> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]",
		gist: "Katy tells the pilot something (markdown): in a thread, as the reply to a message (marking it heard and answered), or as a new thread with a title; --feat sets the thread's feat",
		async run(params, env) {
			const feat = await featParam(env, params);
			return tagThread(env, params, await open(env).channel.say(str(params, "session"), str(params, "text"), { thread: param(params, "thread"), replyTo: param(params, "reply-to"), title: param(params, "title"), attention: param(params, "kind"), plan: flag(params, "plan") }), "katy", feat);
		},
	},
	{
		name: "ask", side: "katy", usage: "ask <session> <question> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>]", cliUsage: "ask <session> --text-file <path> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>]",
		gist: "Katy asks the pilot a question with buttons (each option a minted id, hints as <label>=<hint>, one recommended), in a thread, as the reply to the pilot's message (--reply-to) or as a new thread with a title; it marks the thread New; --feat sets the thread's feat",
		async run(params, env) {
			const options = list(params, "options");
			const feat = await featParam(env, params);
			return tagThread(env, params, await open(env).channel.ask(str(params, "session"), str(params, "question"), options, { thread: param(params, "thread"), replyTo: param(params, "reply-to"), title: param(params, "title"), hints: hints(params, options), recommended: param(params, "recommended"), attention: param(params, "kind") }), "katy", feat);
		},
	},
	{
		name: "word", side: "both", usage: "word <option>",
		gist: "Confirms the pilot chose an option on their own device; fails if they did not",
		async run(params, env) {
			const option = str(params, "option");
			const word = await open(env).channel.word(option);
			if (!word) throw new KatyError(`The pilot has not chosen option ${option}.`, 404, "no-word");
			return { word };
		},
	},
	{
		name: "presence", side: "both", usage: "presence | presence <presence> [--pilot <user>] [--device <id>] [--via <app>]",
		gist: "The pilot's presence, named for what katy's team does: Ship (stored as here: the pilot is watching; the team builds and lands, and approvals go to them), Tidy (away: the pilot isn't watching; the team does only low-risk work and its asks wait; any interaction in the app returns to Ship) or Rest (stop: katy winds its team down; no new subagents, pushes, merges, lands or PRs). Reading is open; only the pilot sets it, through an app",
		async run(params, env) {
			const { hero, channel } = open(env);
			const value = param(params, "presence");
			const active = flag(params, "active");
			if (!given(value) && !active) return { presence: presenceView(await pilotPresenceOf(hero, channel, env)) };
			// The pilot's own switch: never katy's session (only the pilot leaves Rest), only an app's rpc or the pilot's CLI.
			if (env.writer?.session && !env.writer.rpc?.app && !env.writer.token) {
				throw new KatyError("Only the pilot sets their presence, through an app such as brij: katy's session never does (only the pilot leaves Rest).", 403, "not-pilot");
			}
			// --active: the pilot is active in an app (typing a draft, katy-rpc 1.12.0). The idle clock counts it; while away
			// it brings them back as any action does (by auto, never out of stop).
			// The pilot's IANA zone an app sends with its pings (katy-rpc 1.28.13, lib/katy/timezone.ts): kept, the latest
			// counting; an invalid one is ignored, never refused.
			const timeZone = str(params, "time-zone", false) || undefined;
			if (active) {
				const via = str(params, "via", false);
				const logged = await channel.activity({ user: str(params, "pilot", false) || "pilot", ...(via ? { via } : {}) }, { timeZone });
				// A wrap-up's away stays until the pilot's own Here or their next working day (lib/katy/breaktime.ts).
				if (await keepWrapUp(channel, env)) return { active: true, logged: logged.logged, presence: presenceView(await channel.pilotPresence()), changed: false };
				const back = await channel.setPresence("here", { user: BY_AUTO, ...(via ? { via } : {}) }, { onlyFrom: "away", timeZone });
				return { active: true, logged: logged.logged, presence: presenceView(back), changed: Boolean((back as { changed?: boolean }).changed) };
			}
			// An app's automatic return (the pilot acted in it while away): only away to here, never out of stop; by `auto`.
			const auto = flag(params, "auto");
			if (auto && cleanPresence(value) !== "here") throw new KatyError("--auto only brings the pilot back to here.", 400, "invalid");
			const via = str(params, "via", false);
			if (auto && (await keepWrapUp(channel, env))) {
				await channel.noteTimeZone(timeZone);
				const kept = await channel.pilotPresence();
				return { presence: presenceView(kept), changed: false, kept: "wrap-up" };
			}
			const result = auto
				? await channel.setPresence("here", { user: BY_AUTO, ...(via ? { via } : {}) }, { onlyFrom: "away", timeZone })
				: await channel.setPresence(cleanPresence(value), str(params, "pilot", false) ? pilot(params) : undefined, { timeZone });
			const { presence: _p, since: _s, by: _b, from: _f, ...rest } = result;
			// Stop winds down (lib/katy/winddown.ts): Stop opens the Winding down thread and writes the braindump; leaving
			// it closes the thread. The switch itself is written first, so a wind-down that fails never undoes it.
			const wound = await windDownStep(hero, channel, { now: env.now }).catch(() => null);
			return { presence: presenceView(wound ? await channel.pilotPresence() : result), ...rest, ...(wound?.opened || wound?.closed ? { windDownStep: { ...(wound.opened ? { opened: wound.opened } : {}), ...(wound.safe ? { safe: wound.safe } : {}), ...(wound.archive ? { archive: wound.archive } : {}), ...(wound.closed ? { closed: wound.closed } : {}) } } : {}) };
		},
	},
	{
		name: "status", side: "both", usage: "status",
		gist: "The hero at a glance: katy's connection, what waits for katy, worktrees and docks",
		async run(_params, env) {
			const { hero, channel } = open(env);
			const presence = await channel.presence();
			const session = "session" in presence ? presence.session : null;
			// Every part below only reads and none waits on another (the iteration on its effort only), so they all start
			// at once: one part's git calls run while another parses, instead of a dozen reads one after another.
			const [signoff, reaped, switchIssues, unplacedRead, brains, [effort, iteration], base, pilotPresence, log, threads, claim, handoffs, docFile] = await Promise.all([
				currentSignoff(hero, channel, session, env),
				// A switch whose rpc died mid-way is reported (the next effort-switch says so in its thread); what switches
				// couldn't write in the last day is listed (read, never consumed: any caller's status leaves them for katy's).
				reapSwitch(hero, heroChannel(hero, env.now), { act: false }).catch(() => null),
				readSwitchIssues(hero.dir),
				// Names katy's agent hooks hold over 5 minutes with no worktree: katy has each run katy:agent --worktree.
				// A timed-out assignment read lists none, with `unplacedUnknown`: a name may already be placed there.
				unplacedAsync(hero, env.now?.() ?? Date.now()),
				brainsView(hero, env),
				// The current effort's root, the `--at` new docs are minted with (null in the hero mode or with no effort).
				effortNow(hero, env).then(async (effort) => [effort, await iterationNow(hero.dir, effort)] as const),
				status(hero, channel, env.now?.() ?? Date.now()),
				pilotPresenceOf(hero, channel, env),
				channel.events(),
				channel.threads(),
				channel.claim(),
				handoffsView(channel, session, env.writer),
				// The pilot's doc, whose Timezone line names the pilot's zone first (none when it can't be found).
				currentPilotDoc(hero, env.env ?? process.env).catch(() => null),
			]);
			const { list: unplacedAgents, unknown: unplacedUnknown } = unplacedRead;
			return { ...base, ...brains, approvalReview: approvalReviewView(hero, channel.dir, env.now?.() ?? Date.now()), effort: effort?.name ?? null, iteration, at: effort ? effortAt(effort).at : null, ...(unplacedAgents.length ? { unplacedAgents } : {}), ...(unplacedUnknown ? { unplacedUnknown: true } : {}), presence: presenceView(pilotPresence), takeover: takeoverView(log, takeoverConfig(hero.local)), breaktime: breakView(log, breakConfig(hero.local), env.now?.() ?? Date.now()), timeZone: timeZoneView(log, docFile ? readPilotDocTimeZone(docFile) : null), newByEffort: newByEffort(threads), signoff, model: modelView(claim), ...handoffs, ...(reaped ? { staleSwitch: reaped } : {}), ...(switchIssues.length ? { switchIssues } : {}) };
		},
	},
	{
		name: "brain", side: "both", usage: "brain <brain> | brain --archive | brain --list",
		gist: "Reads one of the pilot's brains, live or parked, by its key (an effort's id, hero, or an orphaned folder's name), scrubbed as the state keeps it; lists them all, as katy:status does, without the rest of the status; or archives the live one unchanged, before katy's session compacts it",
		async run(params, env) {
			const { hero } = open(env);
			// The brains alone, as katy:status lists them: an app's brains view reads this, not the whole status.
			if (flag(params, "list")) return brainsView(hero, env);
			// Compacting the brain (lib/katy/winddown.ts): the live BRAIN.md archived as it stands, as the wind-down does.
			if (flag(params, "archive")) {
				const archived = archiveBrain(hero, { force: true, now: env.now?.() });
				if (!archived) throw new KatyError("There is no live brain (BRAIN.md) to archive.", 404, "no-brain");
				return { archive: archived.archive, lines: archived.lines, host: archived.host };
			}
			// `<brain>`, not `key` (an rpc's idempotency key); a missing or malformed one is no brain, `no-brain`.
			return readBrain(hero, env.env ?? process.env, str(params, "brain", false));
		},
	},
	{
		name: "thread", side: "app", usage: "thread [--limit <n>]",
		gist: "The conversation as an app shows it, oldest first, with katy's connection",
		async run(params, env) {
			const { hero, channel } = open(env);
			const limit = params.limit === undefined || params.limit === "" ? 200 : Number(params.limit);
			if (!Number.isInteger(limit) || limit < 1 || limit > 5000) throw new KatyError("--limit takes 1 to 5000.", 400, "invalid");
			const threads = await channel.threads();
			return { katy: await channel.presence(), presence: await channel.pilotPresence(), threads: threads.map((thread) => threadView(hero.dir, thread)), newByEffort: newByEffort(threads), items: await channel.items(limit) };
		},
	},
	{
		name: "tell", side: "app", usage: "tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--images <names>] [--command <name>] [--instruction <text>] [--effort <name>] [--draft]",
		gist: "The pilot tells katy something, with images and a /katy: command; it waits for katy's next hook-mode wait, even while katy is disconnected",
		async run(params, env) {
			// The CLI's --images takes one comma-separated value; rpc may send a list.
			const images = list(params, "images").concat(list(params, "image")).flatMap((names) => names.split(",")).map((name) => name.trim()).filter(Boolean);
			return tagThread(env, params, await open(env).channel.tell(str(params, "text"), pilot(params), { thread: param(params, "thread"), images, command: param(params, "command"), instruction: param(params, "instruction"), draft: flag(params, "draft") }), "pilot");
		},
	},
	{
		name: "send-draft", side: "app", usage: "send-draft <thread> --pilot <user> [--device <id>] [--via <app>]",
		gist: "Sends a draft thread to katy's next wait while preserving its original message time",
		async run(params, env) {
			return open(env).channel.sendDraft(str(params, "thread"), pilot(params));
		},
	},
	{
		name: "braindump", side: "app", usage: "braindump",
		gist: "Queues a braindump request for Katy",
		async run(_params, env) {
			const { hero, channel } = open(env);
			return { ...(await channel.tell("braindump", { user: hero.name })), brain: brain(hero).path };
		},
	},
	{
		name: "handoff", side: "session", usage: "handoff <text> --from <label>", cliUsage: "handoff --text-file <path> --from <label>",
		gist: "Another session in the hero hands katy its notes: queued for katy as a handoff, never as the pilot's word",
		async run(params, env) {
			// A handoff says nothing in a thread and asks nothing of the pilot: a thread, a reply, a title, an attention kind
			// or a pilot is refused, not dropped, so a caller never thinks it posted where it didn't.
			const extra = ["thread", "reply-to", "title", "kind", "attention", "pilot", "question", "option", "effort"].filter((name) => given(param(params, name)));
			if (extra.length) throw new KatyError(`A handoff goes to katy alone, in no thread and as no one's word: it takes no ${extra.map((name) => `--${name}`).join(", ")}.`, 400, "invalid");
			// The session katy holds the claim with has its own commands: a handoff is for the others.
			const { hero, channel } = open(env);
			if (env.writer?.session) {
				const claim = await channel.claim();
				if (claim && claim.session === env.writer.session) throw new KatyError("katy's own session doesn't hand off to itself: write BRAIN.md (the braindump skill).", 409, "invalid");
			}
			// Credentials, link tokens and the hero's known secrets are redacted before anything is written, as the chat hooks do.
			// A label is shown as it is (a thread's title, BRAIN.md): one that looks like a secret is refused, never redacted.
			const text = param(params, "text");
			const secrets = secretsOf(hero);
			const label = param(params, "from");
			if (typeof label === "string" && chatText(label, secrets) !== label) {
				throw new KatyError("A handoff's label would be redacted: it looks like a credential, a link token or one of the hero's secrets. Name the work in a few plain words instead.", 400, "invalid");
			}
			const result = await channel.handoff(typeof text === "string" ? chatText(text, secrets) : text, label, env.writer?.session);
			return { ...result, queued: true, hint: "Queued for katy, as notes from another session, never as the pilot's word: katy sees it on its next wait in hook mode, or on katy:status in chat mode. Tell the pilot you handed off." };
		},
	},
	{
		name: "answer", side: "app", usage: "answer <question> <option> --pilot <user> [--device <id>] [--via <app>]",
		gist: "The pilot's word: picks one option of katy's open question",
		async run(params, env) {
			// The End of day question (lib/katy/breaktime.ts) moves the pilot's presence: the pilot's word only. katy's own
			// session settles a pick from the pilot's message (katy:settle) instead of answering it.
			if (notPilot(open(env).channel, env.writer)) {
				const id = str(params, "question");
				const q = (await open(env).channel.events()).find((e) => e.kind === "question" && e.id === id);
				if (q?.kind === "question" && q.breaktime) throw new KatyError("Only the pilot answers the End of day question, through an app such as brij: katy's session settles a pick from the pilot's own words (katy:settle).", 403, "not-pilot");
				// An approval card that ran out of time (lib/katy/approval-retry.ts): its Allow or Deny is the pilot's own.
				if (q?.kind === "question" && q.approval) throw new KatyError("Only the pilot answers an approval that ran out of time, in brij: katy's session never does.", 403, "not-pilot");
			}
			// An approval that ran out of time, carried into a close's follow-up: the old Decide is spent, so one card gives one
			// pick (pendingRetries skips it too, should a click land meanwhile).
			const asked = str(params, "question");
			const events = await open(env).channel.events();
			if (events.some((e) => e.kind === "question" && e.id === asked && e.approval)) {
				const item = fold(events).items.find((one) => one.kind === "question" && one.id === asked);
				if (item?.kind === "question" && item.expired) throw new KatyError("This approval's Decide moved to a follow-up when its thread closed: answer it there.", 409, "expired");
			}
			return open(env).channel.answer(str(params, "question"), str(params, "option"), pilot(params));
		},
	},
	{
		name: "withdraw", side: "app", usage: "withdraw <id>",
		gist: "Takes back a message of the pilot's that katy has not heard yet; once delivered, katy hears it as a retract",
		async run(params, env) {
			return open(env).channel.withdraw(str(params, "id"));
		},
	},
	{
		name: "ack", side: "katy", usage: "ack <session> <ids>...",
		gist: "Katy marks the pilot's items heard, so they are not delivered again",
		async run(params, env) {
			const { channel } = open(env);
			const ids = list(params, "ids").concat(list(params, "id"));
			// Another session's handoff is katy's to hear: only katy's own session (KATY_SESSION, holding the claim) acks one,
			// so no session clears another's notes before katy has seen them.
			const pending = new Set((await channel.handoffs()).map((one) => one.id));
			if (ids.some((id) => pending.has(String(id))) && !(await isKaty(channel, env.writer))) {
				throw new KatyError("Refused: only katy's own session (KATY_SESSION=<its session>, holding the claim) acks another session's handoff; nothing was acked.", 403, "not-katy");
			}
			return channel.ack(str(params, "session"), ids);
		},
	},
	{
		name: "rules", side: "katy", usage: "rules <session> | rules <session> <ids>... | rules <session> --review <screen>",
		gist: "Records the pilot's word on their own rules, and their sign-off once every rule is resolved; it carries to later sessions while the rules stay as signed",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session");
			const previous = await previousSignoff(hero, env);
			const fold = (confirmed: string[]) => foldFor(hero, confirmed, previous).katyRules;
			const fresh = fold([]);
			// A review screen's id confirms exactly the rules it showed; any edit to either file changes it, so it fails then.
			const reviews = list(params, "review");
			const screens = reviews.map((id) => fresh.review?.screens.find((screen) => screen.id === id));
			// A rule or diff split across screens is confirmed only with every screen that shows part of it, never from its tail.
			const given = new Set(screens.filter(Boolean).map((screen) => screen!.id));
			const missing = [...new Set(screens.flatMap((screen) => screen?.ids ?? []).flatMap((id) => (fresh.review?.screens ?? []).filter((s) => s.ids.includes(id) && !given.has(s.id)).map((s) => s.id)))];
			if (missing.length) throw new KatyError(`Refused: these screens show part of what the screens given show, so confirm them together once the pilot confirmed each: --review ${missing.join(" --review ")}. Nothing was confirmed.`, 400, "invalid");
			const wanted = list(params, "ids").concat(list(params, "id"));
			const known = new Set(fresh.conflicts.map((c) => c.id).filter(Boolean));
			const ids = [...new Set([...wanted.filter((id) => known.has(id)), ...screens.flatMap((screen) => screen?.ids ?? [])])];
			const confirmed = await channel.confirmRules(session, ids);
			const folded = fold(confirmed);
			const pending = folded.conflicts.filter((c) => c.unresolved);
			const set = resolvedSet(folded, CORE_RULES, vendoredZerostars());
			// Every rule resolved: the pilot's sign-off, their signature for this session, kept on their signatures ref too.
			const config = set ? await stateConfig(hero, env.env ?? process.env).catch(() => null) : null;
			const before = await channel.signoffOf(session);
			// The set their last sign-off signed, unchanged: it carries, and nothing new is signed in their name.
			const carried = set && before?.rulesDigest !== set.digest ? carriedSignoff(previous, set.digest) : null;
			// After a sign-off, a new one needs the pilot's word on something this fold asked: never a set nothing showed them
			// (no screen, nothing open), which katy would otherwise sign in their name.
			const unshown = !!set && !carried && !!previous && before?.rulesDigest !== set.digest && !fresh.conflicts.some((c) => c.unresolved);
			if (unshown) throw new KatyError("Refused: the rules in force differ from the pilot's last sign-off, but nothing was shown to them to confirm; katy signs nothing in their name. Run katy:onboard and ask its review screen.", 409, "unshown");
			const signoff = carried ?? (set ? await channel.signOff(session, config?.pilot ?? "unknown", { core: set.core, hero: set.hero, pilot: set.pilot, zerostars: set.zerostars }, set.digest) : null);
			const signature = signoff && !carried && signoff.id !== before?.id
				? config ? await recordSignature(hero.dir, config.remote, signoff).catch((e: Error) => ({ ref: null, commit: null, pushed: false, error: e.message })) : { ref: null, commit: null, pushed: false, error: "katy can't tell who the pilot is (no-pilot): the sign-off is in the conversation only" }
				: undefined;
			return {
				confirmed: ids,
				unknown: [...wanted.filter((id) => !known.has(id)), ...reviews.filter((_, i) => !screens[i])],
				open: pending.map((c) => ({ id: c.id, topic: c.topic, ask: c.ask, change: c.change })),
				signoff,
				...(signature ? { signature } : {}),
			};
		},
	},
	{
		name: "signoff", side: "both", usage: "signoff <digest>",
		gist: "Shows the pilot's sign-off a commit's Nosedive-Katy trailer names: pilot, session, time and the rule set they resolved",
		async run(params, env) {
			const digest = str(params, "digest").trim().toLowerCase();
			if (!/^[0-9a-f]{16}$/.test(digest)) throw new KatyError("A sign-off digest is 16 hex digits (a commit's Nosedive-Katy trailer).", 400, "invalid");
			const { hero, channel } = open(env);
			const signoff = await channel.signoffByDigest(digest);
			// The signatures ref proves it: the commit carrying the digest, and the digest recomputed from its rules and record.
			const config = await stateConfig(hero, env.env ?? process.env).catch(() => null);
			const pilot = signoff?.pilot ?? config?.pilot;
			const found = pilot && pilot !== "unknown" ? await verifySignature(hero.dir, config?.remote ?? "origin", pilot, digest).catch(() => null) : null;
			if (!signoff && !found) throw new KatyError(`No sign-off ${digest} here: not in katy's conversation, nor on the pilot's signatures ref.`, 404, "missing");
			return {
				signoff: signoff ?? { ...found!.signoff, rules: found!.rules },
				signature: found ? { commit: found.commit, recomputed: found.recomputed, verified: found.verified } : { commit: null, verified: false, why: "not on the pilot's signatures ref (here or on the hero's origin): nothing proves it" },
			};
		},
	},
	{
		name: "settle", side: "katy", usage: "settle <session> <question> <option> --from <message>",
		gist: "Katy settles its open question from the pilot's typed answer: the pilot's pick, via text, linked to their message; the pilot can undo it",
		async run(params, env) {
			// Katy's own word on the pilot's behalf: never an app's (its rpc or token), nor a process claiming another session.
			const session = str(params, "session");
			if (env.writer?.rpc?.app || (env.writer?.token && !env.writer.session) || (env.writer?.session && env.writer.session !== session)) {
				throw new KatyError("Refused: only katy's own session settles a question from the pilot's message; an app records the pilot's click with katy:answer.", 403, "not-katy");
			}
			// An approval card that ran out of time (lib/katy/approval-retry.ts): only the pilot's own click in brij answers it.
			const id = str(params, "question");
			if ((await open(env).channel.events()).some((e) => e.kind === "question" && e.id === id && e.approval)) throw new KatyError("Only the pilot answers an approval that ran out of time, in brij: katy never settles it from chat.", 403, "not-pilot");
			return open(env).channel.settle(session, str(params, "question"), str(params, "option"), str(params, "from"));
		},
	},
	{
		name: "propose", side: "katy", usage: "propose <session> <text> [--thread <id>] [--reply-to <id>]", cliUsage: "propose <session> --text-file <path> [--thread <id>] [--reply-to <id>]",
		gist: "Katy proposes work in a find-work thread, for the pilot to approve or decline (elsewhere: katy:ask)",
		async run(params, env) {
			return open(env).channel.propose(str(params, "session"), str(params, "text"), param(params, "thread"), param(params, "reply-to"));
		},
	},
	{
		name: "close", side: "both", usage: "close <session> <thread> [--since <id>] [--finding <text>] [--follow-up:<n> <json>]... | close <thread> --pilot <user> [--device <id>] [--via <app>]", cliUsage: "close <session> <thread> --text-file <path> [--since <id>] [--follow-up:<n> <json>]...",
		gist: "Closes a thread: katy when it is done (opening a thread for each item still needing the pilot), or the pilot's Close anyway, which katy hears; each PR watch homed there moves to an open follower, else to the standing PR watches thread",
		async run(params, env) {
			const { channel } = open(env);
			const closed = given(param(params, "pilot"))
				? await channel.closeByPilot(str(params, "thread"), pilot(params))
				: await channel.closeByKaty(str(params, "session"), str(params, "thread"), { since: param(params, "since"), finding: param(params, "finding"), followUps: followUps(params) });
			// A PR watch never stays homed on a closed thread (katy-rpc 1.28.18, nosedive-katy#300): `moved` says where each went.
			// A move that fails here (the store busy or broken) is said (`moveError`) and is the poller's next round's: the
			// close stands, and that round posts nothing until the move is made.
			try {
				return { ...closed, moved: await moveClosedHomes(channel, { only: String(closed.thread) }) };
			} catch (error) {
				return { ...closed, moved: [], moveError: (error as Error).message };
			}
		},
	},
	...(["park", "unpark"] as const).map((name): Command => ({
		name, side: "both", usage: `${name} <session> <thread> | ${name} <thread> --pilot <user> [--device <id>] [--via <app>]`,
		gist: name === "park"
			? "Parks a thread, an idea or spec kept for later: a Sweep leaves it out of its rows; the pilot's word or Katy's question there unparks it; idempotent"
			: "Unparks a parked thread: a Sweep reviews it again; idempotent",
		async run(params, env) {
			const { channel } = open(env);
			const by = given(param(params, "pilot")) ? { pilot: pilot(params) } : { session: str(params, "session") };
			return channel.park(str(params, "thread"), name === "park", by);
		},
	})),
	{
		name: "thread-title", side: "both", usage: "thread-title <session> <thread> <title> | thread-title <thread> <title> --pilot <user> [--device <id>] [--via <app>]",
		gist: "Retitles a thread, katy's or the pilot's word, when its first message made a poor title; idempotent",
		async run(params, env) {
			const { channel } = open(env);
			const by = given(param(params, "pilot")) ? { pilot: pilot(params) } : { session: str(params, "session") };
			return channel.retitle(str(params, "thread"), str(params, "title"), by);
		},
	},
	app("reopen", "reopen <thread>", "The pilot reopens a closed thread; katy hears it", (channel, params) => channel.reopen(str(params, "thread"), pilot(params))),
	app("delete", "delete <thread>", "The pilot deletes a closed thread: a tombstone stays, none of its text or images", (channel, params) => channel.deleteThread(str(params, "thread"), pilot(params))),
	app("seen", "seen <thread>", "The pilot has seen a thread: clears its New mark", (channel, params) => channel.seen(str(params, "thread"), pilot(params))),
	app("close-request", "close-request <thread>", "The pilot asks katy to close a thread if it is done; katy hears the request", (channel, params) => channel.closeRequest(str(params, "thread"), pilot(params))),
	{
		name: "thread-request", side: "app", usage: "thread-request <thread> <kind> --pilot <user> [--message <id>] [--until <when>] [--device <id>] [--via <app>]",
		gist: "The pilot's quick action on a thread: where it's at, explain it, go with katy's recommendation, snooze it, close it, drop it, leave it to katy (carry-on) or hold that; katy hears the request",
		run: (params, env) => open(env).channel.threadRequest(str(params, "thread"), str(params, "kind"), pilot(params), { message: param(params, "message"), until: param(params, "until") }),
	},
	app("unsettle", "unsettle <question>", "The pilot undoes an answer katy settled from their message: the question's buttons are live again; katy hears it", (channel, params) => channel.unsettle(str(params, "question"), pilot(params))),
	{
		name: "help-request", side: "app", usage: "help-request <thread> --pilot <user> [--message <id>] [--device <id>] [--via <app>]",
		gist: "The pilot asks katy to explain a message, a question or a thread and recommend a safe way on; katy hears the request",
		run: (params, env) => open(env).channel.helpRequest(str(params, "thread"), param(params, "message"), pilot(params)),
	},
	{
		name: "find-work", side: "app", usage: "find-work <agent> <category> --pilot <user> [--hint <hint>] [--effort <name>] [--hero-pr <url>] [--device <id>] [--via <app>] | find-work --idle <category> <agents>... --pilot <user> [--hint <hint>] [--effort <name>] [--hero-pr <url>] [--device <id>] [--via <app>]",
		gist: "The pilot asks katy to find work of a category for an idle agent, or for the idle slots, in a thread of its own; in Tidy only low-risk categories, and katy starts them itself (auto)",
		async run(params, env) {
			const { hero, channel } = open(env);
			// An older app's `main` is the hero mode: the request, its thread title and the categories say `hero`.
			const effort = heroModeName(str(params, "effort", false));
			// Who asks, for where the checkout is: another pilot's effort on the trunk isn't theirs (none known: the hero mode there).
			const me = await pilotOf(hero, env.env ?? process.env).catch(() => "");
			// The roster's word: each agent is on it and idle; the category is one of the effort's (the hero mode: tidy only).
			// An agent waiting on background work of its own is busy (katy-rpc 1.27.5): its job still runs. A wait gone stale
			// turns its agent idle first.
			sweepWaits(hero);
			const idle = (agent: string) => {
				if (!ensureRoster(hero).names.includes(agent)) throw new KatyError(`${agent} isn't on katy's roster (katy:agents).`, 404, "missing");
				const wait = waitingNow(hero).get(agent);
				if (wait) throw new KatyError(`${agent} is waiting on ${wait.what} (since ${wait.since}) until that work ends.`, 409, "busy");
				const busy = assignments(hero).find((each) => each.agent === agent);
				if (busy) throw new KatyError(`${agent} is busy in ${busy.path} until its work ends.`, 409, "busy");
				if (busyNames(hero).has(agent)) throw new KatyError(`${agent} is busy until its subagent stops.`, 409, "busy");
			};
			// Tidy (presence away): only the low-risk categories (find-work.ts, TIDY_KEYS).
			const now = await pilotPresenceOf(hero, channel, env);
			const tidy = now.presence === "away";
			// In Tidy the answer says so (`auto`): katy starts the work itself and notes each start, no proposal to approve.
			// Not in Wrap up's Tidy, whose rules say start nothing new and run no find-work.
			const auto = tidy && now.by !== BY_WRAP_UP;
			const withAuto = (result: Record<string, unknown>) => (auto ? { ...result, auto: true } : result);
			const categoryOf = (category: string) => {
				// An effort katy cannot see (not on this branch or the trunk yet) falls back to where the checkout is.
				const found = (effort ? findWorkIn(hero, effort) : null) ?? findWorkIn(hero, undefined, me)!;
				const work = tidy ? tidyOnly(found) : found;
				const chosen = work.categories.find((each) => each.key === category);
				if (!chosen && tidy && found.categories.some((each) => each.key === category)) throw new KatyError(`In ${PRESENCE_LABELS.away.name} katy's team does only low-risk work: the category is one of ${work.categories.map((each) => each.key).join(", ")}, not ${JSON.stringify(category)}, until the pilot is back in ${PRESENCE_LABELS.here.name}.`, 409, "tidy-only");
				if (!chosen) throw new KatyError(`The category is one of ${work.categories.map((each) => each.key).join(", ")}${work.mode === "hero" ? " (hero mode: kb cleanup only)" : ""}, not ${JSON.stringify(category)}.`, 400, "invalid");
				// Tidy: the request says katy starts the work itself (auto), no proposal or approval. Only here, after the Tidy
				// filter passed the category: no request with `auto` is ever written for a category Tidy leaves out.
				return { work, defaults: { hint: chosen.hint, effort: work.effort ?? undefined, heroPr: work.heroPrUrl ?? (work.heroPr ? String(work.heroPr) : undefined), ...(auto ? { auto: "true" } : {}) } };
			};
			const extra = { hint: param(params, "hint"), effort: typeof param(params, "effort") === "string" ? heroModeName(param(params, "effort") as string) : param(params, "effort"), heroPr: param(params, "hero-pr") };
			// The idle-slots form: `agents` (a list) in place of `agent`, one thread for all of them.
			const agents = param(params, "agents");
			if (agents !== undefined && agents !== null && agents !== false) {
				if (str(params, "agent", false)) throw new KatyError("Give <agent> or <agents>, not both.", 400, "invalid");
				const check = (names: string[], category: string) => {
					for (const name of names) idle(name);
					const { work, defaults } = categoryOf(category);
					return { ...defaults, scope: work.mode === "hero" ? "hero" : "no effort" };
				};
				return withAuto(await tagThread(env, params, await channel.findWorkIdle(agents, str(params, "category"), pilot(params), extra, check), "pilot"));
			}
			const check = (agent: string, category: string) => {
				idle(agent);
				return categoryOf(category).defaults;
			};
			return withAuto(await tagThread(env, params, await channel.findWork(str(params, "agent"), str(params, "category"), pilot(params), extra, check), "pilot"));
		},
	},
	{
		name: "find-work-categories", side: "both", usage: "find-work-categories [--effort <name>]",
		gist: "Find work's categories for the current effort (its own list, else its stage's), only tidy in the hero mode, the default six with no effort; in Tidy, only the low-risk ones (tidyOnly), which katy starts itself (auto)",
		async run(params, env) {
			const { hero, channel } = open(env);
			const effort = str(params, "effort", false);
			const me = await pilotOf(hero, env.env ?? process.env).catch(() => "");
			const work = findWorkIn(hero, effort || undefined, me);
			if (!work) throw new KatyError(`There is no effort ${JSON.stringify(effort)} on this checkout's branch or the trunk.`, 404, "missing");
			// Tidy: the low-risk categories, and auto (no proposal) except in Wrap up's Tidy, which starts nothing new.
			const now = await pilotPresenceOf(hero, channel, env);
			return now.presence === "away" ? tidyOnly(work, now.by !== BY_WRAP_UP) : { ...work };
		},
	},
	app("proposal-approve", "proposal-approve <thread>", "The pilot approves katy's proposal in a find-work thread", (channel, params) => channel.proposal(str(params, "thread"), "approve", pilot(params))),
	app("proposal-decline", "proposal-decline <thread>", "The pilot declines katy's proposal in a find-work thread", (channel, params) => channel.proposal(str(params, "thread"), "decline", pilot(params))),
	{
		name: "push-request", side: "app", usage: "push-request --pilot <user> [--effort <name>] [--branch <branch>] [--device <id>] [--via <app>]",
		gist: "The pilot asks katy to push the effort's branch, in a thread of its own",
		async run(params, env) {
			return tagThread(env, params, await open(env).channel.pushRequest(pilot(params), { effort: param(params, "effort"), branch: param(params, "branch") }), "pilot");
		},
	},
	{
		name: "close-iteration-request", side: "app", usage: "close-iteration-request --next <next> --pilot <user> [--effort <name>] [--branch <branch>] [--device <id>] [--via <app>]",
		gist: "The pilot asks katy to close the effort's iteration (katy:push --close-iteration), in a thread of its own; --next says what follows the merge: the next iteration, or done (retire the effort)",
		async run(params, env) {
			return tagThread(env, params, await open(env).channel.closeIterationRequest(pilot(params), param(params, "next"), { effort: param(params, "effort"), branch: param(params, "branch") }), "pilot");
		},
	},
	{
		name: "effort-switch", side: "app", usage: "effort-switch <to> --pilot <user> [--from <name>] [--branch <branch>] [--device <id>] [--via <app>]",
		gist: "The pilot asks katy to switch to another effort, or the hero (no effort; an older app's main still works): a Switching thread, a stand-by message, then katy prepares the git environment and says ready or what failed",
		run: (params, env) => effortSwitchCommand(params, env),
	},
	{
		name: "hire", side: "both", usage: "hire --pilot <user> [--name <name>] [--device <id>] [--via <app>]",
		gist: "The pilot hires an agent for katy's roster, a first-last name",
		async run(params, env) {
			const { hero, channel } = open(env);
			return channel.hire(pilot(params), param(params, "name"), (name) => hire(hero, name || undefined));
		},
	},
	{
		name: "fire", side: "both", usage: "fire <name> --pilot <user> [--device <id>] [--via <app>]",
		gist: "The pilot fires an idle agent from katy's roster, never the last",
		async run(params, env) {
			const { hero, channel } = open(env);
			return channel.fire(str(params, "name"), pilot(params), (name) => fire(hero, name));
		},
	},
	{
		name: "agents", side: "both", usage: "agents",
		gist: "Katy's subagent roster: each name idle or busy (in a worktree, or held by katy's agent hooks), with its feat, dive, subagent and last activity; one busy over 5 minutes with no worktree is flagged unplaced, one whose approval card has waited over 2 minutes blocked, and one with background work of its own still running waiting",
		async run(_params, env) {
			return rosterViewAsync(open(env).hero, env.now?.() ?? Date.now());
		},
	},
	{
		name: "worktrees", side: "both", usage: "worktrees --audit [--json] | worktrees <dirs>... --audit [--json]",
		gist: "A read-only audit of the worktrees and clones agents leave behind, and of any folder of clones named: each one's repo and branch, changes, unpushed commits, PR, whether its work is merged, superseded or merely pushed, and agent, and whether it is safe to delete, with the command that removes it",
		async run(params, env) {
			if (!flag(params, "audit")) throw new KatyError("Give --audit.", 400, "invalid");
			// Read-only: no fetch, push, delete or config write (lib/katy/worktrees.ts); deleting is the pilot's to approve.
			return auditWorktrees(open(env).hero, { env: env.env ?? process.env, cwd: env.cwd, dirs: list(params, "dirs"), ...(env.run ? { run: env.run } : {}), ...(env.now ? { now: env.now() } : {}) });
		},
	},
	{
		name: "agent", side: "katy", usage: "agent <name> --worktree <path> [--feat <id>] [--dive <id>] [--pr <url>] | agent <name> --done | agent <name> --waiting <what>",
		gist: "Gives a roster name a worktree (the hero's, or any git work tree: a cape clone, a dock) before katy starts that subagent, releases it on the subagent's final report, or marks it waiting on background work of its own",
		async run(params, env) {
			const { hero } = open(env);
			const name = str(params, "name").trim().toLowerCase();
			if (flag(params, "done")) {
				const held = started(hero).some((r) => r.agent === name);
				const released = release(hero, name);
				return { agent: name, released: released?.path ?? null, ...(held ? { held: true } : {}) };
			}
			// --waiting <what> (katy-rpc 1.27.5): the agent waits on background work of its own; given bare, it is refused.
			const waiting = param(params, "waiting");
			if (waiting !== undefined && waiting !== null && waiting !== false) {
				const wait = markWaiting(hero, name, waiting === true ? "" : str(params, "waiting", false));
				return { agent: name, waiting: { what: wait.what, since: wait.since } };
			}
			const worktree = str(params, "worktree", false) || str(params, "path", false);
			if (!worktree) throw new KatyError("Give --worktree <path>, or --done.", 400, "invalid");
			const w = assign(hero, name, resolve(env.cwd, worktree), { feat: str(params, "feat", false) || null, dive: str(params, "dive", false) || null, pr: str(params, "pr", false) || null });
			return { agent: name, worktree: w.path, branch: w.branch, repo: w.repo, pr: w.pr, external: w.external, feat: w.feat, dive: w.dive, since: w.since };
		},
	},
	{
		name: "build", side: "katy",
		usage: "build start <thing>... [--feat <id>] [--session <id>] | build list [--all] | build show <id> | build note <id> <what> <text>... [--by <who>] [--ref <ref>] [--state <state>] [--proof <url>] [--check <result>] [--owner <cape>] [--fix <url>] [--why <reason>] | build ready <id> | build close <id> [--reason <reason>]",
		gist: "Katy's build record: the thing the pilot asked katy to build, its feat, dives, PRs with Proof and check, decisions and friction log, kept so a compaction loses nothing, and the ready report",
		async run(params, env) {
			const { hero } = open(env);
			const step = str(params, "step");
			const now = env.now ? new Date(env.now()) : new Date();
			if (step === "start") return { build: startBuild(hero, str(params, "thing"), { feat: str(params, "feat", false), session: str(params, "session", false), now }) };
			if (step === "list") return { builds: listBuilds(hero, flag(params, "all")) };
			const id = str(params, "id");
			if (step === "show") {
				const build = readBuild(hero, id);
				return { build, text: renderBuild(build) };
			}
			if (step === "note") {
				// Given but empty (`--proof ""`, a bare `--check`): refused, not taken for left off.
				for (const name of ["proof", "check"]) {
					const given = param(params, name);
					if (given !== undefined && (given === true || (typeof given === "string" && !given.trim()))) throw new KatyError(`--${name} takes a value: ${name === "proof" ? "the Proof's url, or inline when the PR's description holds it" : "a verdict first, \"pass: <what ran>\" or \"fail: <what failed>\""}.`, 400, "invalid");
				}
				const options = Object.fromEntries(["by", "ref", "state", "proof", "check", "owner", "fix", "why"].map((name) => [name, str(params, name, false)]));
				return noteBuild(hero, id, str(params, "what"), str(params, "text"), { ...options, now });
			}
			if (step === "ready") return readyBuild(hero, id, now);
			if (step === "close") return { build: closeBuild(hero, id, str(params, "reason", false) || undefined, now) };
			throw new KatyError(`katy:build takes start, list, show, note, ready or close, not ${JSON.stringify(step)}.`, 400, "invalid");
		},
	},
	{
		name: "asker", side: "app", usage: "asker --cwd <dir> [--session <id>] [--agent-id <id>] [--agent-type <type>] [--dive <id>]",
		gist: "Names who asks for an approval, for an app's approve hook: KATY, the roster name of the worktree a command runs in, else a subagent of KATY; with its feat and dive",
		async run(params, env) {
			const { hero, channel } = open(env);
			return asker(hero, await channel.presence(), {
				cwd: resolve(env.cwd, str(params, "cwd")),
				session: str(params, "session", false),
				agentId: str(params, "agent-id", false),
				agentType: str(params, "agent-type", false),
				dive: str(params, "dive", false),
			});
		},
	},
	{
		name: "approval", side: "app", usage: "approval <approval> <outcome> --command <command> [--pilot <user>] [--via <app>]",
		gist: "An app records the outcome of an approval card, so katy can follow up a deny",
		async run(params, env) {
			const who = str(params, "pilot", false);
			return open(env).channel.approval(str(params, "approval"), str(params, "outcome"), str(params, "command"), who ? pilot(params) : undefined);
		},
	},
	{
		name: "approval-request", side: "both", usage: "approval-request <tool> --cwd <dir> [--input <json>] [--session <id>] [--agent-id <id>] [--agent-type <type>]",
		gist: "Records an approval card for a tool call the harness would prompt for, for brij to show: who asks (unverified), what, the ask rule it looks like and its grade",
		async run(params, env) {
			const { hero, channel } = open(env);
			const raw = param(params, "input");
			let input: unknown = {};
			if (raw !== undefined && raw !== null && raw !== "") {
				try {
					input = typeof raw === "string" ? JSON.parse(raw) : raw;
				} catch {
					input = null;
				}
				if (!input || typeof input !== "object" || Array.isArray(input)) throw new KatyError("--input is the tool's input as a JSON object.", 400, "invalid");
			}
			const opt = (name: string) => str(params, name, false) || null;
			const card = await requestCard(hero, channel, env.env ?? process.env, { event: "approval-request", session: opt("session"), tool: str(params, "tool"), input: input as Record<string, unknown>, cwd: resolve(env.cwd, str(params, "cwd")), agentId: opt("agent-id"), agentType: opt("agent-type"), mode: null }, { trusted: false, appKey: qualifiedApp(hero.local, channel.dir)?.pub ?? null, ...(env.now ? { now: env.now() } : {}) });
			// What approval-wait must be given back: the card as made here, never read from its file again.
			return { approval: card, expect: { digest: card.digest, expiresAt: card.expiresAt, keyId: card.appKey ? keyId(card.appKey) : null } };
		},
	},
	{
		name: "approval-wait", side: "both", usage: "approval-wait <approval> --digest <digest> --expires-at <time> [--key-id <key>] [--timeout <seconds>]",
		gist: "Waits for the pilot's Allow or Deny on an approval card, checked against what approval-request answered, up to its expiry; answers the card as it ended",
		async run(params, env) {
			const { channel } = open(env);
			const timeout = str(params, "timeout", false);
			if (timeout && !/^\d+$/.test(timeout)) throw new KatyError(`--timeout takes seconds, not ${JSON.stringify(timeout)}.`, 400, "invalid");
			const id = str(params, "approval");
			const digest = str(params, "digest");
			const expiresAt = str(params, "expires-at");
			if (!/^[0-9a-f]{64}$/.test(digest) || Number.isNaN(Date.parse(expiresAt))) throw new KatyError("--digest and --expires-at are what approval-request answered (its expect).", 400, "invalid");
			// The key is the card's only when it is the one approval-request answered (`--key-id`, its hash): an edited card's isn't.
			const wanted = str(params, "key-id", false);
			let appKey: unknown = null;
			try {
				appKey = (JSON.parse(readFileSync(join(approvalsDir(channel.dir), `${id}.json`), "utf8")) as { appKey?: unknown }).appKey;
			} catch { /* no card: answered missing below */ }
			const pub = wanted && typeof appKey === "string" && keyId(appKey) === wanted ? appKey : null;
			const card = await waitApproval(channel.dir, { id, digest, expiresAt, pub }, timeout ? { timeoutMs: Number(timeout) * 1000 } : {});
			if (!card) throw new KatyError(`There is no approval card ${id}.`, 404, "missing");
			return { approval: card };
		},
	},
	{
		name: "approval-decide", side: "app", usage: "approval-decide <approval> <outcome> [--pilot <user>] [--via <app>]",
		gist: "The pilot's Allow or Deny on an approval card, from brij's own katy:rpc only; recorded for katy as approval does",
		async run(params, env) {
			const { hero, channel } = open(env);
			// Only brij's own named rpc decides, and it signs: the rpc holds the private key of its decision (in memory), the
			// public key is in its slot, and the waiting hook takes only a decision with that signature. Never katy's session,
			// a token or the CLI: they hold no key. brij must also be running, with its rpc's app pid the pid its serve.json
			// names, and a page open to show cards (qualifiedApp). Any other app is refused, whatever its name sorts as.
			const signer = env.approvalSigner;
			const app = env.writer?.rpc?.app;
			const qualified = app === APPROVER && signer && holdsRpc(channel.dir, app, process.pid) ? qualifiedApp(hero.local, channel.dir) : null;
			if (!signer || !qualified || qualified.pub !== signer.publicKey) {
				throw new KatyError("Refused: only brij, running with a page open, over its own named katy:rpc, decides an approval card; nothing was decided.", 403, "not-app");
			}
			const who = str(params, "pilot", false);
			const card = decideApproval(channel.dir, str(params, "approval"), str(params, "outcome"), who || APPROVER, signer, env.now?.());
			const recorded = await channel.approval(card.id, card.state, card.command, who ? pilot(params) : undefined);
			return { approval: card, signal: recorded.id };
		},
	},
	{
		name: "approval-recommend", side: "katy", usage: "approval-recommend <session> <approval> <recommendation> <reason> [--rule <rule>]",
		gist: "Katy recommends approve, deny or ask on a pending approval card, with a one-line reason, shown on brij's card; advisory only, it never decides the card",
		async run(params, env) {
			// Katy's own word, from its own session, which knows what it asked each agent to do: never an app's (its rpc or
			// token), nor a session that isn't katy's.
			const session = str(params, "session");
			if (env.writer?.rpc?.app || (env.writer?.token && !env.writer.session) || (env.writer?.session && env.writer.session !== session)) {
				throw new KatyError("Refused: only katy's own session recommends on an approval card.", 403, "not-katy");
			}
			const { hero, channel } = open(env);
			const claim = await channel.claim();
			if (!claim || claim.session !== session) throw new KatyError(`Refused: ${session} is not katy's session${claim ? "" : " (none is connected)"}; only katy's own session recommends on an approval card.`, 403, "not-katy");
			const secrets = secretsOf(hero);
			const rule = str(params, "rule", false);
			// Who: `katy` only from the CLI, on a mark katy's katy-only hook left for this call; else `unverified` (recommendApproval).
			const card = recommendApproval(channel.dir, str(params, "approval"), str(params, "recommendation").toLowerCase(), chatText(str(params, "reason"), secrets), rule ? chatText(rule, secrets) : null, env.now?.() ?? Date.now(), { via: env.writer?.rpc ? "rpc" : "cli", session });
			return { approval: card };
		},
	},
	{
		name: "approval-review", side: "both", usage: "approval-review | approval-review <setting>",
		gist: "The pilot's approval review, on by default: while on, katy's wait hands back each approval card until katy recommends on it, and the compaction reminder lists the ones waiting; reading is open; only the pilot sets it, through an app such as brij (or at a shell while no katy is connected)",
		async run(params, env) {
			const { hero, channel } = open(env);
			const now = env.now?.() ?? Date.now();
			const value = param(params, "setting");
			if (!given(value)) return { approvalReview: approvalReviewView(hero, channel.dir, now) };
			const wanted = String(value).trim().toLowerCase();
			if (wanted !== "on" && wanted !== "off") throw new KatyError(`Approval review is on or off, not ${JSON.stringify(value)}.`, 400, "invalid");
			// The pilot's own switch on katy's work: never katy's session, so katy can't turn off what checks it.
			if (notPilot(channel, env.writer)) throw new KatyError("Only the pilot sets approval review, through an app such as brij (or at a shell while no katy is connected): katy's session never does.", 403, "not-pilot");
			const { changed } = setApprovalReview(hero, wanted === "on");
			return { approvalReview: approvalReviewView(hero, channel.dir, now), changed };
		},
	},
	{
		name: "approve-wait", side: "both", usage: "approve-wait | approve-wait <seconds>",
		gist: "How long an approval card waits for the pilot (5 to 500 seconds; default 300) before its agent is told to stop and the ask becomes a Decide: reading is open; only the pilot sets it, through an app such as brij (or at a shell while no katy is connected); it wins over KATY.md's Approve wait line",
		async run(params, env) {
			const { hero } = open(env);
			const value = param(params, "seconds");
			if (!given(value)) return { approveWait: approveWaitView(hero) };
			const text = String(value).trim();
			// Any whole number, however long: past the bounds it is the nearest bound (a huge one counts as past the top).
			const asked = /^\d+$/.test(text) ? Math.min(Number(text), Number.MAX_SAFE_INTEGER) : NaN;
			const { minSeconds, maxSeconds } = approveWaitView(hero);
			if (!Number.isInteger(asked)) throw new KatyError(`The approve wait is a whole number of seconds (${minSeconds} to ${maxSeconds}), not ${JSON.stringify(value)}.`, 400, "invalid");
			// Outside the bounds, the nearest bound: the answer's approveWait says what was set.
			const seconds = Math.min(maxSeconds, Math.max(minSeconds, asked));
			// The pilot's own setting: katy's session never changes how long the pilot has to answer.
			if (notPilot(open(env).channel, env.writer)) throw new KatyError("Only the pilot sets the approve wait, through an app such as brij (or at a shell while no katy is connected): katy's session never does.", 403, "not-pilot");
			const { changed } = setApproveWait(hero, seconds);
			return { approveWait: approveWaitView(hero), changed };
		},
	},
	{
		name: "state", side: "both", usage: "state save [--reason <reason>] | state restore [--force] | state compact",
		gist: "Saves katy's live state (BRAIN.md, worktree contexts, the claim, the conversation) to the pilot's state ref, restores it, or compacts the ref on the pilot's word",
		async run(params, env) {
			const step = str(params, "step");
			if (step === "save") return save(params, env);
			if (step === "restore") return restore(params, env);
			if (step === "compact") {
				const { hero, channel } = open(env);
				const result = await compactState(hero, channel, await stateConfig(hero, env.env ?? process.env));
				if (result.error) throw new KatyError(result.error, 409, "not-compacted");
				return result;
			}
			throw new KatyError(`katy:state takes save, restore or compact, not ${JSON.stringify(step)}.`, 400, "invalid");
		},
	},
	{
		name: "log", side: "both", usage: "log | log --rotate [--days <n>] | log --thread <thread>",
		gist: "Katy's conversation log: its size and archive, a rotation that moves closed threads quiet for days into a dated archive beside it, or one thread's history by id, live or archived",
		async run(params, env) {
			const { channel } = open(env);
			// Rotation (lib/katy/rotate.ts): Rest and Wrap up for me run it too, from the wind-down step.
			if (flag(params, "rotate")) {
				const days = str(params, "days", false);
				return { rotated: await rotateLog(channel, { ...(env.now ? { now: env.now() } : {}), ...(days ? { days: Number(days) } : {}) }) };
			}
			const thread = str(params, "thread", false);
			if (thread) return threadHistory(channel, thread);
			return logStats(channel);
		},
	},
	{
		name: "hook", side: "both", usage: "hook pre-compact | hook session-start | hook user-prompt | hook stop | hook agent-start | hook agent-brief | hook agent-stop | hook permission | hook katy-only [--for <command>] | hook install [--local] [--nosedive <command>] | hook install --automode [--dry-run]",
		gist: "Katy's harness hooks: pre-compact saves katy's state, session-start re-onboards katy's session, user-prompt and stop log a chat-mode turn, agent-start, agent-brief and agent-stop keep the roster as katy's subagents start and stop, permission routes a prompt the harness is about to raise to a card in brij, katy-only denies a subagent katy's own approval-recommend, wait and inbox; install adds them to the Claude Code settings of the checkout it runs in, and install --automode puts the hero's .claude/automode.json into the user's Claude Code settings",
		async run(params, env) {
			const step = str(params, "step");
			const { hero, channel } = open(env);
			// The checkout it runs for (NOSEDIVE_HERO's, else the cwd's): a worktree's own settings, not the main checkout's.
			const dir = heroWorktreeOf(hero, heroStart(env.cwd, env.env ?? process.env)) ?? hero.dir;
			if (step === "install" && flag(params, "automode")) return installAutoMode(dir, { env: env.env ?? process.env, dryRun: flag(params, "dry-run") });
			if (step === "install") return installClaudeHooks(hero, { dir, local: flag(params, "local"), ...(str(params, "nosedive", false) ? { nosedive: str(params, "nosedive") } : {}) });
			const raw = param(params, "input");
			const input = hookInput(typeof raw === "string" ? raw : JSON.stringify(raw ?? {}));
			if (step === "pre-compact") return preCompact(hero, channel, env.env ?? process.env, input);
			if (step === "session-start") return sessionStart(hero, channel, env.env ?? process.env, input);
			const chat = chatHookInput(typeof raw === "string" ? raw : JSON.stringify(raw ?? {}));
			// Both chat hooks, in either mode, also note the model the session's transcript shows (katy-model-drift), best effort.
			if (step === "user-prompt") return { ...await userPrompt(hero, channel, env.env ?? process.env, chat), ...await observeModel(channel, chat, true) };
			if (step === "stop") return { ...await stop(hero, channel, env.env ?? process.env, chat), ...await observeModel(channel, chat) };
			const agent = agentHookInput(typeof raw === "string" ? raw : JSON.stringify(raw ?? {}));
			// The Agent call's own turn is in the transcript by now: a model switched this turn is judged before the subagent starts.
			if (step === "agent-start") await observeModel(channel, { session: agent.session, transcript: agent.transcript, prompt: null, lastReply: null });
			// Tidy's blocked fill: never in Wrap up's Tidy, which starts nothing new.
			if (step === "agent-start") return agentStart(hero, channel, agent, { tidy: async () => { const p = await pilotPresenceOf(hero, channel, env); return p.presence === "away" && p.by !== BY_WRAP_UP; }, stopped: async () => (await pilotPresenceOf(hero, channel, env)).presence === "stop", untested: () => untestedSetup(channel), unapproved: ({ model, ...target }) => unapprovedWork(channel, "this subagent", { hero, ...target }, model ?? null) });
			if (step === "agent-brief") return agentBrief(hero, channel, agent, { effort: () => effortNow(hero, env), tidy: async () => (await pilotPresenceOf(hero, channel, env)).presence === "away" });
			if (step === "agent-stop") return agentStop(hero, channel, agent, { windDown: true });
			const call = permissionHookInput(typeof raw === "string" ? raw : JSON.stringify(raw ?? {}));
			if (step === "permission") return permission(hero, channel, env.env ?? process.env, call);
			if (step === "katy-only") return katyOnly(channel, call);
			throw new KatyError(`katy:hook takes pre-compact, session-start, user-prompt, stop, agent-start, agent-brief, agent-stop, permission, katy-only or install, not ${JSON.stringify(step)}.`, 400, "invalid");
		},
	},
	{
		name: "save-state", side: "both", usage: "save-state [--reason <reason>]",
		gist: "Same as katy:state save, kept for apps that call it",
		run: save,
	},
	{
		name: "restore-state", side: "both", usage: "restore-state",
		gist: "Same as katy:state restore, kept for apps that call it",
		run: restore,
	},
	{
		name: "import", side: "app", usage: "import <source> --events <file> [--heard <ids>] [--drop <paths>]",
		gist: "An app imports its old conversation into katy's, once: each event kept by its id, placed by time, heard where the old store had it heard; the next save drops the old store's state-ref paths",
		async run(params, env) {
			// rpc sends the events, heard ids and paths as lists; the CLI reads the events from a file (a JSON list, or JSON
			// lines) and takes comma-separated ids and paths.
			let events = param(params, "events");
			if (typeof events === "string") {
				const file = isAbsolute(events) ? events : resolve(env.cwd, events);
				let text: string;
				try {
					text = readFileSync(file, "utf8");
				} catch {
					throw new KatyError(`There is no events file ${file}.`, 404, "missing");
				}
				try {
					events = text.trim().startsWith("[") ? JSON.parse(text) : text.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
				} catch {
					throw new KatyError(`${file} is neither a JSON list of events nor JSON lines.`, 400, "invalid");
				}
			}
			const csv = (name: string) => list(params, name).flatMap((value) => value.split(",")).map((value) => value.trim()).filter(Boolean);
			const { channel } = open(env);
			return importEvents(channel, str(params, "source"), events, { heard: csv("heard"), drop: csv("drop"), ...(env.now ? { now: env.now } : {}) });
		},
	},
	{
		name: "state-file", side: "app", usage: "state-file <path>",
		gist: "Reads one file at the pilot's state ref, fetched first: what an app migrating from its old store there reads",
		async run(params, env) {
			const { hero } = open(env);
			return readStateFile(hero, await stateConfig(hero, env.env ?? process.env), str(params, "path"));
		},
	},
	{
		name: "retag", side: "katy", usage: "retag <session> <thread> <effort> | retag <session> <thread> --feat <feat>",
		gist: "Katy moves a thread to an effort (or the hero, no effort), or to its feat's effort once the feat is clear; idempotent",
		async run(params, env) {
			const { hero, channel } = open(env);
			const feat = str(params, "feat", false);
			const effort = feat ? await effortOfFeatId(hero.dir, feat) : (() => {
				const name = str(params, "effort");
				return isHeroMode(name) ? null : name;
			})();
			return channel.tag(str(params, "thread"), effort, { by: "katy", session: str(params, "session"), ...(feat ? { feat } : {}) });
		},
	},
	{
		name: "thread-feat", side: "katy", usage: "thread-feat <session> <thread> <feat>",
		gist: "Katy sets a thread's feat (a kb doc id), or clears it with none; idempotent",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session");
			const thread = str(params, "thread");
			const given = str(params, "feat");
			const feat = given.toLowerCase() === "none" ? null : await featDoc(hero.dir, given);
			const set = await channel.setFeat(thread, feat, session);
			return { thread: set.thread, feat, changed: set.changed };
		},
	},
	{
		name: "work-branch", side: "both",
		usage: "work-branch <feat> --repo <repo> [--template <template>] [--reason <reason>] [--issue <issue>] [--workitem <workitem>] [--dry-run] | work-branch <feat> --repo <repo> --branch <branch> | work-branch <feat> --repo <repo> --land <dir>",
		gist: "A feat's work branch in a subject repo: its own, else seeded from the repo's best-fitting branch template (katy picks by its when, with a reason), else katy's fallback nosedive/katy.<handle>/<feat-slug>, written to the feat; --land pushes a dive onto it, rebased and fast-forward, never forced",
		async run(params, env) {
			const { hero } = open(env);
			const pilotDoc = await currentPilotDoc(hero, env.env ?? process.env).catch(() => null);
			const pilotName = pilotDoc ? /^name:\s*["']?([^"'\s]+)/m.exec(readFileSync(pilotDoc, "utf8"))?.[1] ?? null : null;
			const template = str(params, "template", false);
			const land = str(params, "land", false);
			const answer = featWorkBranch({
				heroDir: hero.dir, heroId: hero.id, feat: str(params, "feat"), repo: str(params, "repo"), pilotDoc, pilot: pilotName,
				branch: str(params, "branch", false) || null,
				pick: template ? { template, reason: str(params, "reason", false) } : null,
				issue: str(params, "issue", false) || null, workitem: str(params, "workitem", false) || null,
				dryRun: flag(params, "dry-run"),
			});
			if ("choose" in answer) {
				if (land) throw new KatyError(`${answer.feat.name} has no work branch on ${answer.repo.name} yet, and the repo has ${answer.choose.length} branch templates: pick one first (katy:work-branch ${answer.feat.id} --repo ${answer.repo.name} --template <name> --reason <why>)`, 409, "choose-template");
				return { ...answer, next: `pick the template whose when fits ${answer.feat.name}: katy:work-branch ${answer.feat.id} --repo ${answer.repo.name} --template <name> --reason "<one line>"` };
			}
			if (!land) return answer;
			const dir = isAbsolute(land) ? land : resolve(env.cwd, land);
			const trunk = /^ {2}trunk:\s*(\S+)/m.exec(repoDocOf(hero.dir, answer.repo.id).text)?.[1] ?? null;
			return { ...answer, landed: await landOnWorkBranch({ dir, branch: answer.branch, trunk }) };
		},
	},
	{
		name: "thread-assign", side: "katy", usage: "thread-assign <session> <message> --thread <thread> | thread-assign <session> <message> --new --title <title> [--feat <feat>]",
		gist: "Katy files a chat message, and the reply that answers it, into a thread, or starts one with it; the claim's current thread follows",
		async run(params, env) {
			const { hero, channel } = open(env);
			const session = str(params, "session");
			const message = str(params, "message");
			if (flag(params, "new")) {
				const result = await channel.assign(session, message, { title: str(params, "title") });
				// A new thread's effort: its feat's, else the current one; none is the hero (no effort).
				const feat = str(params, "feat", false);
				const effort = feat ? await effortOfFeatId(hero.dir, feat) : await currentEffortName(hero.dir, await pilotOf(hero, env.env ?? process.env).catch(() => ""));
				const tag = await channel.tag(result.thread, effort, { by: "katy", session, ...(feat ? { feat } : {}), ...(feat ? {} : { ifUntagged: true }) });
				return { ...result, effort: tag.effort, ...(feat ? { feat } : {}) };
			}
			return channel.assign(session, message, { thread: str(params, "thread") });
		},
	},
	{
		name: "efforts", side: "both", usage: "efforts | efforts --match <words>",
		gist: "The efforts: each effort root with its pilot, branch, PR, stage and local branch, the hero mode, the current one and its Find work; with --match, the roots that match what the pilot wants to focus on",
		run: (params, env) => effortsCommand(params, env),
	},
	{
		name: "effort", side: "both",
		usage: "effort <name> | effort --new <name> [--branch <branch>] [--lead <lead>] [--pilot <pilot>] [--from <effort>] | effort --assign <dash> [--dry-run] | effort --retire <name> [--dry-run] | effort --retire <name> --into <effort> [--dry-run] | effort --check <dive>",
		gist: "Switches to an effort or the hero (no effort; main still works), makes one, hands efforts over by a dash, retires one whose PR merged, or checks a dive against its effort's stage",
		// A switch is the switchover, as katy:effort-switch runs it (the lock, nosedive.hero, the Switching thread), and it
		// writes the conversation, so it is guarded as effort-switch is: katy's session states KATY_SESSION.
		run: (params, env) =>
			// A switch re-reads the Zerostars block for the effort it lands on (goal zerostars-first).
			effortCommand(params, env, (to, user) => runCommand("effort-switch", { to, pilot: user, via: "katy" }, env).then(async ({ ok: _ok, ...r }) => ({ ...r, zerostarsBlock: await katyZerostarsBlock(open(env).hero, await effortNow(open(env).hero, env), env.env) })), async (from, to, dryRun) => {
				// --retire --into: the retired effort's threads (deleted ones aside) follow its work into the target.
				const { channel } = open(env);
				const ids = (await channel.threads()).filter((t) => t.effort === from && t.state !== "deleted").map((t) => t.id);
				if (!dryRun) for (const id of ids) await channel.tag(id, to, { by: "katy" });
				return ids;
			}),
	},
	{
		name: "pr", side: "both",
		usage: "pr [--refresh] | pr --ensure [--dry-run] [--overview <file>] | pr --list | pr --attach <number> [--effort <name>] | pr --upload <file> | pr --ready-check [--effort <name>] | pr <ref>... --ready-check",
		gist: "The current effort's PR through gh or az: shows it, ensures it exists and is described by its effort's root doc, lists open PRs, records one on an effort, or uploads an image for it",
		run: (params, env) => prCommand(params, env),
	},
	{
		name: "watch-pr", side: "both", usage: "watch-pr <url> [--katy-thread <id>] [--thread <comment-thread>] [--asked <user>] [--days <n>] | watch-pr --list | watch-pr --drop <watch> | watch-pr --mine <state> | watch-pr --drop <watch> --katy-thread <id> | watch-pr --follow-effort <effort> --katy-thread <id> | watch-pr --unfollow-effort <effort> --katy-thread <id>",
		gist: "Katy watches a PR comment thread it opened, on GitHub or Azure DevOps, and turns each new reply into an inbound item in the watch's home thread, with a pointer in each thread that follows it; lists and drops the watches; with --mine on, watches the pilot's own open PRs for reviews; a thread can follow every PR an effort lists",
		async run(params, env) {
			// PR watches (lib/katy/pr-watch.ts): a named app's rpc polls them; adding one reads the PR once, through gh or az.
			const { hero, channel } = open(env);
			if (flag(params, "list")) return listWatches(channel);
			const drop = str(params, "drop", false);
			// --drop <watch> --katy-thread <id>: that thread leaves the watch (a home passes to the oldest follower).
			if (drop) return dropWatch(channel, drop, str(params, "katy-thread", false) || undefined);
			// --follow-effort / --unfollow-effort: a thread follows every PR an effort lists, joined and left by the poller.
			const follow = str(params, "follow-effort", false);
			if (follow) return followEffort(channel, { effort: follow, katyThread: str(params, "katy-thread"), effortPrs: effortPrUrls(hero, env.env ?? process.env), ...(env.now ? { now: env.now } : {}) });
			const unfollow = str(params, "unfollow-effort", false);
			if (unfollow) return unfollowEffort(channel, { effort: unfollow, katyThread: str(params, "katy-thread") });
			// --mine on|off: the pilot's own open PRs, found and watched for reviews by the same poller.
			const mine = str(params, "mine", false);
			if (mine) return setMine(channel, mine);
			const days = str(params, "days", false);
			return addWatch(channel, {
				url: str(params, "url"), katyThread: str(params, "katy-thread", false), thread: str(params, "thread", false), asked: str(params, "asked", false),
				...(days ? { days: Number(days) } : {}), ...(env.run ? { run: env.run } : {}), ...(env.now ? { now: env.now } : {}), ...(env.env ? { env: env.env } : {}),
			});
		},
	},
	{
		name: "push", side: "katy", usage: "push [--dry-run] | push --close-iteration [--done] [--dry-run]",
		gist: "Compacts the current effort's branch into one commit per feat and prints the lease push for a subagent to run on the pilot's word; run again once pushed, describes the PR and realigns worktrees; --close-iteration closes an iteration in one flow",
		run: (params, env) => pushCommand(params, env),
	},
	{
		name: "assess", side: "katy", usage: "assess [--repos <names>] [--baseline-until <date>] | assess --write <file> [--dry-run]",
		gist: "Assesses the hero's implementation repos on the cadence its KATY.md section opts into, against a pre-katy baseline: pulls the numbers through gh or az with no model, then commits katy's report, counts and links only, to the section's target branch",
		// The pull's progress goes to stderr, so stdout stays one line of JSON.
		run: (params, env) => assessCommand(params, { ...env, hero: findHero(env.cwd, env.env), progress: (line) => process.stderr.write(`${line}\n`) }),
	},
];

/**
 * `effort-switch` (goal katy-effort-switchover): checks the target, opens a "Switching to <to>" thread tagged with it,
 * says stand by, then prepares the environment (lib/katy/switchover.ts): on after the answer over katy:rpc (events
 * `effort-switch` preparing, then ready or failed), waited for from a shell. Katy's session gets the outcome as an
 * `effort` inbound in that thread.
 */
async function effortSwitchCommand(params: Params, env: Env): Promise<Record<string, unknown>> {
	const { hero, channel } = open(env);
	const to = str(params, "to").trim();
	const vars = env.env ?? process.env;
	let o: EffortOpts;
	try {
		o = { main: hero.dir, pilot: await pilotOf(hero, vars) };
	} catch (error) {
		// The hero mode needs no pilot to check against; an effort does.
		if (!isHeroMode(to)) throw error;
		o = { main: hero.dir, pilot: "" };
	}
	// The switch's own scripted writes (stand-by, ready or failed, the session's outcome): katy's, under the switch's lock,
	// so the write guard (checked for this request already, above and on the request item) never drops them mid-switch.
	const scripted = heroChannel(hero, env.now);
	// A switch whose katy:rpc died mid-way: say so in its thread (and switch the checkout back) before planning, so this
	// switch's `from` is where the checkout really is.
	await reapSwitch(hero, scripted);
	const plan = await planSwitch(o, to);
	let held: ReturnType<typeof takeSwitching>;
	try {
		held = takeSwitching(hero.dir, plan.to, { fromBranch: await headBranch(hero.dir), fromHead: await out1(hero.dir, ["rev-parse", "HEAD"]), fromEffort: plan.from });
	} catch (error) {
		if ((error as { code?: unknown }).code !== "switching") throw error;
		throw new KatyError((error as Error).message, 409, "switching");
	}
	let deferred = false;
	try {
		const from = (str(params, "from", false) || plan.from) ?? "";
		const asked = await channel.effortSwitch(plan.to, pilot(params), { from, branch: param(params, "branch"), state: "preparing" }, `Switching to ${plan.to}`);
		if ("duplicate" in asked && asked.duplicate) return asked;
		const thread = asked.thread!;
		held.record(thread);
		// `helper`: another pilot's effort, which this pilot helps on; its pilot stays theirs.
		const head = { thread, to: plan.to, from: plan.from, helper: plan.helper };
		// Never silent: a scripted write that fails is logged and listed by katy:status for a day.
		const say = async (what: string, write: () => Promise<unknown>) => {
			if (!held.ours()) return logSwitchIssue(hero.dir, { thread, to: plan.to, what, error: "the switch's lock was no longer its own" });
			try {
				await write();
			} catch (error) {
				logSwitchIssue(hero.dir, { thread, to: plan.to, what, error: (error as Error).message });
			}
		};
		let state: Awaited<ReturnType<typeof stateOf>>;
		try {
			await channel.tag(thread, isHeroMode(plan.to) ? null : plan.to, { by: "pilot", ifUntagged: true });
			await scripted.note(standBy(plan.to), thread);
			env.emit?.({ event: "effort-switch", ...head, state: "preparing" });
			state = await stateOf(hero, env);
		} catch (error) {
			// The thread is open and katy's session was told: it never hangs at "preparing".
			const why = (error as Error).message;
			await say("katy's failed message", () => scripted.note(`I couldn't start preparing your environment for ${isHeroMode(plan.to) ? "the hero" : `the ${plan.to} effort`}: ${why}. Nothing moved. Ask again when you're ready.`, thread));
			await say("the session's outcome", () => scripted.effortOutcome(thread, { to: plan.to, from: plan.from ?? "", branch: "", state: "failed", error: why, code: "failed", worktrees: "" }));
			env.emit?.({ event: "effort-switch", ...head, state: "failed", error: why, code: "failed" });
			throw error;
		}
		const job = prepareSwitch(hero, plan, {
			gitTimeoutMs: switchGitTimeout({}, vars),
			lock: held,
			...(state ? { save: (reason: string) => saveState(hero, scripted, state, reason.slice(0, 80), { env: env.env }), incoming: async (brain: BrainRef) => {
				// By the effort's id; an older katy's, saved by its name (the hero's under `main`), is read there (the next save moves it).
				for (const key of brain.key === HERO_MODE ? [HERO_MODE, OLD_HERO_MODE] : brain.key === brain.name ? [brain.key] : [brain.key, brain.name]) {
					const text = (await readStateFile(hero, state, brainPath(key)).catch(() => null))?.text ?? null;
					if (text !== null) return text;
				}
				return null;
			} } : {}),
		}).catch((error: Error): Outcome => ({ state: "failed", to: plan.to, from: plan.from, helper: plan.helper, error: error.message, code: "failed", config: {}, did: [], fix: [], worktrees: [], text: `I couldn't prepare your environment for ${isHeroMode(plan.to) ? "the hero" : `the ${plan.to} effort`}: ${error.message}. Ask again when you're ready.` })).then(async (outcome) => {
			await say(`katy's ${outcome.state} message`, () => scripted.note(outcome.text, thread));
			await say("the session's outcome", () => scripted.effortOutcome(thread, { to: plan.to, from: plan.from ?? "", branch: outcome.branch ?? "", state: outcome.state, error: outcome.error ?? "", code: outcome.code ?? "", worktrees: outcome.worktrees.map((w) => w.path).join("\n") }));
			held.release();
			env.emit?.({ event: "effort-switch", ...head, state: outcome.state, ...(outcome.branch ? { branch: outcome.branch } : {}), ...(outcome.error ? { error: outcome.error, code: outcome.code } : {}) });
			const { text: _text, ...rest } = outcome;
			return { ...asked, ...rest };
		}).finally(() => held.release());
		deferred = true;
		if (env.defer) {
			env.defer(job);
			return { ...asked, ...head, state: "preparing" };
		}
		// From a shell: the outcome, and a failure is ok:false (exit 1), its outcome in `details`.
		const done = await job;
		if (done.state === "failed") throw new KatyRefusal(`can't switch to ${plan.to}: ${String(done.error ?? "the switchover failed")} (its thread says what to do)`, done, typeof done.code === "string" ? done.code : "failed");
		return done;
	} finally {
		if (!deferred) held.release();
	}
}

export const BY_NAME = new Map(COMMANDS.map((command) => [command.name, command]));

/** What a failure prints: its message, a stable code an app can branch on, and an HTTP-like status. */
export function failure(error: unknown) {
	const known = error as { code?: unknown; status?: unknown; details?: unknown };
	return {
		ok: false as const,
		error: error instanceof Error ? error.message : String(error),
		code: typeof known?.code === "string" ? known.code : "error",
		status: typeof known?.status === "number" ? known.status : 500,
		...(known?.details && typeof known.details === "object" ? { details: known.details as Record<string, unknown> } : {}),
	};
}

/** The writer the untested-setup gate judges every call as: katy's own session, whoever really asks. */
const KATY_ITSELF: Writer = { session: "katy" };

export async function runCommand(name: string, params: Params, env: Env): Promise<Record<string, unknown>> {
	const command = BY_NAME.get(name);
	if (!command) throw new KatyError(`katy has no command ${JSON.stringify(name)}: one of ${COMMANDS.map((each) => each.name).join(", ")}, rpc.`, 404, "unknown-command");
	if (publishes(name, params, env.writer)) {
		const { hero, channel } = open({ ...env, gate: undefined });
		const now = await pilotPresenceOf(hero, channel, env);
		if (now.presence === "stop" && isSwitch(name, params)) {
			// A switch pushes only the pilot's own state (as katy:state save does in Rest): no work, PR or subagent. It
			// swaps BRAIN.md, though, which the wind-down writes its braindump into: it waits for Safe to switch. Fails closed:
			// only a wind-down that posted Safe to switch lets it through; none recorded (a step that failed, the moment before
			// its thread opens, a stop read back from the state ref) is refused as winding down is.
			if (now.windDown?.state !== "safe") {
				const why = now.windDown ? `katy is still winding down (the "${WIND_DOWN_TITLE}" thread), writing the braindump into this effort's brain` : `katy hasn't posted Safe to switch (no "${WIND_DOWN_TITLE}" thread is recorded yet)`;
				throw new KatyError(`Refused for now: the pilot's presence is ${PRESENCE_LABELS.stop.name} and ${why}. Wait for Safe to switch in the "${WIND_DOWN_TITLE}" thread, then switch: a switch pushes only the pilot's own state, so ${PRESENCE_LABELS.stop.name} allows it from then on.`, 423, "stopped");
			}
		} else if (now.presence === "stop") {
			throw new KatyError(`Refused: the pilot's presence is ${PRESENCE_LABELS.stop.name} (since ${now.since}${now.by ? `, by ${now.by}` : ""}), so katy:${name} publishes or starts nothing: no pushes, merges, lands, PRs or new subagents. Reads stay allowed; only the pilot leaves ${PRESENCE_LABELS.stop.name}.`, 423, "stopped");
		}
	}
	// An untested setup the pilot hasn't said yes to: katy acts on nothing, whoever asks. No writer is exempt (an rpc or a
	// token is no proof it isn't katy's own session asking), so the commands are judged as if katy's own session ran them:
	// an app's hire, fire or effort-switch waits for the yes too, though Stop lets those through.
	if (publishes(name, params, KATY_ITSELF)) {
		const { hero, channel } = open({ ...env, gate: undefined });
		// Stricter, and first: work that reaches a KnowBoss repo needs an approved model, whatever the pilot said yes to.
		// `agent --worktree` reaches the work tree's repo; every other publishing command, the hero's own origin.
		const worktree = name === "agent" ? str(params, "worktree", false) || str(params, "path", false) : "";
		const unapproved = await unapprovedWork(channel, `katy:${name}`, { hero, ...(worktree ? { worktree: resolve(env.cwd, worktree) } : {}) });
		if (unapproved) throw new KatyError(`Refused: ${unapproved}`, 423, "unapproved-model");
		const untested = await untestedSetup(channel, `katy:${name}`);
		if (untested) throw new KatyError(`Refused: ${untested}`, 423, "untested-setup");
	}
	let run = params.key === undefined ? env : { ...env, key: params.key };
	if (env.writer && GUARDED.has(name)) {
		const writer = env.writer;
		const { hero, channel } = open({ ...env, gate: undefined });
		// Checked now, to refuse before any work, and again under the log's lock before each write the command makes.
		await guardWrite(name, params, writer, hero, channel);
		run = { ...run, gate: () => guardWrite(name, params, writer, hero, channel) };
	}
	return { ok: true, ...await command.run(params, run) };
}
