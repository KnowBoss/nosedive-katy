import { randomBytes } from "node:crypto";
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
 * the state ref carries it as `katy/builds/<id>.jsonl`, scrubbed field by field (a pid, a port, a localhost address or a
 * /tmp/ path in an event's text is redacted, the event kept: `scrubJsonl`).
 */

export const STATUSES = ["shaping", "building", "checking", "ready", "done"] as const;
/** The statuses a note may set: `ready` is `katy:build ready`'s alone, `done` is `katy:build close`'s. */
export const NOTED_STATUSES = ["shaping", "building", "checking"] as const;

/**
 * A decision, question or friction key (`d1`, `q2`, `f3`) at the start of a note's text, and the text after it, if any:
 * only the note kind's own letter (`letter`), so a decision may start "q1 2027 is the target".
 */
export function splitKey(text: string, letter: "d" | "q" | "f"): { key: string | null; rest: string | null } {
	const m = new RegExp(`^(${letter}\\d+)(?:\\s+([\\s\\S]*\\S))?\\s*$`).exec(text);
	return m ? { key: m[1]!, rest: m[2] ?? null } : { key: null, rest: null };
}

/** A PR's check as the build keeps it: an explicit verdict, `pass` or `fail`, then what ran. */
export const CHECK = /^(pass|fail)\b[\s:,;-]*([\s\S]*)$/i;
/** A pass with nothing after it says nothing ran: it isn't a pass. */
const passed = (check: string | null) => {
	const m = CHECK.exec(check ?? "");
	return m?.[1]?.toLowerCase() === "pass" && !!m[2]?.trim();
};
/** Proof that says there is none (`no`, `none`, `n/a`, `todo`, ...) or nothing at all: no Proof. */
export const NO_PROOF = /^\s*(?:no(?:ne)?|n\/?a|nil|null|nothing|todo|tbd|pending|-+|\?+)?\s*\.?\s*$/i;
const hasProof = (proof: string | null | undefined) => typeof proof === "string" && !NO_PROOF.test(proof);

/** The runnable command for a step on a build, for refusal hints. */
const cmd = (id: string, rest: string) => `\`katy:build note ${id} ${rest}\``;
export const WHATS = ["status", "feat", "dive", "pr", "decision", "question", "friction", "look", "difit", "log"] as const;
export type What = (typeof WHATS)[number];

export type BuildEvent = { id?: string; seq?: number; target?: string; fresh?: boolean; at: string; op: "start" | "note" | "ready" | "close"; what?: What; text?: string; by?: string; ref?: string; state?: string; proof?: string; check?: string; owner?: string; fix?: string; why?: string; thing?: string; feat?: string; session?: string; reason?: string };

/** A keyed item: `key` (`d1`) is its place in the record, `eid` the id of the event that made it, which notes target. */
type Keyed = { key: string; text: string; at: string; eid?: string | null };
const LETTER = { decision: "d", question: "q", friction: "f" } as const;
export type Build = {
	id: string;
	thing: string;
	feat: string | null;
	status: string;
	started: string;
	session: string | null;
	dives: { id: string; state: string | null; by: string | null; ref: string | null }[];
	prs: { url: string; state: string | null; proof: string | null; check: string | null; eid?: string | null }[];
	decisions: (Keyed & { by: string | null })[];
	questions: (Keyed & { by: string | null; state: string; answer: string | null })[];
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

/**
 * A new build's id: its date and 8 random hex digits, unique across the pilot's machines (two machines starting builds
 * on the same day never mint the same id), and nothing from the thing's text (which may name a port or a pid).
 */
export function newId(hero: Hero, now: Date): string {
	let id: string;
	do id = `${now.toISOString().slice(0, 10)}-${randomBytes(4).toString("hex")}`;
	while (existsSync(buildFile(hero, id)));
	return id;
}

/** A new event's id: what the state ref's merge dedupes a record's events by. */
const eventId = () => randomBytes(8).toString("hex");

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
	// `seq` is a hybrid logical clock: the event's time in ms, or one more than any `seq` this machine's copy holds
	// (another machine's too, once restored), whichever is later. A merge orders by it: what a machine wrote after
	// seeing an event sorts after it whatever the clocks say, and events neither machine had seen sort by time.
	let seq = 0;
	for (const line of (before ?? "").split("\n")) {
		try {
			const n = (JSON.parse(line) as BuildEvent).seq;
			if (typeof n === "number" && n > seq) seq = n;
		} catch { /* a cut-short line */ }
	}
	appendFileSync(file, `${before && !before.endsWith("\n") ? "\n" : ""}${JSON.stringify({ id: eventId(), seq: Math.max(Date.parse(event.at) || 0, seq + 1), ...event })}\n`);
}

/** Folds a build's events into what it is now. */
export function fold(id: string, list: BuildEvent[]): Build {
	const start = list[0]!;
	const build: Build = {
		id, thing: start.thing ?? "", feat: start.feat ?? null, status: start.feat ? "building" : "shaping", started: start.at, session: start.session ?? null,
		dives: [], prs: [], decisions: [], questions: [], friction: [], look: null, difit: null, log: [], closed: null, updated: start.at,
	};
	// An item's key (`d1`), alone or with text after it, updates that item (the text, when given); other text adds one.
	// A note that names the event which made its item (`target`, as noteBuild records it) updates that item whatever its
	// key is now: two machines' records merged by time can renumber keys, never move a note to another item.
	// A targeted note that comes before its item (another machine's clock a little behind) waits for it.
	const pending = new Map<string, ((item: Keyed) => void)[]>();
	const keyed = <T extends Keyed>(items: T[], event: BuildEvent, letter: "d" | "q" | "f", make: (text: string) => T, update: (item: T, text: string | null) => void) => {
		const { key, rest } = splitKey(event.text ?? "", letter);
		const found = event.target ? items.find((item) => item.eid === event.target) : key && !event.fresh ? items.find((item) => item.key === key) : undefined;
		if (found) update(found, rest);
		else if (event.target) pending.set(event.target, [...(pending.get(event.target) ?? []), (item) => update(item as T, rest)]);
		else {
			const item = { ...make(event.text ?? ""), eid: event.id ?? null };
			items.push(item);
			update(item, null);
			for (const later of (item.eid && pending.get(item.eid)) || []) later(item);
			if (item.eid) pending.delete(item.eid);
		}
	};
	const byId = new Map(list.flatMap((event) => (event.id ? [[event.id, event] as const] : [])));
	for (const event of list.slice(1)) {
		// A closed build is done: an event after its close (another machine's, merged in by time) changes nothing.
		if (build.closed) continue;
		build.updated = event.at;
		if (event.op === "close") {
			build.closed = { at: event.at, reason: event.reason ?? null };
			build.status = "done";
			continue;
		}
		// Only `katy:build ready` marks a build ready, once nothing is missing: its own event, never a status note.
		if (event.op === "ready") build.status = "ready";
		const text = event.text ?? "";
		switch (event.what) {
			case "status":
				// A status note can't say ready (only `ready` can) or done (only `close` can).
				if ((NOTED_STATUSES as readonly string[]).includes(text)) build.status = text;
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
				// A note on a known PR targets the event that added it: two PRs whose urls the scrub redacted alike stay two.
				// A new PR with the same url as one already here is that PR (two machines noting it), unless its url was redacted.
				// A note targeting a PR event that merged into an earlier one (both machines noted the url) finds it by that url.
				const via = event.target ? byId.get(event.target)?.text : undefined;
				let pr = event.target ? build.prs.find((one) => one.eid === event.target) ?? (via && via !== "<machine-local>" ? build.prs.find((one) => one.url === via) : undefined) : event.fresh && text === "<machine-local>" ? undefined : build.prs.find((one) => one.url === text);
				if (!pr) build.prs.push((pr = { url: text, state: null, proof: null, check: null, eid: event.id ?? null }));
				if (event.state) pr.state = event.state;
				if (event.proof) pr.proof = event.proof;
				if (event.check) pr.check = event.check;
				break;
			}
			case "decision":
				keyed(build.decisions, event, "d", (text) => ({ key: `d${build.decisions.length + 1}`, text, at: event.at, by: null }), (item, text) => {
					if (text) item.text = text;
					if (event.by) item.by = event.by;
				});
				break;
			case "question":
				keyed(build.questions, event, "q", (text) => ({ key: `q${build.questions.length + 1}`, text, at: event.at, by: null, state: "open", answer: null }), (item, text) => {
					// Text after the key with `--state answered` is the answer: the question stays as it was asked.
					if (text && event.state === "answered") item.answer = text;
					else if (text) item.text = text;
					if (event.by) item.by = event.by;
					if (event.state) item.state = event.state;
				});
				break;
			case "friction":
				keyed(build.friction, event, "f", (text) => ({ key: `f${build.friction.length + 1}`, text, at: event.at, owner: null, fix: null, state: null, why: null }), (item, text) => {
					if (text) item.text = text;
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
		// Ready holds only while nothing is missing: a later failing check, a new or reopened question, a blocked dive
		// takes it back to checking, until `katy:build ready` again.
		if (build.status === "ready" && notReady(build).length) build.status = "checking";
	}
	return build;
}

export function readBuild(hero: Hero, id: string): Build {
	return fold(id, events(hero, id));
}

/** Starts a build record: the thing as the pilot said it, and its feat when katy already knows it. */
export function startBuild(hero: Hero, thing: string, options: { feat?: string; session?: string; now?: Date } = {}): Build {
	const now = options.now ?? new Date();
	const id = newId(hero, now);
	append(hero, id, { at: now.toISOString(), op: "start", thing, ...(options.feat ? { feat: options.feat } : {}), ...(options.session ? { session: options.session } : {}) });
	return readBuild(hero, id);
}

export type NoteOptions = { by?: string; ref?: string; state?: string; proof?: string; check?: string; owner?: string; fix?: string; why?: string; now?: Date };

/**
 * Adds one event to a build: `status` (shaping, building, checking: `ready` marks it ready, `close` done), `feat`,
 * `dive <id>`, `pr <url>` (`--state`, `--proof`, `--check pass|fail <what ran>`), `decision <text> --by <who>`,
 * `question <text>` (open until `--state answered`), `friction <text> --owner <cape>` (`--fix <url>`, or `--state wontfix
 * --why <reason>`), `look` (what the pilot should look at), `difit <url>` or `log <text>`. A decision, question or
 * friction item is updated by its key (`d1`, `q1`, `f1`) as the text, with any text after the key as its new text.
 */
export function noteBuild(hero: Hero, id: string, what: string, text: string, options: NoteOptions = {}): { build: Build; key: string | null } {
	if (!(WHATS as readonly string[]).includes(what)) throw new KatyError(`katy:build note takes ${WHATS.join(", ")}, not ${JSON.stringify(what)}.`, 400, "invalid");
	if (!text.trim()) throw new KatyError(`Give the ${what}'s text.`, 400, "invalid");
	if (what === "status" && text === "ready") throw new KatyError(`A note can't mark a build ready: \`katy:build ready ${id}\` does, once nothing is missing.`, 400, "invalid");
	if (what === "status" && text === "done") throw new KatyError(`A note can't mark a build done: \`katy:build close ${id}\` does.`, 400, "invalid");
	if (what === "status" && !(NOTED_STATUSES as readonly string[]).includes(text)) throw new KatyError(`A note sets a build's status to one of ${NOTED_STATUSES.join(", ")}, not ${JSON.stringify(text)}.`, 400, "invalid");
	if (options.check !== undefined && options.check !== "" && !CHECK.test(options.check)) throw new KatyError(`A PR's check starts with its verdict, pass or fail: ${cmd(id, `pr <url> --check "pass: <what ran>"`)} (or "fail: <what failed>").`, 400, "invalid");
	if (options.check !== undefined && options.check !== "" && /^pass$/i.test(CHECK.exec(options.check)?.[1] ?? "") && !CHECK.exec(options.check)?.[2]?.trim()) throw new KatyError(`A pass says what ran: ${cmd(id, `pr <url> --check "pass: <what ran>"`)}.`, 400, "invalid");
	if (options.proof !== undefined && options.proof !== "" && !hasProof(options.proof)) throw new KatyError(`${JSON.stringify(options.proof)} isn't Proof: ${cmd(id, `pr <url> --proof <url>`)}, or --proof inline when the description holds it; with no Proof yet, leave --proof off.`, 400, "invalid");
	const before = readBuild(hero, id);
	if (before.closed) throw new KatyError(`Build ${id} is closed (${before.closed.reason ?? "done"}): start a new one.`, 409, "closed");
	const letter = what === "decision" || what === "question" || what === "friction" ? LETTER[what] : null;
	const knownPr = what === "pr" ? before.prs.find((one) => one.url === text) : undefined;
	const { key } = letter ? splitKey(text, letter) : { key: null };
	let target: string | undefined;
	let fresh = what === "pr" && !knownPr;
	if (knownPr?.eid) target = knownPr.eid;
	if (key) {
		const items = what === "decision" ? before.decisions : what === "question" ? before.questions : before.friction;
		const item = (items as Keyed[]).find((one) => one.key === key);
		// A key alone must name an item; with text after it and no such item, it is a new item's text ("q1 or q2 launch?").
		if (!item && !splitKey(text, letter!).rest) throw new KatyError(`Build ${id} has no ${what} ${key}.`, 404, "missing");
		if (item?.eid) target = item.eid;
		if (!item) fresh = true;
	}
	const now = options.now ?? new Date();
	const { now: _now, ...rest } = options;
	const extra = Object.fromEntries(Object.entries(rest).filter(([, value]) => typeof value === "string" && value));
	append(hero, id, { at: now.toISOString(), op: "note", what: what as What, text, ...extra, ...(target ? { target } : {}), ...(fresh ? { fresh } : {}) });
	const build = readBuild(hero, id);
	const items = what === "decision" ? build.decisions : what === "question" ? build.questions : what === "friction" ? build.friction : null;
	const found = items ? ((target ? (items as Keyed[]).find((item) => item.eid === target) : undefined) ?? items.find((item) => item.key === key) ?? items[items.length - 1])!.key : null;
	return { build, key: found };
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
 * What still stands between a build and "ready for you to look at", each with the command that fixes it: no PR, a PR
 * with no Proof, no moot or check, or a check that isn't a pass, an
 * open blocking question, a blocked dive, a friction item with neither a fix PR nor `wontfix` and its reason, and no summary of what
 * to look at.
 */
export function notReady(build: Build): string[] {
	const out: string[] = [];
	const id = build.id;
	const prs = build.prs.filter((pr) => !CLOSED_PR.test(pr.state ?? ""));
	if (!prs.length) out.push(`no PR yet (${cmd(id, "pr <url> --state draft")})`);
	for (const pr of prs) {
		if (!hasProof(pr.proof)) out.push(`${pr.url} has no Proof (${cmd(id, `pr ${pr.url} --proof <url>`)}, or --proof inline when the description holds it)`);
		if (!pr.check) out.push(`${pr.url} has no moot or check (${cmd(id, `pr ${pr.url} --check "pass: <what ran>"`)})`);
		else if (!passed(pr.check)) out.push(`${pr.url}'s check didn't pass (${pr.check}): fix it, then ${cmd(id, `pr ${pr.url} --check "pass: <what ran>"`)}`);
	}
	for (const question of build.questions) if (question.state === "open") out.push(`question ${question.key} is still open (${cmd(id, `question ${question.key} --state answered --by <who>`)}): ${question.text}`);
	for (const dive of build.dives) if (dive.state === "blocked") out.push(`dive ${dive.id} is blocked (${cmd(id, `dive ${dive.id} --state <state>`)} once it isn't)`);
	for (const item of build.friction) {
		if (item.fix) continue;
		if (item.state !== "wontfix") out.push(`friction ${item.key} has no fix PR (${cmd(id, `friction ${item.key} --fix <url>`)}, or --state wontfix --why <reason>): ${item.text}`);
		else if (!item.why) out.push(`friction ${item.key} is wontfix with no reason (${cmd(id, `friction ${item.key} --why <reason>`)})`);
	}
	if (!build.look) out.push(`no summary of what to look at (${cmd(id, "look <text>")})`);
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
		for (const item of build.questions) lines.push(`- ${item.key} ${item.state}: ${item.text}${item.answer ? ` Answer: ${item.answer}` : ""}${item.by ? ` (${item.by})` : ""}`);
	}
	if (build.friction.length) {
		lines.push("", "Always-improve:");
		for (const item of build.friction) lines.push(`- ${item.text}${item.owner ? ` (${item.owner})` : ""}: ${item.fix ?? (item.state === "wontfix" ? `won't fix: ${item.why ?? "no reason given"}` : "open")}`);
	}
	return `${lines.join("\n")}\n`;
}

/**
 * The ready report, once nothing stands in the way (`not-ready` names what does, as `details.missing`; a closed build is
 * `closed`): marks the build ready, its own `ready` event, and returns the message katy sends the pilot, once.
 */
export function readyBuild(hero: Hero, id: string, now = new Date()): { build: Build; report: string } {
	const before = readBuild(hero, id);
	if (before.closed) throw new KatyError(`Build ${id} is closed (${before.closed.reason ?? "done"}): it can't be ready; start a new one.`, 409, "closed");
	const missingItems = notReady(before);
	if (missingItems.length) {
		const error = new KatyError(`Build ${id} isn't ready: ${missingItems.join("; ")}.`, 409, "not-ready") as KatyError & { details?: unknown };
		error.details = { missing: missingItems };
		throw error;
	}
	if (before.status !== "ready") append(hero, id, { at: now.toISOString(), op: "ready" });
	const build = readBuild(hero, id);
	return { build, report: renderBuild(build, `Ready for you to look at: ${build.thing}`) };
}
