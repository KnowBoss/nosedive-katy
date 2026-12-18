import { createHash } from "node:crypto";
import { catFileBatch } from "./catfile.ts";
import { git, must, why } from "./gitx.ts";
import type { KatySignoff } from "./channel.ts";
import type { SetupConfirm } from "./tested-setups.ts";

/**
 * The pilot's signatures, kept for audit in a ref, along with the rule set that proves each signature. One append-only
 * ref per pilot on the hero's origin, `refs/nosedive/pilot/<pilot>/signatures`, apart from the state ref (which is
 * compacted and force-pushed). Each sign-off is one commit whose parent is the previous one; its tree holds
 * `signoff.json` (pilot, session, time, digest and how it's computed) and `rules/`, the resolved core, hero and pilot
 * rule texts byte for byte, one file each, everything needed to recompute the digest. Pushes are fast-forward only,
 * never forced.
 *
 * Anyone who can read the hero's origin can read this ref, the pilot's own KATY.md text included.
 */

export const ALGORITHM = "sha256 over JSON.stringify({pilot, session, at, rules: {core, hero, pilot, zerostars}}) (rules as arrays of texts, in file order; zerostars the session's snapshot list, the key left out when there is none; setup, {at, harness, model}, the pilot's yes to an untested setup, only when they gave one), first 16 hex digits";

/** The digest a sign-off record names: over the whole record, so the same rules signed in two sessions give two. */
export function signoffDigest(record: { pilot: string; session: string; at: string; rules: { core: string[]; hero: string[]; pilot: string[]; zerostars: string[] }; setup?: SetupConfirm | null }): string {
	const { pilot, session, at, rules } = record;
	// `setup` joins the hashed record only when the pilot said yes to an untested setup: any other record hashes as it did.
	const setup = record.setup ? { setup: { at: record.setup.at, harness: record.setup.harness, model: record.setup.model ?? null } } : {};
	// `zerostars` joins the hashed record only when there are any: a record signed before them (none) hashes as it did.
	const set = { core: rules.core, hero: rules.hero, pilot: rules.pilot, ...(rules.zerostars?.length ? { zerostars: rules.zerostars } : {}) };
	return createHash("sha256").update(JSON.stringify({ pilot, session, at, rules: set, ...setup })).digest("hex").slice(0, 16);
}

export const signaturesRef = (pilot: string) => `refs/nosedive/pilot/${pilot}/signatures`;

const SOURCES = ["core", "hero", "pilot", "zerostars"] as const;
const identity = (pilot: string) => ({ GIT_AUTHOR_NAME: "katy", GIT_AUTHOR_EMAIL: `${pilot}@katy.invalid`, GIT_COMMITTER_NAME: "katy", GIT_COMMITTER_EMAIL: `${pilot}@katy.invalid` });

/** The tree of one sign-off: `signoff.json` and `rules/<source>/<nnn>.md`, each rule's text byte for byte. */
async function treeOf(dir: string, signoff: KatySignoff): Promise<string> {
	const blob = (text: string) => must(dir, ["hash-object", "-w", "--stdin"], text);
	const record = { pilot: signoff.pilot, session: signoff.session, at: signoff.at, ...(signoff.setup ? { setup: signoff.setup } : {}), digest: signoff.digest, algorithm: ALGORITHM };
	const sources: string[] = [];
	for (const source of SOURCES) {
		const entries: string[] = [];
		const texts = signoff.rules[source];
		for (let i = 0; i < texts.length; i++) entries.push(`100644 blob ${await blob(texts[i]!)}\t${String(i + 1).padStart(3, "0")}.md`);
		const sub = await must(dir, ["mktree"], entries.length ? `${entries.join("\n")}\n` : "");
		sources.push(`040000 tree ${sub}\t${source}`);
	}
	const rules = await must(dir, ["mktree"], `${sources.join("\n")}\n`);
	return must(dir, ["mktree"], `100644 blob ${await blob(`${JSON.stringify(record, null, 2)}\n`)}\tsignoff.json\n040000 tree ${rules}\trules\n`);
}

/** The remote's tip of the ref after a fetch, null when it has none, undefined when the remote can't be reached. */
async function remoteTip(dir: string, remote: string, ref: string): Promise<string | null | undefined> {
	const r = await git(dir, ["ls-remote", remote, ref]);
	if (r.code !== 0) return undefined;
	const tip = r.stdout.trim().split(/\s+/)[0] || null;
	if (tip) {
		const fetched = await git(dir, ["fetch", "-q", "--no-tags", remote, ref]);
		if (fetched.code !== 0) return undefined;
	}
	return tip;
}

export type SignatureResult = { ref: string; commit: string | null; pushed: boolean; error?: string; rewritten?: boolean };

/** Replays commits (oldest first) onto `parent`, tree and message kept: this machine's sign-offs the remote hasn't got yet. */
async function replay(dir: string, commits: string[], parent: string | null, env: Record<string, string>): Promise<string | null> {
	let tip = parent;
	for (const commit of commits) {
		const tree = await must(dir, ["rev-parse", `${commit}^{tree}`]);
		const message = (await git(dir, ["log", "-1", "--format=%B", commit])).stdout;
		tip = await must(dir, ["commit-tree", tree, ...(tip ? ["-p", tip] : [])], message, env);
	}
	return tip;
}

/**
 * Appends a sign-off to the pilot's signatures ref and pushes it, fast-forward only: on a rejected push it fetches,
 * rebuilds on the new tip and retries once, then reports. Offline, the commit stays on the local ref for the next one.
 */
export async function recordSignature(dir: string, remote: string, signoff: KatySignoff): Promise<SignatureResult> {
	const ref = signaturesRef(signoff.pilot);
	const tree = await treeOf(dir, signoff);
	const message = `signoff ${signoff.digest}: ${signoff.pilot}, session ${signoff.session}, ${signoff.at}\n\n${signoff.trailer}\n`;
	let error = "";
	const env = identity(signoff.pilot);
	for (let attempt = 0; attempt < 2; attempt++) {
		const theirs = await remoteTip(dir, remote, ref);
		const mine = (await git(dir, ["rev-parse", "-q", "--verify", ref])).stdout.trim() || null;
		if (theirs === undefined) {
			// Offline: the chain grows on this machine's ref, pushed with the next sign-off.
			const commit = await must(dir, ["commit-tree", tree, ...(mine ? ["-p", mine] : [])], message, env);
			await must(dir, ["update-ref", ref, commit]);
			return { ref, commit, pushed: false, error: `the hero's ${remote} can't be reached: the signature stays on the local ref, pushed with the next one` };
		}
		// Append-only: the remote's chain must still hold every sign-off this machine pushed before. One it lost (a forced
		// rewrite) is reported, and nothing is pushed over it.
		const pushed = mine ? (await git(dir, ["for-each-ref", "--format=%(objectname)", `${ref}-pushed`])).stdout.trim() || null : null;
		if (pushed && theirs && (await git(dir, ["merge-base", "--is-ancestor", pushed, theirs])).code !== 0) {
			const commit = await must(dir, ["commit-tree", tree, ...(mine ? ["-p", mine] : [])], message, env);
			await must(dir, ["update-ref", ref, commit]);
			return { ref, commit, pushed: false, rewritten: true, error: `the remote's ${ref} no longer holds sign-offs pushed from here (${pushed.slice(0, 12)}): it was rewritten; the signature stays on the local ref, and nothing is pushed over it` };
		}
		// This machine's sign-offs the remote hasn't got (made offline) are replayed onto its tip first, so none is lost.
		const local = mine ? (await git(dir, ["rev-list", "--reverse", mine, ...(theirs ? [`^${theirs}`] : [])])).stdout.split("\n").filter(Boolean) : [];
		const base = await replay(dir, local, theirs, env);
		const commit = await must(dir, ["commit-tree", tree, ...(base ? ["-p", base] : [])], message, env);
		await must(dir, ["update-ref", ref, commit]);
		const push = await git(dir, ["push", "-q", remote, `${commit}:${ref}`]);
		if (push.code === 0) {
			await must(dir, ["update-ref", `${ref}-pushed`, commit]);
			return { ref, commit, pushed: true };
		}
		error = why(push);
	}
	return { ref, commit: (await git(dir, ["rev-parse", "-q", "--verify", ref])).stdout.trim() || null, pushed: false, error: `the push was rejected twice: ${error}` };
}

export type Verified = { commit: string; signoff: { pilot: string; session: string; at: string; setup?: SetupConfirm; digest: string; algorithm: string }; rules: { core: string[]; hero: string[]; pilot: string[]; zerostars: string[] }; recomputed: string; verified: boolean };

/**
 * Finds the sign-off a digest names on the pilot's signatures ref (fetched first, when the remote answers) and recomputes
 * the digest from its `rules/` and record: `verified` only when it matches.
 */
export async function verifySignature(dir: string, remote: string, pilot: string, digest: string): Promise<Verified | null> {
	const ref = signaturesRef(pilot);
	const theirs = await remoteTip(dir, remote, ref);
	const tips = [theirs ? "FETCH_HEAD" : null, (await git(dir, ["rev-parse", "-q", "--verify", ref])).stdout.trim() || null].filter(Boolean) as string[];
	for (const tip of tips) {
		const log = await git(dir, ["log", "--format=%H%x00%B%x1e", tip]);
		for (const entry of log.stdout.split("\x1e")) {
			const [commit, body] = entry.trim().split("\0");
			if (!commit || !body || !new RegExp(`^Nosedive-Katy: ${digest}$`, "m").test(body)) continue;
			return readSignature(dir, commit, pilot, digest);
		}
	}
	return null;
}

/** One sign-off commit read back, its digest recomputed from its `rules/` and record. */
async function readSignature(dir: string, commit: string, pilot: string, digest: string): Promise<Verified> {
	// Two git calls whatever the rule count: one ls-tree lists every source's entries, one cat-file --batch reads the
	// record and every rule (a git call per rule took a large pilot's sign-off ~80 forks and a third of a second).
	const listed = await must(dir, ["ls-tree", "-z", "--name-only", commit, "--", ...SOURCES.map((source) => `rules/${source}/`)]);
	const paths = listed.split("\0").filter(Boolean);
	const signoffJson = `${commit}:signoff.json`;
	const objects = await catFileBatch(dir, [signoffJson, ...paths.map((path) => `${commit}:${path}`)]);
	const stored = objects?.get(signoffJson);
	if (!objects || stored?.type !== "blob") throw new Error(`git cat-file: ${signoffJson} can't be read`);
	const record = JSON.parse(stored.text);
	const rules = { core: [] as string[], hero: [] as string[], pilot: [] as string[], zerostars: [] as string[] };
	for (const source of SOURCES) {
		const prefix = `rules/${source}/`;
		const names = paths.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length)).sort();
		// An entry that isn't a blob (a subtree) reads as empty, as `cat-file blob` failing did.
		for (const name of names) {
			const object = objects.get(`${commit}:${prefix}${name}`);
			rules[source].push(object?.type === "blob" ? object.text : "");
		}
	}
	const recomputed = signoffDigest({ pilot: record.pilot, session: record.session, at: record.at, rules, setup: record.setup ?? null });
	// It proves the record hashes to its digest, on this pilot's ref; not who wrote it (anyone who can push to origin can).
	return { commit, signoff: record, rules, recomputed, verified: recomputed === digest && record.digest === digest && record.pilot === pilot };
}

/**
 * The pilot's newest sign-off on this machine's signatures ref (no fetch), from any session, verified; null when there is
 * none, or the newest doesn't verify. A start carries the rules it signed as they are
 * now and diffs against it (katy-rules-reengage, katy-rules-sign-changes).
 */
export async function lastSignature(dir: string, pilot: string): Promise<Verified | null> {
	const ref = signaturesRef(pilot);
	// Read on every onboard, status and rules: kept per ref tip, so a long-lived rpc reads each sign-off once.
	const tip = (await git(dir, ["rev-parse", "-q", "--verify", ref])).stdout.trim();
	if (!tip) return null;
	const key = `${dir}\0${pilot}\0${tip}`;
	if (!lastSeen.has(key)) {
		if (lastSeen.size > 32) lastSeen.clear();
		lastSeen.set(key, findLast(dir, tip, pilot));
	}
	return lastSeen.get(key)!;
}
const lastSeen = new Map<string, Promise<Verified | null>>();

async function findLast(dir: string, ref: string, pilot: string): Promise<Verified | null> {
	const log = await git(dir, ["log", "--format=%H%x00%B%x1e", ref]);
	if (log.code !== 0) return null;
	for (const entry of log.stdout.split("\x1e")) {
		const [commit, body] = entry.trim().split("\0");
		const digest = /^Nosedive-Katy: ([0-9a-f]{16})$/m.exec(body ?? "")?.[1];
		if (!commit || !digest) continue;
		const found = await readSignature(dir, commit, pilot, digest).catch(() => null);
		return found?.verified ? found : null;
	}
	return null;
}
