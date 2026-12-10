import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { KatyPresence } from "./channel.ts";
import { frontMatter, git, mainCheckout, type Hero } from "./hero.ts";
import { assignments, nameOfAgent, worktreeAgent } from "./roster.ts";

// Who asks for an approval, ported from team-nosedive's approve hook (Dan Stace, 2026-12-08: "can we have the approvals say
// the name of the subagent (or KATY if it's you) asking for the thing? and also list the feat in question, if there is
// one"; on a card reading "KATY wants to land 01a25738-…": "the dive id in this request is not useful. it should be a link
// to the dive doc, showing its name"). The hook is an app's (brij's); katy decides who asks, from its claim and the
// worktree's own git config, which `katy:agent` sets.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A dive branch: `nosedive-<token>-<dive id>`. */
const DIVE_BRANCH = /^nosedive-[0-9a-f]{12}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export type DocRef = { id: string; name: string | null; path: string | null };

export type Asker = {
	/** The card's short name: "KATY", a roster name ("maud-drake"), "a subagent of KATY", or another session's. */
	name: string;
	/** The long form: "maud-drake, a general-purpose subagent (a04ed4ad) of KATY (claude-code session 5c1f0a2b)". */
	long: string;
	/** katy (the claiming session), agent (a roster name), subagent (none where it runs), session (not katy's). */
	kind: "katy" | "agent" | "subagent" | "session";
	/** The roster name where the command runs, even when katy itself asks there. */
	agent: string | null;
	feat: DocRef | null;
	dive: (DocRef & { feat: string | null }) | null;
	/** The hero worktree the command runs in (its main checkout included), else null. */
	worktree: string | null;
	katy: { session: string; harness: string } | null;
};

const toplevel = (dir: string) => {
	const top = git(dir, "rev-parse", "--show-toplevel");
	return top.ok && top.out ? top.out : null;
};

/**
 * The hero checkout a directory is in: its own repo's top when that is one of the hero's worktrees, else the nearest
 * enclosing one (a subject repo under a worktree's `workspace/` belongs to that worktree). Null outside the hero.
 */
export function heroWorktreeOf(hero: Pick<Hero, "dir">, dir: string): string | null {
	let at = resolve(dir);
	while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
	for (let hops = 0; hops < 16; hops++) {
		const top = toplevel(at);
		if (!top) return null;
		try {
			if (resolve(mainCheckout(top)) === resolve(hero.dir)) return top;
		} catch {
			return null;
		}
		const up = dirname(top);
		if (up === top) return null;
		at = up;
	}
	return null;
}

/**
 * A session's short id for a card: the hex after a harness prefix (`claude-code-5c1f0a2b`, as the skill makes them),
 * else its first 8 characters (a uuid's first group).
 */
export const shortSession = (session: string) => /^[a-z][a-z-]*-([0-9a-f]{8,})$/.exec(session)?.[1]?.slice(0, 8) ?? session.slice(0, 8);

/** A kb doc by id: its name and path, from the first checkout that has it. */
export function docRef(id: string, checkouts: (string | null)[]): DocRef & { feat: string | null } {
	for (const dir of checkouts) {
		if (!dir) continue;
		const path = join(dir, "kb", `${id}.md`);
		if (!existsSync(path)) continue;
		const text = readFileSync(path, "utf8");
		const feat = /^meta:\s*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+feat:\s*(\S+)/m.exec(text)?.[1]?.replace(/^["']|["']$/g, "") ?? null;
		return { id, name: frontMatter(text, "name"), path, feat };
	}
	return { id, name: null, path: null, feat: null };
}

/**
 * Who asks for a command that runs in `cwd`: KATY for the claiming session (never the worktree's roster name: katy may
 * work anywhere), a subagent by the roster name of the worktree it runs in, else "a subagent of KATY"; a session that is
 * not katy's by its short id. With the feat (`nosedive.feat`, else the dive's) and the dive (`dive` given, as a land or
 * bail names it, else `nosedive.dive`, else the dive branch on deck there), each with its doc's name.
 */
export function asker(hero: Hero, presence: KatyPresence, input: { cwd: string; session?: string; agentId?: string; agentType?: string; dive?: string }): Asker {
	const katy = "session" in presence ? { session: presence.session, harness: presence.harness } : null;
	const worktree = heroWorktreeOf(hero, input.cwd);
	// The worktree's own config, as `katy:agent` writes it (roster.ts reads it for both); outside the hero, katy's record of
	// the work tree the command runs in.
	// the work tree the command runs in, the innermost (a clone under a hero checkout's workspace/ is its own). Paths are
	// compared real, as git records them.
	const real = (path: string) => {
		try {
			return realpathSync(path);
		} catch {
			return resolve(path);
		}
	};
	const at = real(input.cwd);
	const within = (dir: string) => at === dir || at.startsWith(dir.endsWith(sep) ? dir : dir + sep);
	const outside = assignments(hero).filter((a) => a.external && within(real(a.path))).sort((a, b) => b.path.length - a.path.length)[0] ?? null;
	const inner = outside && (!worktree || real(outside.path).startsWith(real(worktree) + sep)) ? outside : null;
	const own = inner ?? (worktree ? worktreeAgent(worktree) : null);
	// Else the name katy's agent hooks hold for the subagent asking (its `agent_id`), wherever it runs.
	const agent = own?.agent ?? (input.agentId?.trim() ? nameOfAgent(hero, input.agentId.trim()) : null);
	const checkouts = [worktree, hero.dir];
	let diveId = input.dive && UUID.test(input.dive) ? input.dive : null;
	if (!diveId) diveId = own?.dive ?? (worktree && !inner ? DIVE_BRANCH.exec(git(worktree, "symbolic-ref", "-q", "--short", "HEAD").out)?.[1] : null) ?? null;
	if (diveId && !UUID.test(diveId)) diveId = null;
	const dive = diveId ? docRef(diveId, checkouts) : null;
	let featId = own?.feat ?? dive?.feat ?? null;
	// A land or bail naming another dive is about that dive's feat.
	if (input.dive && dive?.feat) featId = dive.feat;
	if (featId && !UUID.test(featId)) featId = null;
	const feat = featId ? (({ feat: _, ...ref }) => ref)(docRef(featId, checkouts)) : null;

	const session = input.session?.trim() || "";
	const agentId = input.agentId?.trim() || "";
	const ofKaty = Boolean(katy && session && session === katy.session);
	const katyLong = katy ? `KATY (${katy.harness} session ${shortSession(katy.session)})` : "KATY";
	const owner = ofKaty ? "KATY" : session ? `session ${shortSession(session)}` : "KATY";
	const ownerLong = ofKaty ? katyLong : session ? `session ${shortSession(session)}` : katyLong;
	const what = agentId ? `a ${input.agentType?.trim() || "general-purpose"} subagent (${agentId.slice(0, 8)}) of ${ownerLong}` : session ? ownerLong : `a subagent of ${ownerLong}`;
	let name: string;
	let long: string;
	let kind: Asker["kind"];
	if (ofKaty && !agentId) [name, long, kind] = ["KATY", katyLong, "katy"];
	else if (agent) [name, long, kind] = [agent, `${agent}, ${what}`, "agent"];
	else if (agentId || !session) [name, long, kind] = [`a subagent of ${owner}`, what, "subagent"];
	else [name, long, kind] = [owner, ownerLong, "session"];
	return { name, long, kind, agent, feat, dive: dive ? { id: dive.id, name: dive.name, path: dive.path, feat: dive.feat } : null, worktree, katy };
}
