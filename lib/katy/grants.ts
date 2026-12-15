import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { KatyError } from "./channel.ts";
import { callDigest, type Signer, verifySig } from "./approvals.ts";

/**
 * One-shot grants (issue #145): the pilot's word for one exact command, given by a button in brij, made into something
 * the harness can act on without a model's judgement. Katy asks a question whose option carries a grant
 * (`katy:ask ... --grant:<n> <command>`); when the pilot clicks that option in brij, brij's own named katy:rpc (the one
 * that signs approval cards, holding its key in memory) signs a grant over the exact tool (Bash), directory and command,
 * katy's session, and an expiry five minutes on, and writes it to `.nosedive/local/katy/grants/<id>.json`. Katy's
 * `katy:hook grant` (Claude Code's PreToolUse on Bash) answers `allow` for the first matching call of that session and
 * spends the grant (renamed to `<id>.json.spent`, atomically: of two calls at once, only one wins); anything else gets
 * no answer at all, so the call goes through the harness's own permission flow (the classifier, an `ask` rule) as before.
 *
 * Like the approval cards, this is a convenience, not a security boundary against anything that runs as the pilot: such
 * a process can write these files and a slot claiming another key. What it buys is that the pilot's click in the app
 * reaches the harness without being re-judged; server-side branch protection stays the boundary (README, "Grants").
 */

/** How long a grant waits to be used: katy runs the command right after it hears the answer. */
export const GRANT_TTL_MS = 5 * 60_000;
/** The longest command a grant names: one command line, shown whole in the question. */
export const MAX_GRANT_COMMAND = 2000;
/** How long a spent or expired grant's file is kept (audit), then swept. */
const KEEP_MS = 60 * 60_000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What an option of a question grants: one exact Bash command in one directory. */
export type GrantSpec = { tool: "Bash"; command: string; cwd: string };

export type Grant = GrantSpec & {
	id: string;
	at: string;
	expiresAt: string;
	/** The session the grant is for: katy's, which asked the question. */
	session: string;
	question: string;
	option: string;
	/** The pilot's user name, as brij gave it. */
	by: string | null;
	/** brij's rpc public key (PEM) that signed it. */
	appKey: string;
	/** callDigest(tool, cwd, command). */
	digest: string;
	sig: string;
};

export const grantsDir = (katyDir: string) => join(katyDir, "grants");
const grantFile = (katyDir: string, id: string) => join(grantsDir(katyDir), `${id}.json`);

/** What a grant signs: its id, the session, the expiry and the call's digest. */
export const grantMessage = (id: string, session: string, expiresAt: string, digest: string) => `katy-grant\n${id}\n${session}\n${expiresAt}\n${digest}`;

/** A directory as a grant and the hook compare it: absolute, no trailing slash. */
const dirOf = (cwd: string) => resolve(cwd);

/**
 * A grant's spec, checked: one command line (no newline or other control character, at most MAX_GRANT_COMMAND
 * characters, not blank), in an absolute directory. The command is kept byte for byte: the hook matches it exactly.
 */
export function grantSpec(command: unknown, cwd: unknown): GrantSpec {
	if (typeof command !== "string" || !command.trim()) throw new KatyError("A grant names the exact command it lets run once.", 400, "invalid");
	if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(command)) throw new KatyError("A grant's command is one line: no newline or control character.", 400, "invalid");
	if (command.length > MAX_GRANT_COMMAND) throw new KatyError(`A grant's command is at most ${MAX_GRANT_COMMAND} characters.`, 400, "invalid");
	if (typeof cwd !== "string" || !cwd.startsWith("/")) throw new KatyError("A grant's directory is an absolute path.", 400, "invalid");
	return { tool: "Bash", command, cwd: dirOf(cwd) };
}

/** A spec read back from a question's option, or null when it isn't one. */
export function asGrantSpec(value: unknown): GrantSpec | null {
	const v = value as Partial<GrantSpec> | null;
	if (!v || typeof v !== "object" || v.tool !== "Bash" || typeof v.command !== "string" || typeof v.cwd !== "string") return null;
	return { tool: "Bash", command: v.command, cwd: v.cwd };
}

/** The line a question shows for an option with a grant, so every app shows the exact command the click allows. */
export function grantLine(label: string, spec: GrantSpec): string {
	return `"${label}" lets katy run this once, within ${GRANT_TTL_MS / 60_000} minutes, past auto mode's classifier: \`${spec.command}\` in ${spec.cwd}`;
}

function writeAtomic(file: string, dir: string, value: unknown) {
	mkdirSync(dir, { recursive: true });
	const tmp = join(dir, `.${randomUUID()}.tmp`);
	writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, file);
}

/**
 * Makes a grant: signed by `signer` (brij's rpc key) over its id, `session`, expiry and the spec's digest, written as
 * `<id>.json`. Only brij's named rpc holds a signer; the caller checks it qualifies.
 */
export function makeGrant(katyDir: string, spec: GrantSpec, fields: { session: string; question: string; option: string; by: string | null }, signer: Signer, now = Date.now()): Grant {
	const id = randomUUID();
	const expiresAt = new Date(now + GRANT_TTL_MS).toISOString();
	const digest = callDigest(spec.tool, spec.cwd, spec.command);
	const grant: Grant = { id, at: new Date(now).toISOString(), expiresAt, ...spec, ...fields, appKey: signer.publicKey, digest, sig: signer.sign(grantMessage(id, fields.session, expiresAt, digest)) };
	writeAtomic(grantFile(katyDir, id), grantsDir(katyDir), grant);
	sweepGrants(katyDir, now);
	return grant;
}

/** The call a PreToolUse hook sees. */
export type GrantCall = { tool: string; command: string; cwd: string; session: string };

/** Why a grant doesn't admit a call, or null when it does: signed by `pub`, unexpired, for this session and this exact call. */
export function grantRefusal(grant: Grant, call: GrantCall, pub: string, now = Date.now()): string | null {
	if (!grant || typeof grant !== "object" || !ID.test(String(grant.id))) return "malformed";
	if (call.tool !== "Bash" || grant.tool !== "Bash") return "tool";
	const digest = callDigest("Bash", dirOf(call.cwd), call.command);
	if (grant.digest !== digest || grant.command !== call.command || grant.cwd !== dirOf(call.cwd)) return "call";
	if (grant.session !== call.session) return "session";
	const expires = Date.parse(grant.expiresAt);
	if (!Number.isFinite(expires) || expires <= now) return "expired";
	if (expires - now > GRANT_TTL_MS) return "expiry";
	if (typeof grant.sig !== "string" || !verifySig(pub, grantMessage(grant.id, call.session, grant.expiresAt, digest), grant.sig)) return "signature";
	return null;
}

const readJson = (file: string): unknown => {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch {
		return null;
	}
};

/**
 * Spends the grant that admits `call`, if one does: of the unspent grants (`<id>.json`), the first `grantRefusal` passes
 * is renamed to `<id>.json.spent`. The rename is atomic, so two hooks racing for one grant can't both win: the loser's
 * rename fails and it answers null. The spent file is read back and must be the grant as verified. Null when none admits it.
 */
export function spendGrant(katyDir: string, call: GrantCall, pub: string, now = Date.now()): Grant | null {
	const dir = grantsDir(katyDir);
	let names: string[];
	try {
		names = readdirSync(dir).filter((name) => name.endsWith(".json") && ID.test(name.slice(0, -5))).sort();
	} catch {
		return null;
	}
	for (const name of names) {
		const file = join(dir, name);
		const text = (() => {
			try {
				return readFileSync(file, "utf8");
			} catch {
				return null;
			}
		})();
		if (text === null) continue;
		let grant: Grant;
		try {
			grant = JSON.parse(text) as Grant;
		} catch {
			continue;
		}
		if (grant?.id !== name.slice(0, -5) || grantRefusal(grant, call, pub, now) !== null) continue;
		const spent = `${file}.spent`;
		try {
			renameSync(file, spent);
		} catch {
			// Another hook spent it first.
			continue;
		}
		// What was renamed must be what was verified (not a file swapped in between).
		try {
			if (readFileSync(spent, "utf8") !== text) continue;
		} catch {
			continue;
		}
		return grant;
	}
	return null;
}

/** Whether an unspent grant file is there at all: the hook's quick check before it reads anything. */
export function unspentGrants(katyDir: string): string[] {
	try {
		return readdirSync(grantsDir(katyDir)).filter((name) => name.endsWith(".json") && ID.test(name.slice(0, -5)));
	} catch {
		return [];
	}
}

/**
 * Expired unspent grants are renamed `<id>.json.expired` (so the install's shell check stops starting the hook), and
 * spent or expired files older than an hour are removed.
 */
export function sweepGrants(katyDir: string, now = Date.now()) {
	const dir = grantsDir(katyDir);
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return;
	}
	for (const name of names) {
		const file = join(dir, name);
		if (name.endsWith(".json")) {
			const grant = readJson(file) as Partial<Grant> | null;
			const expires = Date.parse(String(grant?.expiresAt ?? ""));
			if (!grant || !Number.isFinite(expires) || expires <= now) {
				try {
					renameSync(file, `${file}.expired`);
				} catch { /* spent meanwhile */ }
			}
			continue;
		}
		if (name.endsWith(".spent") || name.endsWith(".expired") || name.endsWith(".tmp")) {
			try {
				if (now - statSync(file).mtimeMs > KEEP_MS) rmSync(file, { force: true });
			} catch { /* gone */ }
		}
	}
}
