import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

export type SignatureResult = { ref: string; commit: string | null; pushed: boolean; signed: boolean; unsigned?: string; error?: string; rewritten?: boolean };

/** Never prompts: a key that needs a passphrase the agent doesn't hold fails the signing, and the commit goes unsigned. */
const NO_PROMPT = { SSH_ASKPASS_REQUIRE: "force", SSH_ASKPASS: "false" };

/**
 * How a sign-off commit is signed: with the pilot's own SSH key, as their git config already says (`gpg.format ssh` and
 * `user.signingkey`, read where the hero's git reads them). Katy never makes a key and never changes a config: with
 * either missing, or a format other than ssh, the commit goes unsigned and `why` says so.
 */
export async function signingOf(dir: string): Promise<{ sign: true; key: string } | { sign: false; why: string }> {
	const format = (await git(dir, ["config", "--get", "gpg.format"])).stdout.trim();
	const key = (await git(dir, ["config", "--get", "user.signingkey"])).stdout.trim();
	if (format !== "ssh") return { sign: false, why: `the pilot's git config has ${format ? `gpg.format ${format}` : "no gpg.format"}, not ssh: katy signs sign-offs only with an SSH key the pilot already set up (gpg.format ssh, user.signingkey), and changes no config` };
	if (!key) return { sign: false, why: "the pilot's git config has gpg.format ssh but no user.signingkey: katy makes no key and changes no config" };
	return { sign: true, key };
}

/** commit-tree, signed with the pilot's key when they set one up; unsigned (and why) when that isn't so or signing fails. */
async function commitTree(dir: string, tree: string, parent: string | null, message: string, env: Record<string, string>, signing: Awaited<ReturnType<typeof signingOf>>): Promise<{ commit: string; signed: boolean; unsigned?: string }> {
	const args = ["commit-tree", tree, ...(parent ? ["-p", parent] : [])];
	if (signing.sign) {
		const r = await git(dir, [...args.slice(0, 1), "-S", ...args.slice(1)], message, { ...env, ...NO_PROMPT });
		if (r.code === 0) return { commit: r.stdout.trim(), signed: true };
		return { commit: await must(dir, args, message, env), signed: false, unsigned: `signing with the pilot's key failed (${why(r)}): the commit is unsigned` };
	}
	return { commit: await must(dir, args, message, env), signed: false, unsigned: signing.why };
}

/** Replays commits (oldest first) onto `parent`, tree and message kept: this machine's sign-offs the remote hasn't got yet. */
async function replay(dir: string, commits: string[], parent: string | null, env: Record<string, string>, signing: Awaited<ReturnType<typeof signingOf>>): Promise<string | null> {
	let tip = parent;
	for (const commit of commits) {
		const tree = await must(dir, ["rev-parse", `${commit}^{tree}`]);
		const message = (await git(dir, ["log", "-1", "--format=%B", commit])).stdout;
		// A new parent means a new commit: it is signed again, with the same key, when the pilot set one up.
		tip = (await commitTree(dir, tree, tip, message, env, signing)).commit;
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
	const signing = await signingOf(dir);
	for (let attempt = 0; attempt < 2; attempt++) {
		const theirs = await remoteTip(dir, remote, ref);
		const mine = (await git(dir, ["rev-parse", "-q", "--verify", ref])).stdout.trim() || null;
		if (theirs === undefined) {
			// Offline: the chain grows on this machine's ref, pushed with the next sign-off.
			const made = await commitTree(dir, tree, mine, message, env, signing);
			await must(dir, ["update-ref", ref, made.commit]);
			return { ref, commit: made.commit, pushed: false, signed: made.signed, ...(made.unsigned ? { unsigned: made.unsigned } : {}), error: `the hero's ${remote} can't be reached: the signature stays on the local ref, pushed with the next one` };
		}
		// Append-only: the remote's chain must still hold every sign-off this machine pushed before. One it lost (a forced
		// rewrite) is reported, and nothing is pushed over it.
		const pushed = mine ? (await git(dir, ["for-each-ref", "--format=%(objectname)", `${ref}-pushed`])).stdout.trim() || null : null;
		if (pushed && theirs && (await git(dir, ["merge-base", "--is-ancestor", pushed, theirs])).code !== 0) {
			const made = await commitTree(dir, tree, mine, message, env, signing);
			const commit = made.commit;
			await must(dir, ["update-ref", ref, commit]);
			return { ref, commit, pushed: false, signed: made.signed, ...(made.unsigned ? { unsigned: made.unsigned } : {}), rewritten: true, error: `the remote's ${ref} no longer holds sign-offs pushed from here (${pushed.slice(0, 12)}): it was rewritten; the signature stays on the local ref, and nothing is pushed over it` };
		}
		// This machine's sign-offs the remote hasn't got (made offline) are replayed onto its tip first, so none is lost.
		const local = mine ? (await git(dir, ["rev-list", "--reverse", mine, ...(theirs ? [`^${theirs}`] : [])])).stdout.split("\n").filter(Boolean) : [];
		const base = await replay(dir, local, theirs, env, signing);
		const made = await commitTree(dir, tree, base, message, env, signing);
		const commit = made.commit;
		const sig = { signed: made.signed, ...(made.unsigned ? { unsigned: made.unsigned } : {}) };
		await must(dir, ["update-ref", ref, commit]);
		const push = await git(dir, ["push", "-q", remote, `${commit}:${ref}`]);
		if (push.code === 0) {
			await must(dir, ["update-ref", `${ref}-pushed`, commit]);
			return { ref, commit, pushed: true, ...sig };
		}
		error = why(push);
	}
	return { ref, commit: (await git(dir, ["rev-parse", "-q", "--verify", ref])).stdout.trim() || null, pushed: false, signed: signing.sign, error: `the push was rejected twice: ${error}` };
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
			// It proves the record hashes to its digest, on this pilot's ref; not who wrote it (anyone who can push to origin can).
			return { commit, signoff: record, rules, recomputed, verified: recomputed === digest && record.digest === digest && record.pilot === pilot };
		}
	}
	return null;
}

/**
 * The hero's allowed signers, in git's `gpg.ssh.allowedSignersFile` format (`<pilot> namespaces="git" <public key>` a line),
 * committed in the hero so every clone checks the same list. Each pilot adds their own line, in a change reviewed like any
 * hero rule; katy only reads it, and prints the line to add when a pilot's sign-off is signed by a key it doesn't list.
 */
export const ALLOWED_SIGNERS = ".nosedive/allowed_signers";

/** The pilot's public key, from their own `user.signingkey` (a `key::` literal, a `.pub` file, or a private key beside its `.pub`). */
async function publicKey(dir: string): Promise<string | null> {
	const key = (await git(dir, ["config", "--get", "user.signingkey"])).stdout.trim();
	if (!key) return null;
	if (key.startsWith("key::")) return key.slice(5).trim();
	if (/^(ssh-|ecdsa-|sk-)/.test(key)) return key;
	const path = key.replace(/^~(?=\/)/, process.env.HOME ?? "~");
	for (const file of [path.endsWith(".pub") ? path : `${path}.pub`]) {
		try {
			return readFileSync(file, "utf8").trim().split(/\s+/).slice(0, 2).join(" ");
		} catch { /* none */ }
	}
	return null;
}

export type SshCheck = { signed: boolean; verified: boolean; signer: string | null; key: string | null; why?: string; add?: string };

/**
 * Checks a sign-off commit's SSH signature against the hero's allowed signers: `verified` only when it is good and the
 * key is listed for the pilot the sign-off names. Unsigned is reported as unsigned, never as a failure to read.
 */
export async function checkSshSignature(hero: string, commit: string, pilot: string): Promise<SshCheck> {
	const file = join(hero, ALLOWED_SIGNERS);
	const listed = existsSync(file);
	const r = await git(hero, ["-c", `gpg.ssh.allowedSignersFile=${listed ? file : "/dev/null"}`, "log", "-1", "--format=%G?%x00%GS%x00%GF", commit]);
	const [status = "N", signer = "", key = ""] = r.stdout.trim().split("\0");
	const mine = await publicKey(hero);
	const add = mine ? `${pilot} namespaces="git" ${mine}` : undefined;
	if (status === "N") return { signed: false, verified: false, signer: null, key: null, why: "unsigned: the pilot had no SSH signing key set up in their git config when they signed off" };
	if (status === "G" && signer === pilot) return { signed: true, verified: true, signer, key: key || null };
	if (status === "G") return { signed: true, verified: false, signer, key: key || null, why: `signed by ${signer}, not the pilot the sign-off names (${pilot})` };
	if (status === "B") return { signed: true, verified: false, signer: null, key: key || null, why: "the signature is bad: the commit was changed after it was signed" };
	return {
		signed: true, verified: false, signer: null, key: key || null,
		why: listed ? `the key isn't in the hero's ${ALLOWED_SIGNERS} for ${pilot}` : `the hero has no ${ALLOWED_SIGNERS} to check the key against`,
		...(add ? { add } : {}),
	};
}
