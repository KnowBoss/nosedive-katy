import { createHash } from "node:crypto";
import { git, must, why } from "./gitx.ts";
import type { KatySignoff } from "./channel.ts";

/**
 * The pilot's signatures, kept for audit (Dan Stace, 2026-12-09: "can we store the signature in a ref so that we keep it
 * for auditability in future, along with the ruleset that can be used to prove the signature"). One append-only ref per
 * pilot on the hero's origin, `refs/nosedive/pilot/<pilot>/signatures`, apart from the state ref (which is compacted and
 * force-pushed). Each sign-off is one commit whose parent is the previous one; its tree holds `signoff.json` (pilot,
 * session, time, digest and how it's computed) and `rules/`, the resolved core, hero and pilot rule texts byte for byte,
 * one file each, everything needed to recompute the digest. Pushes are fast-forward only, never forced.
 *
 * Anyone who can read the hero's origin can read this ref, the pilot's own KATY.md text included.
 */

export const ALGORITHM = "sha256 over JSON.stringify({pilot, session, at, rules: {core, hero, pilot}}) (rules as arrays of texts, in file order), first 16 hex digits";

/** The digest a sign-off record names: over the whole record, so the same rules signed in two sessions give two. */
export function signoffDigest(record: { pilot: string; session: string; at: string; rules: { core: string[]; hero: string[]; pilot: string[] } }): string {
	const { pilot, session, at, rules } = record;
	return createHash("sha256").update(JSON.stringify({ pilot, session, at, rules: { core: rules.core, hero: rules.hero, pilot: rules.pilot } })).digest("hex").slice(0, 16);
}

export const signaturesRef = (pilot: string) => `refs/nosedive/pilot/${pilot}/signatures`;

const SOURCES = ["core", "hero", "pilot"] as const;
const identity = (pilot: string) => ({ GIT_AUTHOR_NAME: "katy", GIT_AUTHOR_EMAIL: `${pilot}@katy.invalid`, GIT_COMMITTER_NAME: "katy", GIT_COMMITTER_EMAIL: `${pilot}@katy.invalid` });

/** The tree of one sign-off: `signoff.json` and `rules/<source>/<nnn>.md`, each rule's text byte for byte. */
async function treeOf(dir: string, signoff: KatySignoff): Promise<string> {
	const blob = (text: string) => must(dir, ["hash-object", "-w", "--stdin"], text);
	const record = { pilot: signoff.pilot, session: signoff.session, at: signoff.at, digest: signoff.digest, algorithm: ALGORITHM };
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

export type SignatureResult = { ref: string; commit: string | null; pushed: boolean; error?: string };

/**
 * Appends a sign-off to the pilot's signatures ref and pushes it, fast-forward only: on a rejected push it fetches,
 * rebuilds on the new tip and retries once, then reports. Offline, the commit stays on the local ref for the next one.
 */
export async function recordSignature(dir: string, remote: string, signoff: KatySignoff): Promise<SignatureResult> {
	const ref = signaturesRef(signoff.pilot);
	const tree = await treeOf(dir, signoff);
	const message = `signoff ${signoff.digest}: ${signoff.pilot}, session ${signoff.session}, ${signoff.at}\n\n${signoff.trailer}\n`;
	let error = "";
	for (let attempt = 0; attempt < 2; attempt++) {
		const theirs = await remoteTip(dir, remote, ref);
		const mine = (await git(dir, ["rev-parse", "-q", "--verify", ref])).stdout.trim() || null;
		// The chain grows from the remote's tip; offline, from this machine's.
		const parent = theirs === undefined ? mine : theirs;
		const commit = await must(dir, ["commit-tree", tree, ...(parent ? ["-p", parent] : [])], message, identity(signoff.pilot));
		await must(dir, ["update-ref", ref, commit]);
		if (theirs === undefined) return { ref, commit, pushed: false, error: `the hero's ${remote} can't be reached: the signature stays on the local ref` };
		const push = await git(dir, ["push", "-q", remote, `${commit}:${ref}`]);
		if (push.code === 0) return { ref, commit, pushed: true };
		error = why(push);
	}
	return { ref, commit: (await git(dir, ["rev-parse", "-q", "--verify", ref])).stdout.trim() || null, pushed: false, error: `the push was rejected twice: ${error}` };
}

export type Verified = { commit: string; signoff: { pilot: string; session: string; at: string; digest: string; algorithm: string }; rules: { core: string[]; hero: string[]; pilot: string[] }; recomputed: string; verified: boolean };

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
			const record = JSON.parse(await must(dir, ["show", `${commit}:signoff.json`]));
			const rules = { core: [] as string[], hero: [] as string[], pilot: [] as string[] };
			for (const source of SOURCES) {
				const names = (await git(dir, ["ls-tree", "--name-only", `${commit}:rules/${source}`])).stdout.split("\n").filter(Boolean).sort();
				for (const name of names) rules[source].push((await git(dir, ["cat-file", "blob", `${commit}:rules/${source}/${name}`])).stdout);
			}
			const recomputed = signoffDigest({ pilot: record.pilot, session: record.session, at: record.at, rules });
			return { commit, signoff: record, rules, recomputed, verified: recomputed === digest && record.digest === digest };
		}
	}
	return null;
}
