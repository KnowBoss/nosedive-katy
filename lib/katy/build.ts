import { appendFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { KatyError } from "./channel.ts";
import type { Hero } from "./hero.ts";
import { missing, read, unreadable } from "./live-state.ts";

/**
 * Katy's build records (goal katy-build): "katy, build <thing>" runs shape, dives, PRs, checks and fixes through
 * subagents and reports once, "ready for you to look at". The record of one build is what a compaction must not lose:
 * the thing, its feat, the dives, the PRs with their Proof and check, the decisions and who made them, the blocking
 * questions, the friction in katy's own tooling with its fix (always-improve), and a log.
 *
 * One append-only JSON-lines file per build, `<hero>/.nosedive/local/katy/builds/<id>.jsonl`, one event per line, so
 * the state ref carries it as `katy/builds/<id>.jsonl` and scrubbing (a line naming a pid, a port, a localhost address
 * or a /tmp/ path is never saved) drops whole events, never half of one.
 */

export const STATUSES = ["shaping", "building", "checking", "ready", "done"] as const;
export const WHATS = ["status", "feat", "dive", "pr", "decision", "question", "friction", "look", "difit", "log"] as const;
export type What = (typeof WHATS)[number];

export type BuildEvent = { at: string; op: "start" | "note" | "close"; what?: What; text?: string; by?: string; ref?: string; state?: string; proof?: string; check?: string; owner?: string; fix?: string; why?: string; thing?: string; feat?: string; session?: string; reason?: string };

type Keyed = { key: string; text: string; at: string };
export type Build = {
	id: string;
	thing: string;
	feat: string | null;
	status: string;
	started: string;
	session: string | null;
	dives: { id: string; state: string | null; by: string | null; ref: string | null }[];
	prs: { url: string; state: string | null; proof: string | null; check: string | null }[];
	decisions: (Keyed & { by: string | null })[];
	questions: (Keyed & { by: string | null; state: string })[];
	friction: (Keyed & { owner: string | null; fix: string | null; state: string | null; why: string | null })[];
	look: string | null;
	difit: string | null;
	log: { at: string; text: string }[];
	closed: { at: string; reason: string | null } | null;
	updated: string;
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
export const buildsDir = (hero: Hero) => join(hero.local, "katy", "builds");
export const buildFile = (hero: Hero, id: string) => join(buildsDir(hero), `${id}.jsonl`);
/** A build's path on the pilot's state ref. */
export const buildStatePath = (id: string) => `katy/builds/${id}.jsonl`;
/** The build id a state path names, or null. */
export const buildOfStatePath = (path: string) => {
	const id = /^katy\/builds\/([^/]+)\.jsonl$/.exec(path)?.[1];
	return id && NAME.test(id) ? id : null;
};

/** The build ids on this machine, oldest first (ids start with their date). */
export function buildIds(hero: Hero): string[] {
	const dir = buildsDir(hero);
	try {
		return readdirSync(dir)
			.filter((name) => name.endsWith(".jsonl"))
			.map((name) => name.slice(0, -".jsonl".length))
			.filter((id) => NAME.test(id))
			.sort();
	} catch (error) {
		if (missing(error)) return [];
		return unreadable(dir, error);
	}
}

/** A readable id for a new build: its date and a slug of the thing, `-2`, `-3`... when taken. */
export function newId(hero: Hero, thing: string, now: Date): string {
	const slug = thing.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "build";
	const base = `${now.toISOString().slice(0, 10)}-${slug}`;
	let id = base;
	for (let n = 2; existsSync(buildFile(hero, id)); n++) id = `${base}-${n}`;
	return id;
}

function events(hero: Hero, id: string): BuildEvent[] {
	if (!NAME.test(id)) throw new KatyError(`No build ${JSON.stringify(id)}: \`katy:build list\` names them.`, 404, "missing");
	const text = read(buildFile(hero, id));
	if (text === null) throw new KatyError(`No build ${id} in this hero: \`katy:build list\` names them (\`katy:state restore\` brings another machine's).`, 404, "missing");
	const out: BuildEvent[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			out.push(JSON.parse(line) as BuildEvent);
		} catch {
			// A line cut short (a crash mid-write) is skipped, not fatal: every other event still counts.
		}
	}
	if (out[0]?.op !== "start") throw new KatyError(`Build ${id} has no start event: its file is not a build record.`, 409, "invalid");
	return out;
}

function append(hero: Hero, id: string, event: BuildEvent) {
	mkdirSync(buildsDir(hero), { recursive: true });
	const file = buildFile(hero, id);
	// After a line cut short (a crash mid-write), start on a fresh line so this event stays whole.
	const before = read(file);
	appendFileSync(file, `${before && !before.endsWith("\n") ? "\n" : ""}${JSON.stringify(event)}\n`);
}

/** Folds a build's events into what it is now. */
export function fold(id: string, list: BuildEvent[]): Build {
	const start = list[0]!;
	const build: Build = {
		id, thing: start.thing ?? "", feat: start.feat ?? null, status: start.feat ? "building" : "shaping", started: start.at, session: start.session ?? null,
		dives: [], prs: [], decisions: [], questions: [], friction: [], look: null, difit: null, log: [], closed: null, updated: start.at,
	};
	const keyed = <T extends Keyed>(items: T[], event: BuildEvent, make: () => T, update: (item: T) => void) => {
		const found = items.find((item) => item.key === event.text);
		if (found) update(found);
		else {
			const item = make();
			items.push(item);
			update(item);
		}
	};
	for (const event of list.slice(1)) {
		build.updated = event.at;
		if (event.op === "close") {
			build.closed = { at: event.at, reason: event.reason ?? null };
			build.status = "done";
			continue;
		}
		const text = event.text ?? "";
		switch (event.what) {
			case "status":
				build.status = text;
				break;
			case "feat":
				build.feat = text;
				break;
			case "dive": {
				let dive = build.dives.find((one) => one.id === text);
				if (!dive) build.dives.push((dive = { id: text, state: null, by: null, ref: null }));
				if (event.state) dive.state = event.state;
				if (event.by) dive.by = event.by;
				if (event.ref) dive.ref = event.ref;
				break;
			}
			case "pr": {
				let pr = build.prs.find((one) => one.url === text);
				if (!pr) build.prs.push((pr = { url: text, state: null, proof: null, check: null }));
				if (event.state) pr.state = event.state;
				if (event.proof) pr.proof = event.proof;
				if (event.check) pr.check = event.check;
				break;
			}
			case "decision":
				keyed(build.decisions, event, () => ({ key: `d${build.decisions.length + 1}`, text, at: event.at, by: null }), (item) => {
					if (item.key !== text) item.text = text;
					if (event.by) item.by = event.by;
				});
				break;
			case "question":
				keyed(build.questions, event, () => ({ key: `q${build.questions.length + 1}`, text, at: event.at, by: null, state: "open" }), (item) => {
					if (item.key !== text) item.text = text;
					if (event.by) item.by = event.by;
					if (event.state) item.state = event.state;
				});
				break;
			case "friction":
				keyed(build.friction, event, () => ({ key: `f${build.friction.length + 1}`, text, at: event.at, owner: null, fix: null, state: null, why: null }), (item) => {
					if (item.key !== text) item.text = text;
					if (event.owner) item.owner = event.owner;
					if (event.fix) item.fix = event.fix;
					if (event.why) item.why = event.why;
					if (event.state) item.state = event.state;
				});
				break;
			case "look":
				build.look = text;
				break;
			case "difit":
				build.difit = text;
				break;
			case "log":
				build.log.push({ at: event.at, text });
				break;
		}
	}
	return build;
}

export function readBuild(hero: Hero, id: string): Build {
	return fold(id, events(hero, id));
}

/** Starts a build record: the thing as the pilot said it, and its feat when katy already knows it. */
export function startBuild(hero: Hero, thing: string, options: { feat?: string; session?: string; now?: Date } = {}): Build {
	const now = options.now ?? new Date();
	const id = newId(hero, thing, now);
	append(hero, id, { at: now.toISOString(), op: "start", thing, ...(options.feat ? { feat: options.feat } : {}), ...(options.session ? { session: options.session } : {}) });
	return readBuild(hero, id);
}

export type NoteOptions = { by?: string; ref?: string; state?: string; proof?: string; check?: string; owner?: string; fix?: string; why?: string; now?: Date };

/**
 * Adds one event to a build: `status` (shaping, building, checking, ready, done), `feat`, `dive <id>`, `pr <url>`
 * (`--state`, `--proof`, `--check`), `decision <text> --by <who>`, `question <text>` (open until `--state answered`),
 * `friction <text> --owner <cape>` (`--fix <url>`, or `--state wontfix --why <reason>`), `look` (what the
 * pilot should look at), `difit <url>` or `log <text>`. A decision, question or friction item is updated by its key
 * (`d1`, `q1`, `f1`) as the text.
 */
export function noteBuild(hero: Hero, id: string, what: string, text: string, options: NoteOptions = {}): { build: Build; key: string | null } {
	if (!(WHATS as readonly string[]).includes(what)) throw new KatyError(`katy:build note takes ${WHATS.join(", ")}, not ${JSON.stringify(what)}.`, 400, "invalid");
	if (!text.trim()) throw new KatyError(`Give the ${what}'s text.`, 400, "invalid");
	if (what === "status" && !(STATUSES as readonly string[]).includes(text)) throw new KatyError(`A build's status is one of ${STATUSES.join(", ")}, not ${JSON.stringify(text)}.`, 400, "invalid");
	const before = readBuild(hero, id);
	if (before.closed) throw new KatyError(`Build ${id} is closed (${before.closed.reason ?? "done"}): start a new one.`, 409, "closed");
	if (/^[dqf]\d+$/.test(text)) {
		const items = what === "decision" ? before.decisions : what === "question" ? before.questions : what === "friction" ? before.friction : null;
		if (items && !items.some((item) => item.key === text)) throw new KatyError(`Build ${id} has no ${what} ${text}.`, 404, "missing");
	}
	const now = options.now ?? new Date();
	const { now: _now, ...rest } = options;
	const extra = Object.fromEntries(Object.entries(rest).filter(([, value]) => typeof value === "string" && value));
	append(hero, id, { at: now.toISOString(), op: "note", what: what as What, text, ...extra });
	const build = readBuild(hero, id);
	const items = what === "decision" ? build.decisions : what === "question" ? build.questions : what === "friction" ? build.friction : null;
	const key = items ? (items.find((item) => item.key === text) ?? items[items.length - 1])!.key : null;
	return { build, key };
}

export function closeBuild(hero: Hero, id: string, reason?: string, now = new Date()): Build {
	const before = readBuild(hero, id);
	if (before.closed) return before;
	append(hero, id, { at: now.toISOString(), op: "close", ...(reason ? { reason } : {}) });
	return readBuild(hero, id);
}

/** The open builds (`all`: closed ones too), newest activity first. */
export function listBuilds(hero: Hero, all = false) {
	const out: { id: string; thing: string; status: string; feat: string | null; prs: number; friction: number; updated: string }[] = [];
	for (const id of buildIds(hero)) {
		let build: Build;
		try {
			build = readBuild(hero, id);
		} catch {
			continue;
		}
		if (build.closed && !all) continue;
		out.push({ id, thing: build.thing, status: build.status, feat: build.feat, prs: build.prs.length, friction: build.friction.length, updated: build.updated });
	}
	return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

const CLOSED_PR = /^(closed|abandoned)$/i;

/**
 * What still stands between a build and "ready for you to look at": no PR, a PR with no Proof or no moot or check, an
 * open blocking question, a blocked dive, a friction item with neither a fix PR nor `wontfix` and its reason, and no summary of what
 * to look at.
 */
export function notReady(build: Build): string[] {
	const out: string[] = [];
	const prs = build.prs.filter((pr) => !CLOSED_PR.test(pr.state ?? ""));
	if (!prs.length) out.push("no PR yet (`build note <id> pr <url> --state draft`)");
	for (const pr of prs) {
		if (!pr.proof) out.push(`${pr.url} has no Proof (\`--proof <url>\`, or "inline" when the description holds it)`);
		if (!pr.check) out.push(`${pr.url} has no moot or check (\`--check <result>\`)`);
	}
	for (const question of build.questions) if (question.state === "open") out.push(`question ${question.key} is still open: ${question.text}`);
	for (const dive of build.dives) if (dive.state === "blocked") out.push(`dive ${dive.id} is blocked`);
	for (const item of build.friction) {
		if (item.fix) continue;
		if (item.state !== "wontfix") out.push(`friction ${item.key} has no fix PR (\`--fix <url>\`) or \`--state wontfix --why <reason>\`: ${item.text}`);
		else if (!item.why) out.push(`friction ${item.key} is wontfix with no reason (\`--why <reason>\`)`);
	}
	if (!build.look) out.push("no summary of what to look at (`build note <id> look <text>`)");
	return out;
}

/** The build as markdown, the shape the ready report takes. */
export function renderBuild(build: Build, heading = `Build ${build.id}: ${build.thing}`): string {
	const lines = [`**${heading}**`, "", `- Status: ${build.status}${build.feat ? `; feat: ${build.feat}` : ""}`];
	if (build.difit) lines.push(`- difit: ${build.difit}`);
	if (build.look) lines.push(`- What to look at: ${build.look}`);
	if (build.prs.length) {
		lines.push("", "PRs:");
		for (const pr of build.prs) lines.push(`- ${pr.url}: ${pr.state ?? "?"}; Proof: ${pr.proof ?? "none"}; check: ${pr.check ?? "none"}`);
	}
	if (build.dives.length) {
		lines.push("", "Dives:");
		for (const dive of build.dives) lines.push(`- ${dive.id}${dive.state ? `: ${dive.state}` : ""}${dive.by ? ` (${dive.by})` : ""}`);
	}
	if (build.decisions.length) {
		lines.push("", "Decided:");
		for (const item of build.decisions) lines.push(`- ${item.text}${item.by ? ` (${item.by})` : ""}`);
	}
	if (build.questions.length) {
		lines.push("", "Questions:");
		for (const item of build.questions) lines.push(`- ${item.key} ${item.state}: ${item.text}${item.by ? ` (${item.by})` : ""}`);
	}
	if (build.friction.length) {
		lines.push("", "Always-improve:");
		for (const item of build.friction) lines.push(`- ${item.text}${item.owner ? ` (${item.owner})` : ""}: ${item.fix ?? (item.state === "wontfix" ? `won't fix: ${item.why ?? "no reason given"}` : "open")}`);
	}
	return `${lines.join("\n")}\n`;
}

/**
 * The ready report, once nothing stands in the way (`not-ready` names what does, as `details.missing`): marks the build
 * ready and returns the message katy sends the pilot, once.
 */
export function readyBuild(hero: Hero, id: string, now = new Date()): { build: Build; report: string } {
	const before = readBuild(hero, id);
	const missingItems = notReady(before);
	if (missingItems.length) {
		const error = new KatyError(`Build ${id} isn't ready: ${missingItems.join("; ")}.`, 409, "not-ready") as KatyError & { details?: unknown };
		error.details = { missing: missingItems };
		throw error;
	}
	const build = before.status === "ready" ? before : noteBuild(hero, id, "status", "ready", { now }).build;
	return { build, report: renderBuild(build, `Ready for you to look at: ${build.thing}`) };
}
