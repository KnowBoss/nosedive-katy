import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import * as nosediveCore from "nosedive-core";
import { i01a1336a958f71c7beec4db3195c7966 as launch, i01a135419cdf7f3ba72a31c4092c5bb5 as loadSourceCape, type Cape, type Ctx } from "nosedive-core";
import {
	CODE_LIFETIME_MS,
	DuplicateUserEmailError,
	SESSION_IDLE_LIFETIME_MS,
	authPath,
	checkCode,
	endSession,
	endUserSessions,
	findUserByEmail,
	issueCode,
	listUsers,
	userForSession,
} from "./iab0c6affda0159e09418d7c49bbebd4d.ts";

const CAPE = resolve(import.meta.dirname, "..");
const CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";
const coreCape = nosediveCore as unknown as Cape;
const CORE = "01a1336b-c0b8-7cde-b7c6-285196062297";
const HERO = "01a1dfa6-0000-7000-8000-000000000001";
const USER = "01a1dfa6-0000-7000-8000-000000000002";
const LOCAL_PROFILE = "01a1dfa6-0000-7000-8000-000000000003";
const REMOTE_REPO = "01a1dfa6-0000-7000-8000-000000000004";
const REMOTE_ROOT = "01a1dfa6-0000-7000-8000-000000000005";
const REMOTE_PROFILE = "01a1dfa6-0000-7000-8000-000000000006";

function git(args: string[], cwd: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${(result.stderr || result.stdout).trim()}`);
	return result.stdout.trim();
}

function writeTree(dir: string, files: Record<string, string>): void {
	for (const [file, contents] of Object.entries(files)) {
		const path = join(dir, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, contents);
	}
}

function gitRepo(dir: string, files: Record<string, string>): string {
	mkdirSync(dir, { recursive: true });
	git(["init", "-q", "-b", "main"], dir);
	writeTree(dir, files);
	git(["add", "-A"], dir);
	git(["-c", "user.name=Katy Test", "-c", "user.email=katy@example.test", "commit", "-q", "-m", "fixture"], dir);
	return dir;
}

function rootDoc(id: string, kind: "hero" | "base", name: string): string {
	return `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} root`)}\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# ${name}\n`;
}

function memoDoc(id: string, name: string): string {
	return `---\nkind: memo\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} profile`)}\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# ${name}\n`;
}

function userDoc(id: string, name: string, email: string, profile = ""): string {
	return `---\nkind: user\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} uses Katy`)}\nscopes:\n  - ${CAPE_ID}:\n      canonical: true\nmeta:\n  email: ${email}\n${profile}---\n\n# ${name}\n`;
}

function repoDoc(id: string, name: string, origin: string): string {
	return `---\nkind: repo\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} repo`)}\nmeta:\n  trunk: main\n  remotes:\n    origin: ${JSON.stringify(origin)}\n---\n\n# ${name}\n`;
}

type Fixture = { temp: string; hero: string; userDir: string; ctx: Ctx; userPath: string };

function fixture(t: TestContext, options: { profile?: "local" | "remote"; secondUser?: { id: string; name: string; email: string } } = {}): Fixture {
	const temp = mkdtempSync(join(tmpdir(), "katy-auth-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const userDir = join(temp, "user-dir");
	const previous = process.env.NOSEDIVE_USER_DIR;
	process.env.NOSEDIVE_USER_DIR = userDir;
	t.after(() => previous === undefined ? delete process.env.NOSEDIVE_USER_DIR : process.env.NOSEDIVE_USER_DIR = previous);

	// The test gate runs with --at ./katy, so NOSEDIVE_AT names the cape, and crud would write into the cape itself.
	for (const name of ["NOSEDIVE_HERO", "NOSEDIVE_AT"]) {
		const previousValue = process.env[name];
		delete process.env[name];
		t.after(() => previousValue === undefined ? delete process.env[name] : process.env[name] = previousValue);
	}

	let profile = "";
	const extra: Record<string, string> = {};
	if (options.profile === "local") {
		profile = `links:\n  - self/${LOCAL_PROFILE}.md:\n      rel: profile\n`;
		extra[`self/${LOCAL_PROFILE}.md`] = memoDoc(LOCAL_PROFILE, "local-person");
	}
	if (options.profile === "remote") {
		const remoteWork = gitRepo(join(temp, "remote-work"), {
			".nosedive/config.yaml": `id: ${REMOTE_ROOT}\nroots:\n  - kb/${REMOTE_ROOT}.md\n`,
			[`kb/${REMOTE_ROOT}.md`]: rootDoc(REMOTE_ROOT, "base", "people"),
			[`kb/${REMOTE_PROFILE}.md`]: memoDoc(REMOTE_PROFILE, "remote-person"),
		});
		const origin = join(temp, "people.git");
		git(["clone", "-q", "--bare", remoteWork, origin], temp);
		extra[`.nosedive/repos/${REMOTE_REPO}.md`] = repoDoc(REMOTE_REPO, "people", origin);
		profile = `links:\n  - ${JSON.stringify(`${REMOTE_REPO}:kb/${REMOTE_PROFILE}.md`)}:\n      rel: profile\n`;
	}
	if (options.secondUser) extra[`self/${options.secondUser.id}.md`] = userDoc(options.secondUser.id, options.secondUser.name, options.secondUser.email);
	const userPath = join(temp, "hero", "self", `${USER}.md`);
	const hero = gitRepo(join(temp, "hero"), {
		".nosedive/config.yaml": `id: ${HERO}\nworkspace: ./workspace\nroots:\n  - self/${HERO}.md\n`,
		[`self/${HERO}.md`]: rootDoc(HERO, "hero", "test-hero"),
		[`self/${USER}.md`]: userDoc(USER, "Ada Example", "Ada@Example.com", profile),
		...extra,
	});
	const ctx: Ctx = { cwd: hero, capes: [], out: () => undefined, err: () => undefined, stdin: async () => "" };
	return { temp, hero, userDir, ctx, userPath };
}

function mutableClock(iso = "2026-11-15T12:00:00.000Z") {
	let time = new Date(iso).getTime();
	return { clock: () => new Date(time), advance: (ms: number) => { time += ms; } };
}

async function session(f: Fixture, clock: () => Date) {
	const issued = await issueCode(f.ctx, "ada@example.com", clock);
	assert.ok(issued);
	const checked = await checkCode(f.ctx, "ADA@EXAMPLE.COM", issued.code, clock);
	assert.equal(checked.ok, true);
	if (!checked.ok) throw new Error(checked.reason);
	return checked.session;
}

test("katy:user can be minted with crud and requires one valid email", async (t) => {
	const f = fixture(t);
	// Core mints a kind only once its schema is on its owner's origin trunk, so wear a clone whose origin is this checkout.
	const clone = join(f.temp, "cape");
	git(["clone", "-q", CAPE, clone], f.temp);
	const cape = await loadSourceCape(clone, CAPE_ID, "nosedive-katy");
	const out: string[] = [];
	const err: string[] = [];
	const code = await launch(["crud","katy:user", "A", "second", "pilot", "user", "--name", "grace-example", "--meta:email", "grace@example.com"], { ...f.ctx, capes: [coreCape, cape], out: (line) => out.push(line), err: (line) => err.push(line) });
	assert.equal(code, 0, err.join("\n"));
	const minted = out[0];
	assert.ok(minted);
	assert.match(readFileSync(join(f.hero, minted), "utf8"), /kind: user[\s\S]*email: grace@example\.com/);
	const refused = await launch(["crud", "katy:user", "No", "email", "--name", "nobody"], { ...f.ctx, capes: [coreCape, cape], out: () => undefined, err: (line) => err.push(line) });
	assert.equal(refused, 1);
	assert.match(err.at(-1) ?? "", /required property 'email'|must have required property 'email'/);
});

test("users come only from the hero, email matching ignores case, profiles resolve locally and remotely, and duplicates are refused", async (t) => {
	const local = fixture(t, { profile: "local" });
	assert.deepEqual(await listUsers(local.ctx), [{ quid: USER, name: "Ada Example", email: "Ada@Example.com", profile: { repoQuid: HERO, docQuid: LOCAL_PROFILE } }]);
	assert.equal((await findUserByEmail(local.ctx, "  ADA@example.COM "))?.quid, USER);

	const remote = fixture(t, { profile: "remote" });
	assert.deepEqual((await listUsers(remote.ctx))[0]?.profile, { repoQuid: REMOTE_REPO, docQuid: REMOTE_PROFILE });

	const bare = await listUsers(fixture(t).ctx);
	assert.equal(bare.length, 1);
	assert.equal("profile" in bare[0]!, false);

	const duplicate = fixture(t, { secondUser: { id: "01a1dfa6-0000-7000-8000-000000000007", name: "Ada Other", email: "ada@example.COM" } });
	await assert.rejects(issueCode(duplicate.ctx, "ada@example.com"), (error: Error) => error instanceof DuplicateUserEmailError && /Ada Example.*Ada Other|Ada Other.*Ada Example/.test(error.message));
	assert.equal(existsSync(authPath(duplicate.ctx)), false);
});

test("katy code prints a six-digit code and expiry for a known user, and reveals nothing for an unknown address", async (t) => {
	const f = fixture(t);
	const cape = await loadSourceCape(CAPE, CAPE_ID, "nosedive-katy");
	const out: string[] = [];
	const err: string[] = [];
	let code = await launch(["katy", "code", "ADA@example.com"], { ...f.ctx, capes: [cape], out: (line) => out.push(line), err: (line) => err.push(line) });
	assert.equal(code, 0, err.join("\n"));
	assert.match(out[0] ?? "", /^code \d{6}$/);
	assert.equal(out[1], `user Ada Example (${USER})`);
	assert.match(out[3] ?? "", /^expires \d{4}-\d\d-\d\dT/);

	rmSync(authPath(f.ctx), { force: true });
	out.length = 0;
	err.length = 0;
	code = await launch(["katy", "code", "unknown@example.com"], { ...f.ctx, capes: [cape], out: (line) => out.push(line), err: (line) => err.push(line) });
	assert.equal(code, 1);
	assert.deepEqual(out, []);
	assert.match(err.join("\n"), /unknown@example\.com is not a katy user's email/);
	assert.equal(existsSync(authPath(f.ctx)), false);
});

test("codes are one-use, replaced, expire at ten minutes, and five wrong tries kill one", async (t) => {
	const f = fixture(t);
	const time = mutableClock();
	const first = await issueCode(f.ctx, "ada@example.com", time.clock);
	assert.ok(first);
	const used = await checkCode(f.ctx, "ADA@EXAMPLE.COM", first.code, time.clock);
	assert.equal(used.ok, true);
	assert.deepEqual(await checkCode(f.ctx, "ada@example.com", first.code, time.clock), { ok: false, reason: "no code was issued" });

	const old = await issueCode(f.ctx, "ada@example.com", time.clock);
	const replacement = await issueCode(f.ctx, "ada@example.com", time.clock);
	assert.ok(old && replacement);
	assert.deepEqual(await checkCode(f.ctx, "ada@example.com", old.code, time.clock), { ok: false, reason: "wrong code" });
	assert.equal((await checkCode(f.ctx, "ada@example.com", replacement.code, time.clock)).ok, true);

	const doomed = await issueCode(f.ctx, "ada@example.com", time.clock);
	assert.ok(doomed);
	for (let attempt = 1; attempt <= 4; attempt++) assert.deepEqual(await checkCode(f.ctx, "ada@example.com", "not-six", time.clock), { ok: false, reason: "wrong code" });
	assert.deepEqual(await checkCode(f.ctx, "ada@example.com", "not-six", time.clock), { ok: false, reason: "too many tries, ask for a new code" });
	assert.deepEqual(await checkCode(f.ctx, "ada@example.com", doomed.code, time.clock), { ok: false, reason: "no code was issued" });

	const expiring = await issueCode(f.ctx, "ada@example.com", time.clock);
	assert.ok(expiring);
	time.advance(CODE_LIFETIME_MS);
	assert.deepEqual(await checkCode(f.ctx, "ada@example.com", expiring.code, time.clock), { ok: false, reason: "expired" });
});

test("sessions resolve fresh, move last-seen, expire idle, end singly and all, and die with their user", async (t) => {
	const f = fixture(t);
	const time = mutableClock();
	const first = await session(f, time.clock);
	const db1 = new DatabaseSync(authPath(f.ctx), { readOnly: true });
	const before = Number((db1.prepare("SELECT last_seen FROM sessions WHERE user_quid = ?").get(USER) as { last_seen: number }).last_seen);
	db1.close();
	time.advance(1234);
	assert.equal((await userForSession(f.ctx, first.token, time.clock))?.quid, USER);
	const db2 = new DatabaseSync(authPath(f.ctx), { readOnly: true });
	const after = Number((db2.prepare("SELECT last_seen FROM sessions WHERE user_quid = ?").get(USER) as { last_seen: number }).last_seen);
	db2.close();
	assert.equal(after, before + 1234);
	assert.equal(endSession(f.ctx, first.token), true);
	assert.equal(await userForSession(f.ctx, first.token, time.clock), undefined);

	const second = await session(f, time.clock);
	const third = await session(f, time.clock);
	assert.equal(endUserSessions(f.ctx, USER), 2);
	assert.equal(await userForSession(f.ctx, second.token, time.clock), undefined);
	assert.equal(await userForSession(f.ctx, third.token, time.clock), undefined);

	const idle = await session(f, time.clock);
	time.advance(SESSION_IDLE_LIFETIME_MS);
	assert.equal(await userForSession(f.ctx, idle.token, time.clock), undefined);

	const deleted = await session(f, time.clock);
	unlinkSync(f.userPath);
	assert.equal(await userForSession(f.ctx, deleted.token, time.clock), undefined);
});

test("the auth store contains neither a code nor a token in clear and writes no repository file", async (t) => {
	const f = fixture(t);
	const before = git(["status", "--porcelain"], f.hero);
	const time = mutableClock();
	const made = await session(f, time.clock);
	const pending = await issueCode(f.ctx, "ada@example.com", time.clock);
	assert.ok(pending);
	const files = [authPath(f.ctx), `${authPath(f.ctx)}-wal`].filter(existsSync);
	const bytes = Buffer.concat(files.map((file) => readFileSync(file)));
	assert.equal(bytes.includes(Buffer.from(pending.code)), false);
	assert.equal(bytes.includes(Buffer.from(made.token)), false);
	assert.equal(git(["status", "--porcelain"], f.hero), before);
	assert.equal(readdirSync(f.userDir).includes("katy"), true);
});
