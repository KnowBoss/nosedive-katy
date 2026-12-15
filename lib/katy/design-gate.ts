import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { diverToken, EFFORT_KIND, frontOf, rootsOf, stageOf, type Stage } from "./efforts.ts";
import { DIVE_BRANCH } from "./gitx.ts";

// design-read-only (ported from an earlier bridge cape's land gate: no code in design, so any dive created in design
// has read-only scopes, no work branch): the backstop to planning a design effort's
// dives without a work branch. It finds the dive's effort, the effort root whose `branch` the hero's current branch
// records to (a dive branch counts as its home branch), read at HEAD, so a stage move (a dash decision) counts once it is
// on the branch. None, or a stage other than design: it passes. A design effort: it fails when the dive has a scope with
// a `work-branch`, or when the dive's hero commits change anything but docs (`kb/`, `efforts/`, `*.md`,
// `.nosedive/config.yaml`). At any stage, and with no effort, it also fails a dive whose own commits move an effort
// root's stage: stage moves then happen only as separate, explicit changes (a dash
// decision). A dive's own commits are those after its first jump that its home branch doesn't hold: a rebase onto a
// newer home (which may carry a stage move) adds none. Effort roots are found by kind, wherever `roots:` puts them.

const git = (dir: string, args: string[]): string | null => {
	const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", windowsHide: true });
	return r.status === 0 ? r.stdout.replace(/\n$/, "") : null;
};
const unq = (v: string) => v.trim().replace(/^["']|["']$/g, "");
const top = (fm: string, k: string) => unq(fm.match(new RegExp(`^${k}: (.+)$`, "m"))?.[1] ?? "");
const meta = (fm: string, k: string) => unq(fm.match(new RegExp(`^  ${k}: (.+)$`, "m"))?.[1] ?? "");

type Root = { name: string; branch: string; stage: Stage; path: string };

/** The effort roots `.nosedive/config.yaml` lists at a commit, each with its branch and stage (design when unset). */
export function rootsAt(dir: string, rev: string): Root[] {
	const out: Root[] = [];
	for (const path of rootsOf(git(dir, ["show", `${rev}:.nosedive/config.yaml`]) ?? "")) {
		const fm = frontOf(git(dir, ["show", `${rev}:${path}`]));
		if (!EFFORT_KIND.test(fm)) continue;
		out.push({ name: top(fm, "name"), branch: meta(fm, "hero-branch") || meta(fm, "branch"), stage: stageOf(meta(fm, "stage")), path });
	}
	return out;
}

/** A branch's record target: its push remote's refspec when one maps it (a split home), else its upstream; null with neither. */
export function recordTarget(dir: string, branch: string): string | null {
	const line = git(dir, ["for-each-ref", "--format=%(push:remotename)%00%(push:remoteref)%00%(upstream:remoteref)", `refs/heads/${branch}`]) ?? "";
	const [pushRemote, pushRef, upRef] = line.split("\0");
	const explicit = pushRemote && git(dir, ["config", "--get-all", `remote.${pushRemote}.push`]);
	return ((explicit && pushRef) || upRef || "").replace(/^refs\/heads\//, "") || null;
}

/** The home branch a dive branch was cut from: the local branch whose diver token (sha256 of `<toplevel>/<branch>/<email>`) it carries. */
export function homeOf(dir: string, token: string, email: string | null): string | null {
	const toplevel = git(dir, ["rev-parse", "--show-toplevel"]) ?? dir;
	const emails = [email, git(dir, ["config", "user.email"])].filter((e): e is string => !!e);
	for (const b of (git(dir, ["for-each-ref", "--format=%(refname:short)", "refs/heads/"]) ?? "").split("\n").filter(Boolean)) {
		if (DIVE_BRANCH.test(b)) continue;
		for (const e of emails) if (diverToken(toplevel, b, e) === token) return b;
	}
	return null;
}

/** The repos of a dive doc's scopes that carry a `work-branch`. */
export function writableScopes(fm: string): string[] {
	const block = fm.match(/^scopes:\n((?:[ -].*\n?)*)/m)?.[1] ?? "";
	const out: string[] = [];
	let repo: string | null = null;
	for (const l of block.split("\n")) {
		const k = l.match(/^ {0,2}- ([^:\s]+):/);
		if (k) repo = k[1]!;
		if (/^\s+work-branch:/.test(l) || /^ {0,2}- [^:\s]+:\s*\{.*\bwork-branch:/.test(l)) out.push(repo ?? "?");
	}
	return out;
}

/** Whether a changed path is a doc a design dive may touch: under kb/ or efforts/, any *.md, or the roots in `.nosedive/config.yaml`. */
export const docPath = (p: string) => p.startsWith("kb/") || p.startsWith("efforts/") || p.endsWith(".md") || p === ".nosedive/config.yaml";

/**
 * The dive's own commits, oldest first: those after its first jump on HEAD that its home branch (and the home's upstream,
 * when this clone has it) doesn't hold, merges left out. `paths` limits them to commits touching those.
 */
export function ownCommits(dir: string, jump: string, home: string | null, paths: string[] = []): string[] {
	const not = [home, home && `${home}@{upstream}`].filter((r): r is string => !!r && git(dir, ["rev-parse", "-q", "--verify", `${r}^{commit}`]) !== null);
	const out = git(dir, ["rev-list", "--no-merges", "--reverse", `${jump}..HEAD`, ...(not.length ? ["--not", ...not] : []), ...(paths.length ? ["--", ...paths] : [])]);
	return (out ?? "").split("\n").filter(Boolean);
}

/**
 * The effort roots whose stage the dive's own commits changed: each own commit's roots against its parent's, by path,
 * the stage read as the kind reads it (unset is design); a root's first stage before the dive's commits against its last
 * after them. A root the dive adds or drops is no move; a move the rebase brought in isn't its.
 */
export function stageMoves(dir: string, jump: string, home: string | null = null): { name: string; from: Stage; to: Stage }[] {
	const moves = new Map<string, { name: string; from: Stage; to: Stage }>();
	for (const c of ownCommits(dir, jump, home)) {
		const before = new Map(rootsAt(dir, `${c}^`).map((e) => [e.path, e]));
		for (const e of rootsAt(dir, c)) {
			const b = before.get(e.path);
			if (!b || b.stage === e.stage) continue;
			const m = moves.get(e.path) ?? { name: e.name, from: b.stage, to: e.stage };
			moves.set(e.path, { ...m, name: e.name, to: e.stage });
		}
	}
	return [...moves.values()].filter((m) => m.from !== m.to);
}

export type Verdict = { ok: boolean; lines: string[]; effort: string | null; stage: Stage | null };

/** The verdict for a hero checkout and a dive id ('' for none). At any stage, a dive that moves an effort's stage fails. */
export function checkDive(dir: string, diveId: string): Verdict {
	const d = checkDesign(dir, diveId);
	const moves = d.jump ? stageMoves(dir, d.jump, d.home) : [];
	const moved = moves.map((m) => `design-read-only: dive ${d.diveName || diveId}'s own commits move effort ${m.name} from ${m.from} to ${m.to}: a stage moves only as a separate, explicit change (a dash decision), never inside a dive; take it out of the dive`);
	return { ok: d.ok && !moves.length, lines: [...moved, ...d.lines], effort: d.effort, stage: d.stage };
}

/** The design check alone, with the dive's name, its jump commit and its home. */
function checkDesign(dir: string, diveId: string) {
	const lines: string[] = [];
	const head = git(dir, ["symbolic-ref", "-q", "--short", "HEAD"]);
	let diveText: string | null = null;
	if (diveId) {
		try {
			diveText = readFileSync(join(dir, "kb", `${diveId}.md`), "utf8");
		} catch {}
	}
	const fm = frontOf(diveText);
	const diveName = top(fm, "name");
	// The dive's first jump on this branch: where its own commits start.
	const jumps = diveName ? (git(dir, ["log", "--format=%H", "--fixed-strings", `--grep=jump(${diveName}):`, "HEAD"]) ?? "").split("\n").filter(Boolean) : [];
	const jump = jumps.at(-1) ?? null;
	let home: string | null = null;
	let effortName: string | null = null;
	let stage: Stage | null = null;
	const done = (ok: boolean) => ({ ok, lines, diveName, jump, home, effort: effortName, stage });
	let branch = head;
	const dive = head?.match(DIVE_BRANCH);
	if (dive) {
		const email = meta(fm, "diver").split("#")[0] || null;
		branch = home = homeOf(dir, dive[1]!, email);
		if (!branch) {
			lines.push(`design-read-only: no local branch is the home of ${head}: no effort to check`);
			return done(true);
		}
	}
	if (!branch) {
		lines.push("design-read-only: HEAD is detached: no effort to check");
		return done(true);
	}
	const target = recordTarget(dir, branch);
	const efforts = rootsAt(dir, "HEAD");
	// Deliberately whoever's effort it is (no pilot filter, unlike modeOf on the trunk): the gate applies to any
	// design-stage effort that records to this branch, the trunk included.
	const effort = efforts.find((e) => e.branch === target) ?? efforts.find((e) => e.branch === branch);
	if (!effort) {
		lines.push(`design-read-only: ${branch} records to ${target ?? "nothing"}, which no effort root claims: nothing to check`);
		return done(true);
	}
	effortName = effort.name;
	stage = effort.stage;
	if (effort.stage !== "design") {
		lines.push(`design-read-only: effort ${effort.name} is at ${effort.stage}, not design: passes`);
		return done(true);
	}
	if (!diveId) {
		lines.push(`design-read-only: effort ${effort.name} is at design, but no dive is being landed: nothing to check`);
		return done(true);
	}
	let ok = true;
	if (diveText === null) lines.push(`design-read-only: no dive doc kb/${diveId}.md here: its scopes go unchecked`);
	const writable = writableScopes(fm);
	if (writable.length) {
		ok = false;
		lines.push(`design-read-only: effort ${effort.name} is at design (no code in design), but dive ${diveName || diveId} scopes ${writable.join(", ")} with a work-branch: dock them read-only (drop work-branch), or move the effort to implement first`);
	}
	if (!jump) lines.push(`design-read-only: no jump(${diveName || diveId}) commit on HEAD: the dive's hero commits go unchecked`);
	else {
		const own = ownCommits(dir, jump, home);
		const changed = own.length ? [...new Set((git(dir, ["show", "--format=", "--name-only", ...own]) ?? "").split("\n").filter(Boolean))] : [];
		const code = changed.filter((p) => !docPath(p));
		if (code.length) {
			ok = false;
			lines.push(`design-read-only: effort ${effort.name} is at design (no code in design), but dive ${diveName || diveId}'s hero commits change ${code.length} file${code.length === 1 ? "" : "s"} outside kb/, efforts/ and *.md: ${code.slice(0, 10).join(", ")}${code.length > 10 ? ", ..." : ""}`);
		}
	}
	if (ok) lines.push(`design-read-only: effort ${effort.name} is at design; dive ${diveName || diveId} is read-only and its hero commits touch only docs`);
	return done(ok);
}

/**
 * The check for a land hook gate (work's `+before land core:repo`): it sees the dive and its writable scopes only, so a
 * design effort's dive fails when any scope is writable. The effort is the current one of the hero checkout landing it.
 */
export function checkLand(dir: string, dive: { id: string; name: string }, writable: { repoId: string; branch: string }[]): Verdict {
	const v = checkDive(dir, dive.id);
	if (v.stage === "design" && writable.length && v.ok) {
		return { ...v, ok: false, lines: [`design-read-only: effort ${v.effort} is at design (no code in design), but dive ${dive.name} lands ${writable.map((s) => `${s.repoId} to ${s.branch}`).join(", ")}: dock them read-only, or move the effort to implement first`, ...v.lines] };
	}
	return v;
}
