import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	heroOf,
	i01a1335482f876d6808aec457f512e80 as readKbDoc,
	i01a18e2a3b4b798d98068d4778a158e6 as docKind,
	userDir,
	type Args,
	type Ctx,
} from "nosedive-core";
import { readLinkEdges } from "./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts";

/** @see kb/01a1dfa5-6679-741a-a670-e31d97999ce2.md */
export const CODE_LIFETIME_MS = 10 * 60 * 1000;
export const SESSION_IDLE_LIFETIME_MS = 90 * 24 * 60 * 60 * 1000;
export const MAX_CODE_ATTEMPTS = 5;
export const KATY_OWNER = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";

export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

export type UserProfile = { repoQuid: string; docQuid: string };
export type KatyUser = { quid: string; name: string; email: string; profile?: UserProfile };
export type IssuedCode = { code: string; user: KatyUser; expiresAt: Date };
export type Session = { token: string; user: KatyUser; madeAt: Date; lastSeen: Date };
export type CodeFailure = "wrong code" | "expired" | "too many tries, ask for a new code" | "no code was issued";
export type CodeCheck = { ok: true; session: Session } | { ok: false; reason: CodeFailure };

type UserDoc = KatyUser & { path: string };
type PendingRow = { user_quid: string; email: string; code_hash: Uint8Array; salt: Uint8Array; expires_at: number; attempts: number };
type SessionRow = { user_quid: string; made_at: number; last_seen: number };

export class DuplicateUserEmailError extends Error {
	constructor(email: string, users: KatyUser[]) {
		super(`email ${email} is carried by more than one katy:user: ${users.map((user) => `${user.name} (${user.quid})`).join(", ")}`);
	}
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();
const text = (value: unknown) => typeof value === "string" ? value : "";

function markdownFiles(directory: string, found: string[]): void {
	if (!existsSync(directory)) return;
	for (const entry of readdirSync(directory, { withFileTypes: true })) {
		if (entry.name === ".git") continue;
		const path = join(directory, entry.name);
		if (entry.isDirectory()) markdownFiles(path, found);
		else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) found.push(path);
	}
}

function profileLinks(fm: Record<string, unknown>): number {
	if (!Array.isArray(fm.links)) return 0;
	return fm.links.flatMap((entry) => entry && typeof entry === "object" && !Array.isArray(entry) ? Object.values(entry) : [])
		.filter((entry) => entry && typeof entry === "object" && !Array.isArray(entry) && (entry as Record<string, unknown>).rel === "profile").length;
}

function heroUserDocs(ctx: Ctx): UserDoc[] {
	const hero = heroOf(ctx);
	const files: string[] = [];
	for (const root of hero.roots) markdownFiles(root.dir, files);
	const users: UserDoc[] = [];
	for (const path of [...new Set(files)].sort()) {
		let doc;
		try {
			doc = readKbDoc(readFileSync(path, "utf8"), path);
		} catch {
			continue;
		}
		const kind = docKind({ fm: doc.fm, path }, hero.id);
		if (kind.owner !== KATY_OWNER || kind.name !== "user") continue;
		const quid = text(doc.fm.id);
		const name = text(doc.fm.name);
		const meta = doc.fm.meta && typeof doc.fm.meta === "object" && !Array.isArray(doc.fm.meta) ? doc.fm.meta as Record<string, unknown> : {};
		const email = text(meta.email).trim();
		if (!quid || !name || !email) continue;
		const profiles = profileLinks(doc.fm);
		if (profiles > 1) throw new Error(`katy:user ${name} (${quid}) has ${profiles} profile links; it may carry at most one`);
		users.push({ quid, name, email, path });
	}
	return users.sort((left, right) => left.name.localeCompare(right.name) || left.quid.localeCompare(right.quid));
}

async function resolveProfile(ctx: Ctx, user: UserDoc): Promise<UserProfile | undefined> {
	const edges = await readLinkEdges(ctx, user.quid, heroOf(ctx).id, { refresh: true });
	const profiles = edges.outgoing.filter((edge) => edge.rel === "profile");
	if (profiles.length > 1) throw new Error(`katy:user ${user.name} (${user.quid}) has more than one resolved profile link`);
	const profile = profiles[0];
	return profile ? { repoQuid: profile.repoQuid, docQuid: profile.quid } : undefined;
}

/** Lists only this hero's katy:user docs, resolving an optional profile edge across reached repos. */
export async function listUsers(ctx: Ctx): Promise<KatyUser[]> {
	const docs = heroUserDocs(ctx);
	return Promise.all(docs.map(async ({ path, ...user }) => {
		const profile = await resolveProfile(ctx, { ...user, path });
		return { ...user, ...(profile ? { profile } : {}) };
	}));
}

/** Finds one user by case-insensitive email, and refuses a collision because schemas cannot express cross-doc uniqueness. */
export async function findUserByEmail(ctx: Ctx, email: string): Promise<KatyUser | undefined> {
	const normalized = normalizeEmail(email);
	const users = (await listUsers(ctx)).filter((user) => normalizeEmail(user.email) === normalized);
	if (users.length > 1) throw new DuplicateUserEmailError(email.trim(), users);
	return users[0];
}

async function findUserByQuid(ctx: Ctx, quid: string): Promise<KatyUser | undefined> {
	return (await listUsers(ctx)).find((user) => user.quid === quid);
}

/** The durable auth store, separate from the disposable search index. */
export function authPath(ctx: Ctx): string {
	const id = heroOf(ctx).id;
	if (!id) throw new Error("the hero has no id");
	return join(userDir(), "katy", id, "auth.sqlite");
}

function openAuth(path: string): DatabaseSync {
	mkdirSync(dirname(path), { recursive: true });
	const db = new DatabaseSync(path);
	db.exec(`
		PRAGMA busy_timeout = 15000;
		PRAGMA journal_mode = WAL;
		CREATE TABLE IF NOT EXISTS pending_codes (
			user_quid TEXT PRIMARY KEY,
			email TEXT NOT NULL,
			code_hash BLOB NOT NULL,
			salt BLOB NOT NULL,
			expires_at INTEGER NOT NULL,
			attempts INTEGER NOT NULL
		);
		CREATE UNIQUE INDEX IF NOT EXISTS pending_email ON pending_codes(email);
		CREATE TABLE IF NOT EXISTS sessions (
			token_hash TEXT PRIMARY KEY,
			user_quid TEXT NOT NULL,
			made_at INTEGER NOT NULL,
			last_seen INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_quid);
	`);
	return db;
}

const hashCode = (code: string, salt: Uint8Array) => scryptSync(code, salt, 32);
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Issues a ten-minute six-digit code; no store is opened until the allowlisted user is known and unique. */
export async function issueCode(ctx: Ctx, email: string, clock: Clock = systemClock): Promise<IssuedCode | undefined> {
	const user = await findUserByEmail(ctx, email);
	if (!user) return undefined;
	const madeAt = clock();
	const expiresAt = new Date(madeAt.getTime() + CODE_LIFETIME_MS);
	const code = randomInt(0, 1_000_000).toString().padStart(6, "0");
	const salt = randomBytes(16);
	const db = openAuth(authPath(ctx));
	try {
		db.exec("BEGIN IMMEDIATE");
		db.prepare("DELETE FROM pending_codes WHERE user_quid = ? OR email = ?").run(user.quid, normalizeEmail(user.email));
		db.prepare("INSERT INTO pending_codes(user_quid, email, code_hash, salt, expires_at, attempts) VALUES (?, ?, ?, ?, ?, 0)")
			.run(user.quid, normalizeEmail(user.email), hashCode(code, salt), salt, expiresAt.getTime());
		db.exec("COMMIT");
	} catch (error) {
		try { db.exec("ROLLBACK"); } catch { /* transaction did not open */ }
		throw error;
	} finally {
		db.close();
	}
	return { code, user, expiresAt };
}

function newSession(db: DatabaseSync, user: KatyUser, now: Date): Session {
	const token = randomBytes(32).toString("hex");
	db.prepare("INSERT INTO sessions(token_hash, user_quid, made_at, last_seen) VALUES (?, ?, ?, ?)")
		.run(hashToken(token), user.quid, now.getTime(), now.getTime());
	return { token, user, madeAt: now, lastSeen: now };
}

/** Checks and consumes a code in constant time, atomically creating the returned session. */
export async function checkCode(ctx: Ctx, email: string, code: string, clock: Clock = systemClock): Promise<CodeCheck> {
	const user = await findUserByEmail(ctx, email);
	if (!user || !existsSync(authPath(ctx))) return { ok: false, reason: "no code was issued" };
	const now = clock();
	const db = openAuth(authPath(ctx));
	try {
		db.exec("BEGIN IMMEDIATE");
		const row = db.prepare("SELECT user_quid, email, code_hash, salt, expires_at, attempts FROM pending_codes WHERE user_quid = ? AND email = ?")
			.get(user.quid, normalizeEmail(user.email)) as unknown as PendingRow | undefined;
		if (!row) {
			db.exec("COMMIT");
			return { ok: false, reason: "no code was issued" };
		}
		if (now.getTime() >= Number(row.expires_at)) {
			db.prepare("DELETE FROM pending_codes WHERE user_quid = ?").run(user.quid);
			db.exec("COMMIT");
			return { ok: false, reason: "expired" };
		}
		const expected = Buffer.from(row.code_hash);
		const actual = hashCode(code, Buffer.from(row.salt));
		if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
			const attempts = Number(row.attempts) + 1;
			if (attempts >= MAX_CODE_ATTEMPTS) {
				db.prepare("DELETE FROM pending_codes WHERE user_quid = ?").run(user.quid);
				db.exec("COMMIT");
				return { ok: false, reason: "too many tries, ask for a new code" };
			}
			db.prepare("UPDATE pending_codes SET attempts = ? WHERE user_quid = ?").run(attempts, user.quid);
			db.exec("COMMIT");
			return { ok: false, reason: "wrong code" };
		}
		db.prepare("DELETE FROM pending_codes WHERE user_quid = ?").run(user.quid);
		const session = newSession(db, user, now);
		db.exec("COMMIT");
		return { ok: true, session };
	} catch (error) {
		try { db.exec("ROLLBACK"); } catch { /* transaction did not open */ }
		throw error;
	} finally {
		db.close();
	}
}

/** Resolves a session against the current hero KB and moves its last-seen time, or returns nothing. */
export async function userForSession(ctx: Ctx, token: string, clock: Clock = systemClock): Promise<KatyUser | undefined> {
	const path = authPath(ctx);
	if (!existsSync(path)) return undefined;
	const now = clock();
	const tokenHash = hashToken(token);
	const db = openAuth(path);
	try {
		const row = db.prepare("SELECT user_quid, made_at, last_seen FROM sessions WHERE token_hash = ?").get(tokenHash) as unknown as SessionRow | undefined;
		if (!row) return undefined;
		if (now.getTime() - Number(row.last_seen) >= SESSION_IDLE_LIFETIME_MS) {
			db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
			return undefined;
		}
		const user = await findUserByQuid(ctx, row.user_quid);
		if (!user) {
			db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
			return undefined;
		}
		db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").run(now.getTime(), tokenHash);
		return user;
	} finally {
		db.close();
	}
}

/** Ends one browser session. */
export function endSession(ctx: Ctx, token: string): boolean {
	const path = authPath(ctx);
	if (!existsSync(path)) return false;
	const db = openAuth(path);
	try {
		return Number(db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token)).changes) > 0;
	} finally { db.close(); }
}

/** Ends every session belonging to one katy:user quid. */
export function endUserSessions(ctx: Ctx, userQuid: string): number {
	const path = authPath(ctx);
	if (!existsSync(path)) return 0;
	const db = openAuth(path);
	try {
		return Number(db.prepare("DELETE FROM sessions WHERE user_quid = ?").run(userQuid).changes);
	} finally { db.close(); }
}

/** Removes all expired pending codes and idle sessions; suitable for the later server's timer. */
export function cleanAuth(ctx: Ctx, clock: Clock = systemClock): { codes: number; sessions: number } {
	const path = authPath(ctx);
	if (!existsSync(path)) return { codes: 0, sessions: 0 };
	const now = clock().getTime();
	const db = openAuth(path);
	try {
		const codes = Number(db.prepare("DELETE FROM pending_codes WHERE expires_at <= ?").run(now).changes);
		const sessions = Number(db.prepare("DELETE FROM sessions WHERE last_seen <= ?").run(now - SESSION_IDLE_LIFETIME_MS).changes);
		return { codes, sessions };
	} finally { db.close(); }
}

/**
 * Issues a Katy sign-in code
 *
 * Refuses an address no unique katy:user in this hero carries. Otherwise prints the six-digit, ten-minute code for the pilot to pass on.
 *
 * @param args What the usage matched: <email>.
 * @param ctx The hero whose allowlisted users and private auth store are used.
 * @returns Nothing; it throws to fail.
 * @nosedive-feat 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
 * @see kb/01a1dfa5-6679-741a-a670-e31d97999ce2.md
 */
export async function iab0c6affda0159e09418d7c49bbebd4d(args: Args, ctx: Ctx): Promise<void> {
	const email = text(args.email).trim();
	const issued = await issueCode(ctx, email);
	if (!issued) throw new Error(`${email} is not a katy user's email`);
	ctx.out(`code ${issued.code}`);
	ctx.out(`user ${issued.user.name} (${issued.user.quid})`);
	ctx.out(`email ${issued.user.email}`);
	ctx.out(`expires ${issued.expiresAt.toISOString()}`);
}
