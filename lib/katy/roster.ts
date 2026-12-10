import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { KatyError } from "./channel.ts";
import { git, type Hero } from "./hero.ts";
import { parseWorktrees } from "./status.ts";

// Katy's subagent roster, ported from team-nosedive's bridge (Dan Stace, 2026-12-07: "the local context should define a
// list of subagents, replacing the max concurrent number... you can give them random unique names (like "first-last") so
// both you and pilot know who is being talked about. they live in local context only"): `orchestrator: { subagents: [...] }`
// in the main checkout's `.nosedive/local/config.yaml`, its length the limit. Who works where is each worktree's own git
// config (`nosedive.agent`, `nosedive.feat`, `nosedive.dive`, `nosedive.agentSince`, set with `git config --worktree`), so
// katy derives it and nothing is posted anywhere. Work outside the hero (a cape clone, a dock, any git work tree) has no
// hero worktree config to hold it: katy records it in the main checkout's `.nosedive/local/katy/agents.json` instead.

/** How many names a missing roster gets when no `concurrent-subagents` says otherwise. */
export const DEFAULT_ROSTER = 4;
/** A roster name: lowercase `first-last`. */
export const AGENT_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;
const FIRST = ["ada", "milo", "iris", "otto", "nell", "felix", "june", "hugo", "mira", "theo", "cora", "ezra", "lena", "jasper", "ruby", "silas", "vera", "arlo", "maud", "rhys", "tess", "nico", "elsa", "bram", "ines", "leon", "wren", "oscar", "pia", "joel", "nora", "kai", "lotte", "remy", "sage", "ivo", "dora", "emil", "zara", "finn"];
const LAST = ["voss", "hart", "quill", "marsh", "keane", "lund", "pryce", "rowe", "stroud", "vance", "wilde", "ashby", "brandt", "colt", "drake", "ellery", "frost", "garnet", "holm", "ivers", "juno", "kestrel", "lark", "moss", "north", "orrin", "penn", "reyes", "sloane", "thorne", "upton", "vale", "wynn", "yates", "zeller", "bishop", "calder", "dunmore", "fenn", "gray"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A random `first-last` name not in `taken`. */
export function randomName(taken: Iterable<string> = [], pick: (n: number) => number = randomInt): string {
	const used = new Set(taken);
	for (let i = 0; i < 200; i++) {
		const n = `${FIRST[pick(FIRST.length)]}-${LAST[pick(LAST.length)]}`;
		if (!used.has(n)) return n;
	}
	for (const f of FIRST) for (const l of LAST) if (!used.has(`${f}-${l}`)) return `${f}-${l}`;
	throw new KatyError("No roster name is left.", 409, "conflict");
}

/** `n` random unique names. */
export function randomNames(n: number, taken: Iterable<string> = []): string[] {
	const out: string[] = [];
	for (let i = 0; i < n; i++) out.push(randomName([...taken, ...out]));
	return out;
}

/** The hero's local config, where the roster lives: `.nosedive/local/config.yaml` in its main checkout. */
export const configFile = (hero: Pick<Hero, "local">) => join(hero.local, "config.yaml");

const read = (file: string) => {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
};

/** Splits a YAML flow collection's inside on its top-level commas. */
function flowItems(inner: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let cur = "";
	for (const c of inner) {
		if (c === "[" || c === "{") depth++;
		if (c === "]" || c === "}") depth--;
		if (c === "," && depth === 0) {
			out.push(cur.trim());
			cur = "";
		} else cur += c;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}
const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, "$2");
const listOf = (flow: string) => {
	const m = flow.trim().match(/^\[(.*)\]$/);
	return m ? flowItems(m[1]!).map(unquote).filter(Boolean) : null;
};

/** Where the `orchestrator` mapping sits in a config's lines: a flow line, or a block of indented lines after its key. */
function orchestratorBlock(lines: string[]): { at: number; end: number; flow: Map<string, string> | null } | null {
	const at = lines.findIndex((l) => /^orchestrator:/.test(l));
	if (at < 0) return null;
	const rest = lines[at]!.replace(/^orchestrator:/, "").replace(/\s+#.*$/, "").trim();
	if (rest.startsWith("{")) {
		const inner = rest.replace(/^\{/, "").replace(/\}$/, "");
		const flow = new Map<string, string>();
		for (const item of flowItems(inner)) {
			const i = item.indexOf(":");
			if (i > 0) flow.set(item.slice(0, i).trim(), item.slice(i + 1).trim());
		}
		return { at, end: at + 1, flow };
	}
	let end = at + 1;
	while (end < lines.length && (/^\s+\S/.test(lines[end]!) || !lines[end]!.trim())) end++;
	while (end > at + 1 && !lines[end - 1]!.trim()) end--;
	return { at, end, flow: null };
}

/** The roster a config text names: its `subagents` list, else null (with `concurrent-subagents` when it has one). */
export function parseRoster(text: string | null): { names: string[] | null; concurrent: number | null } {
	const lines = (text ?? "").split("\n");
	const b = orchestratorBlock(lines);
	if (!b) return { names: null, concurrent: null };
	if (b.flow) {
		const c = Number(b.flow.get("concurrent-subagents"));
		const s = b.flow.get("subagents");
		return { names: s === undefined ? null : (listOf(s) ?? []), concurrent: Number.isInteger(c) && c > 0 ? c : null };
	}
	let names: string[] | null = null;
	let concurrent: number | null = null;
	for (let i = b.at + 1; i < b.end; i++) {
		const m = lines[i]!.match(/^(\s+)([\w-]+):\s*(.*?)\s*(#.*)?$/);
		if (!m) continue;
		if (m[2] === "concurrent-subagents") {
			const c = Number(m[3]);
			if (Number.isInteger(c) && c > 0) concurrent = c;
		}
		if (m[2] !== "subagents") continue;
		if (m[3]) names = listOf(m[3]) ?? [];
		else {
			names = [];
			for (let j = i + 1; j < b.end; j++) {
				const item = lines[j]!.match(/^\s+-\s*(.+?)\s*$/);
				if (!item) break;
				names.push(unquote(item[1]!));
			}
		}
	}
	return { names, concurrent };
}

/**
 * A config text with the roster set to `names`, the rest of the file kept: the `subagents` entry is written (or replaced)
 * as one flow list under `orchestrator`, and `concurrent-subagents`, which it replaces, goes.
 */
export function withRoster(text: string | null, names: string[]): string {
	const entry = `subagents: [${names.join(", ")}]`;
	const src = text ?? "";
	const lines = src.split("\n");
	const b = orchestratorBlock(lines);
	if (!b) return `${src}${src && !src.endsWith("\n") ? "\n" : ""}orchestrator:\n  ${entry}\n`;
	if (b.flow) {
		b.flow.delete("concurrent-subagents");
		b.flow.delete("subagents");
		const keep = [...b.flow].map(([k, v]) => `  ${k}: ${v}`);
		lines.splice(b.at, 1, "orchestrator:", ...keep, `  ${entry}`);
		return lines.join("\n");
	}
	const body = lines.slice(b.at + 1, b.end);
	const indent = body.find((l) => l.trim())?.match(/^(\s+)/)?.[1] ?? "  ";
	const kept: string[] = [];
	let placed = false;
	for (let i = 0; i < body.length; i++) {
		const m = body[i]!.match(/^(\s+)([\w-]+):\s*(.*?)\s*(#.*)?$/);
		if (m && m[1] === indent && (m[2] === "subagents" || m[2] === "concurrent-subagents")) {
			if (!placed) kept.push(`${indent}${entry}`);
			placed = true;
			if (m[2] === "subagents" && !m[3]) while (i + 1 < body.length && /^\s+-/.test(body[i + 1]!) && body[i + 1]!.match(/^(\s*)/)![1]!.length >= indent.length) i++;
			continue;
		}
		kept.push(body[i]!);
	}
	if (!placed) kept.unshift(`${indent}${entry}`);
	lines.splice(b.at + 1, body.length, ...kept);
	return lines.join("\n");
}

/** Writes a roster into the hero's local config, the rest kept. */
export function writeRoster(hero: Pick<Hero, "local">, names: string[]): void {
	const file = configFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, withRoster(read(file), names));
}

/**
 * The roster, made when missing: a config with no `subagents` list gets `concurrent-subagents` names (else 4), random and
 * unique, written in. `generated` lists the names it wrote.
 */
export function ensureRoster(hero: Pick<Hero, "local">): { names: string[]; generated: string[] } {
	const r = parseRoster(read(configFile(hero)));
	if (r.names && r.names.length) return { names: r.names, generated: [] };
	const names = randomNames(r.concurrent ?? DEFAULT_ROSTER);
	writeRoster(hero, names);
	return { names, generated: names };
}

/** Adds a name to the roster (`name`, else a new random one); returns it. A name already on it is refused. */
export function hire(hero: Pick<Hero, "local">, name?: string): string {
	const { names } = ensureRoster(hero);
	if (name && !AGENT_NAME.test(name)) throw new KatyError(`An agent is a first-last name, not ${JSON.stringify(name)}.`, 400, "invalid");
	if (name && names.includes(name)) throw new KatyError(`${name} is already on the roster.`, 409, "conflict");
	const hired = name || randomName(names);
	writeRoster(hero, [...names, hired]);
	return hired;
}

/** Takes a name off the roster: refused while it is busy, or if it is the last one. */
export function fire(hero: Hero, name: string): void {
	const { names } = ensureRoster(hero);
	if (!names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}).`, 404, "missing");
	const busy = assignments(hero).find((a) => a.agent === name);
	if (busy) throw new KatyError(`${name} is busy in ${busy.path} until its work ends (katy:agent ${name} --done).`, 409, "busy");
	if (names.length === 1) throw new KatyError("The roster keeps at least one subagent.", 409, "last");
	writeRoster(hero, names.filter((n) => n !== name));
}

/** Whether the repo reads per-worktree config (`extensions.worktreeConfig`); katy never sets it. */
export function worktreeConfigOn(dir: string): boolean {
	return git(dir, "config", "--bool", "--get", "extensions.worktreeConfig").out === "true";
}

export type WorktreeAgent = { agent: string | null; feat: string | null; dive: string | null; since: string | null };

/** A worktree's own `nosedive.agent`, `nosedive.feat`, `nosedive.dive` and `nosedive.agentSince` (ISO); null when unset. */
export function worktreeAgent(dir: string): WorktreeAgent {
	const get = (key: string) => {
		const r = git(dir, "config", "--worktree", "--get", key);
		return r.ok ? r.out || null : null;
	};
	const agent = get("nosedive.agent");
	return { agent, feat: get("nosedive.feat"), dive: get("nosedive.dive"), since: agent ? get("nosedive.agentSince") : null };
}

/**
 * Where a subagent works: a hero worktree, or (`external`) a git work tree outside the hero, with its repo (origin URL,
 * null for a hero worktree or a repo with no origin). `pr` is the pull request its work goes to, when katy named one.
 */
export type Assignment = { path: string; branch: string | null; repo: string | null; pr: string | null; external: boolean } & WorktreeAgent;

/** An agent working outside the hero, as `agents.json` keeps it. */
type ExternalRecord = { path: string; agent: string; repo: string | null; branch: string | null; pr: string | null; feat: string | null; dive: string | null; since: string };

/** Where katy keeps who works outside the hero: the main checkout's `.nosedive/local/katy/agents.json`. */
export const externalFile = (hero: Pick<Hero, "local">) => join(hero.local, "katy", "agents.json");

/**
 * The records in `agents.json` (none when it is missing). A file that doesn't parse lists none, and `strict` refuses it
 * (`bad-agents-file`), so a write never replaces records katy couldn't read.
 */
function readExternal(hero: Pick<Hero, "local">, strict = false): ExternalRecord[] {
	const text = read(externalFile(hero));
	if (!text) return [];
	let list: unknown;
	try {
		list = (JSON.parse(text) as { worktrees?: unknown }).worktrees;
	} catch {
		list = null;
	}
	if (!Array.isArray(list)) {
		if (strict) throw new KatyError(`${externalFile(hero)} isn't katy's agents file ({"worktrees":[...]}): fix or remove it first; katy changed nothing.`, 409, "bad-agents-file");
		return [];
	}
	return list.filter((each): each is ExternalRecord => Boolean(each) && typeof each.path === "string" && typeof each.agent === "string");
}

/** Writes `agents.json` whole, through a temp file renamed into place, so a reader never sees half of it. */
function writeExternal(hero: Pick<Hero, "local">, list: ExternalRecord[]): void {
	const file = externalFile(hero);
	mkdirSync(dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify({ worktrees: list }, null, "\t")}\n`);
	renameSync(temp, file);
}

/** A work tree's branch now (null when detached or gone). */
const branchOf = (dir: string) => {
	const r = existsSync(dir) ? git(dir, "symbolic-ref", "-q", "--short", "HEAD") : { ok: false, out: "" };
	return r.ok && r.out ? r.out : null;
};

/** A work tree's origin URL now (null with no origin or gone). */
const originOf = (dir: string) => {
	const r = existsSync(dir) ? git(dir, "remote", "get-url", "origin") : { ok: false, out: "" };
	return r.ok && r.out ? r.out : null;
};

/** An outside record as an assignment: its branch and repo read now, the recorded ones when it can't be read. */
const fromExternal = (r: ExternalRecord): Assignment => ({ path: r.path, branch: branchOf(r.path) ?? r.branch, repo: originOf(r.path) ?? r.repo, pr: r.pr, external: true, agent: r.agent, feat: r.feat, dive: r.dive, since: r.since });

/** Every worktree of the hero but its main checkout, with its assignment, then the work trees outside the hero an agent works in. */
export function assignments(hero: Pick<Hero, "dir" | "local">): Assignment[] {
	const on = worktreeConfigOn(hero.dir);
	const list = git(hero.dir, "worktree", "list", "--porcelain");
	const own = (list.ok ? parseWorktrees(list.out) : [])
		.filter((w) => resolve(w.path) !== resolve(hero.dir))
		.map((w) => {
			const here = on && existsSync(w.path);
			const pr = here ? git(w.path, "config", "--worktree", "--get", "nosedive.pr") : { ok: false, out: "" };
			return { path: w.path, branch: w.branch, repo: null, pr: pr.ok && pr.out ? pr.out : null, external: false, ...(here ? worktreeAgent(w.path) : { agent: null, feat: null, dive: null, since: null }) };
		});
	return [...own, ...readExternal(hero).map(fromExternal)];
}

/** At most this many changed files' mtimes are read for a worktree's last activity. */
export const ACTIVITY_FILES = 200;

/**
 * A worktree's last activity, ISO: the latest of its HEAD commit's time, the newest mtime among the files `git status`
 * lists as changed or untracked (at most ACTIVITY_FILES of them), and `since` (when its agent was assigned). Null when
 * none is known.
 */
export function lastActivity(dir: string, since: string | null = null): string | null {
	const times: number[] = [];
	const head = git(dir, "log", "-1", "--format=%ct");
	if (head.ok && head.out) times.push(Number(head.out) * 1000);
	// Raw, not trimmed: a porcelain line starts with its status columns, a space among them.
	const st = spawnSync("git", ["-C", dir, "status", "--porcelain=v1", "-z", "--untracked-files=all"], { encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
	if (st.status === 0) {
		const parts = st.stdout.split("\0");
		const paths: string[] = [];
		for (let i = 0; i < parts.length && paths.length < ACTIVITY_FILES; i++) {
			const entry = parts[i]!;
			if (entry.length < 4) continue;
			paths.push(entry.slice(3));
			// A rename or copy is followed by its old path: skip it.
			if (entry[0] === "R" || entry[0] === "C") i++;
		}
		for (const path of paths) {
			try {
				times.push(statSync(join(dir, path)).mtimeMs);
			} catch {
				// Deleted: its deletion has no time of its own.
			}
		}
	}
	if (since && !Number.isNaN(Date.parse(since))) times.push(Date.parse(since));
	const ok = times.filter((t) => Number.isFinite(t) && t > 0);
	return ok.length ? new Date(Math.max(...ok)).toISOString() : null;
}

export type RosterEntry = { name: string; busy: boolean; worktree: Assignment | null; activeAt: string | null };

/**
 * The roster with who is busy where, busy names first, the most recently active at the top (Dan Stace, 2026-12-07: "could
 * we just sort busy agents first? ordered by last activity time or something?"), then idle ones by name.
 */
export function rosterView(hero: Hero): { roster: RosterEntry[]; generated: string[]; config: string; worktreeConfig: boolean } {
	const { names, generated } = ensureRoster(hero);
	const list = assignments(hero);
	const roster = names.map((name) => {
		const w = list.find((a) => a.agent === name) ?? null;
		return { name, busy: Boolean(w), worktree: w, activeAt: w && existsSync(w.path) ? lastActivity(w.path, w.since) : null };
	});
	const at = (r: RosterEntry) => (r.activeAt ? Date.parse(r.activeAt) || 0 : 0);
	roster.sort((a, b) => (a.busy !== b.busy ? (a.busy ? -1 : 1) : a.busy && at(a) !== at(b) ? at(b) - at(a) : a.name.localeCompare(b.name)));
	return { roster, generated, config: configFile(hero), worktreeConfig: worktreeConfigOn(hero.dir) };
}

/** A pull request's URL, as `--pr` takes it. */
const PR_URL = /^https?:\/\/\S+$/;

/**
 * Gives a roster name a worktree (and its feat, dive and pull request). The name must be on the roster and idle
 * elsewhere, the work tree free of any other agent. A hero worktree (not its main checkout, which is katy's) records it
 * in its own git config: `git config --worktree nosedive.agent` (and `nosedive.feat`, `nosedive.dive`, `nosedive.pr`),
 * which needs `extensions.worktreeConfig`; katy never sets repo-level config. Any other git work tree (a cape clone, a
 * dock) is recorded in `agents.json`, with its repo (origin URL) and branch.
 */
export function assign(hero: Hero, name: string, worktree: string, ids: { feat?: string | null; dive?: string | null; pr?: string | null } = {}): Assignment {
	const { names } = ensureRoster(hero);
	if (!names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}): pick one of those, or have the pilot hire one.`, 404, "missing");
	for (const flag of ["feat", "dive"] as const) if (ids[flag] && !UUID.test(ids[flag]!)) throw new KatyError(`--${flag} takes a ${flag} doc's id, not ${ids[flag]}.`, 400, "invalid");
	if (ids.pr && !PR_URL.test(ids.pr)) throw new KatyError(`--pr takes a pull request's URL, not ${ids.pr}.`, 400, "invalid");
	const asked = resolve(worktree);
	if (!existsSync(asked)) throw new KatyError(`${worktree} is missing.`, 404, "missing");
	const top = git(asked, "rev-parse", "--show-toplevel");
	if (!top.ok || !top.out) throw new KatyError(`${worktree} isn't a git work tree.`, 400, "not-a-worktree");
	const path = resolve(top.out);
	if (path === resolve(hero.dir)) throw new KatyError(`${worktree} is the hero's main checkout, which is katy's.`, 400, "not-a-worktree");
	const list = assignments(hero);
	const w = list.find((a) => !a.external && resolve(a.path) === path);
	const other = list.find((a) => a.external && resolve(a.path) === path);
	const elsewhere = list.find((a) => a.agent === name && resolve(a.path) !== path);
	if (elsewhere) throw new KatyError(`${name} already works in ${elsewhere.path}; release it there first (katy:agent ${name} --done).`, 409, "busy");
	const holder = w?.agent ?? other?.agent ?? null;
	if (holder && holder !== name) throw new KatyError(`${holder} already works in ${path}: one subagent per worktree.`, 409, "taken");
	if (!w) {
		// Outside the hero: kept in agents.json, its repo and branch read now.
		const since = other?.since ?? new Date().toISOString();
		const record: ExternalRecord = { path, agent: name, repo: originOf(path), branch: branchOf(path), pr: ids.pr || other?.pr || null, feat: ids.feat || other?.feat || null, dive: ids.dive || other?.dive || null, since };
		writeExternal(hero, [...readExternal(hero, true).filter((r) => resolve(r.path) !== path), record]);
		return fromExternal(record);
	}
	if (!worktreeConfigOn(hero.dir)) throw new KatyError(`${hero.dir} doesn't have extensions.worktreeConfig on; the pilot turns it on (git -C ${hero.dir} config extensions.worktreeConfig true): katy never sets repo config.`, 409, "no-worktree-config");
	const set = (key: string, value: string) => {
		const r = git(w.path, "config", "--worktree", key, value);
		if (!r.ok) throw new KatyError(`git config --worktree ${key} failed in ${w.path}.`, 500, "git");
	};
	// When the name came to this worktree: a re-assignment of the same name keeps it.
	if (w.agent !== name) set("nosedive.agentSince", new Date().toISOString());
	set("nosedive.agent", name);
	if (ids.feat) set("nosedive.feat", ids.feat);
	if (ids.dive) set("nosedive.dive", ids.dive);
	if (ids.pr) set("nosedive.pr", ids.pr);
	return assignments(hero).find((a) => !a.external && resolve(a.path) === path) ?? w;
}

/**
 * Releases a roster name: unsets `nosedive.agent` and `nosedive.agentSince` in the hero worktree it works in (its feat,
 * dive and pull request stay, for the next one), or drops its record of a work tree outside the hero. An idle name is a
 * no-op (null); a name neither on the roster nor busy fails.
 */
export function release(hero: Hero, name: string): Assignment | null {
	const { names } = ensureRoster(hero);
	const w = assignments(hero).find((a) => a.agent === name) ?? null;
	if (!w && !names.includes(name)) throw new KatyError(`${name} isn't on the roster (${names.join(", ")}).`, 404, "missing");
	if (w?.external) writeExternal(hero, readExternal(hero, true).filter((r) => resolve(r.path) !== resolve(w.path)));
	else if (w) {
		git(w.path, "config", "--worktree", "--unset", "nosedive.agent");
		git(w.path, "config", "--worktree", "--unset", "nosedive.agentSince");
	}
	return w;
}
