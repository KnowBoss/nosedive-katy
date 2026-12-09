import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCommand } from "./commands.ts";
import { createHash } from "node:crypto";
import { makeHero, startApp } from "./test-hero.ts";

// Goal katy-session-secret (Dan Stace, 2026-12-09, "Merge, fix both next"): katy's session id is a public name (onboard,
// status and the taken errors print it); its credential is a secret minted or adopted on katy:connect, kept as a hash.

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PILOT = { pilot: "dan", via: "brij" };
const claimFile = (hero: string) => join(hero, ".nosedive", "local", "katy", "claim.json");
/** The claim's hash of a secret (guard.ts hashSecret), written out so the test stands on its own. */
const hashSecret = (secret: string) => createHash("sha256").update(`katy-session-secret\0${secret}`).digest("hex");
const log = (hero: string) => readFileSync(join(hero, ".nosedive", "local", "katy", "log.jsonl"), "utf8");

/** `nosedive katy:<method>` as its own process, with exactly the KATY_* variables given. */
function cli(hero: string, method: string, params: Record<string, unknown>, as: Record<string, string> = {}) {
	const { KATY_SESSION: _s, KATY_TOKEN: _t, KATY_SECRET: _k, ...env } = process.env;
	const res = spawnSync(process.execPath, [join(repo, "lib", "katy", "cli-main.ts"), method, JSON.stringify(params)], { cwd: hero, encoding: "utf8", env: { ...env, NOSEDIVE_HERO: "", ...as } });
	return JSON.parse(res.stdout.trim().split("\n").at(-1) ?? "{}") as Record<string, any>;
}

/** Katy connected from the CLI with no secret in its environment: it mints one and hands it back once. */
function connected() {
	const hero = makeHero();
	const result = cli(hero, "connect", { session: "s1", harness: "codex" });
	assert.equal(result.ok, true, result.error);
	return { hero, secret: result.secret as string };
}

test("katy:connect mints the session's secret, returns it once, and keeps only its hash", () => {
	const { hero, secret } = connected();
	assert.equal(typeof secret, "string");
	assert.ok(secret.length >= 32);
	const claim = readFileSync(claimFile(hero), "utf8");
	assert.equal(claim.includes(secret), false, "the claim holds no secret");
	assert.equal(JSON.parse(claim).secretHash, hashSecret(secret));
	// Nothing anyone can read prints it: status, onboard, the conversation.
	for (const [method, params] of [["status", {}], ["onboard", { session: "s1" }], ["thread", {}]] as const) assert.equal(JSON.stringify(cli(hero, method, params)).includes(secret), false, method);
	assert.equal(log(hero).includes(secret), false);
	// A harness that keeps a strong secret in the session's environment (Claude Code's session-key) has it adopted, not printed.
	const other = makeHero();
	const kept = "k".repeat(43);
	const adopted = cli(other, "connect", { session: "s1", harness: "claude-code" }, { KATY_SECRET: kept });
	assert.deepEqual([adopted.secret, adopted.secretFrom], [null, "env"]);
	assert.equal(JSON.parse(readFileSync(claimFile(other), "utf8")).secretHash, hashSecret(kept));
});

test("the session id alone is no credential: a pilot-side write and a katy-side command both need the secret", () => {
	const { hero, secret } = connected();
	const id = cli(hero, "status", {}).katy.session as string;
	assert.equal(id, "s1", "the id is public");
	const before = log(hero);
	// KATY_SESSION copied from status, with no secret or a wrong one: refused, nothing written.
	assert.equal(cli(hero, "tell", { text: "copied id", ...PILOT }, { KATY_SESSION: id }).code, "not-katy");
	assert.equal(cli(hero, "tell", { text: "guessed secret", ...PILOT }, { KATY_SESSION: id, KATY_SECRET: "x".repeat(43) }).code, "not-katy");
	assert.equal(cli(hero, "say", { session: id, text: "as katy" }).code, "not-katy");
	assert.equal(cli(hero, "ack", { session: id, ids: ["x"] }, { KATY_SECRET: "x".repeat(43) }).code, "not-katy");
	assert.equal(cli(hero, "rules", { session: id, ids: ["r1"] }).code, "not-katy");
	// With no ids too: it can make the pilot's sign-off and sign it with their key.
	assert.equal(cli(hero, "rules", { session: id }).code, "not-katy");
	assert.equal(log(hero), before, "nothing was written");
	// The secret alone isn't a pilot-side write either: a subagent sharing katy's environment doesn't write by accident.
	assert.equal(cli(hero, "tell", { text: "subagent", ...PILOT }, { KATY_SECRET: secret }).code, "not-katy");
	// Katy's session, with both: written.
	assert.equal(cli(hero, "tell", { text: "braindump please", ...PILOT }, { KATY_SESSION: id, KATY_SECRET: secret }).ok, true);
	assert.equal(cli(hero, "say", { session: id, text: "on it" }, { KATY_SECRET: secret }).ok, true);
	// Reads stay open, and the pilot's running app writes over its named rpc as before (guard.test.ts).
	assert.equal(cli(hero, "status", {}).ok, true);
});

test("a reconnect of the live session presents its secret (a compaction keeps working); without it, only on the pilot's yes", () => {
	const { hero, secret } = connected();
	// The compaction re-onboard: same session, same secret (Claude Code keeps it in the session's environment).
	const again = cli(hero, "connect", { session: "s1", harness: "codex" }, { KATY_SECRET: secret });
	assert.equal(again.ok, true, again.error);
	// Anyone else naming s1 without its secret is refused, and told only the pilot's yes reconnects it.
	const stray = cli(hero, "connect", { session: "s1", harness: "codex" });
	assert.equal(stray.code, "secret-required");
	assert.equal(stray.error.includes(secret), false);
	assert.equal(cli(hero, "tell", { text: "x", ...PILOT }, { KATY_SESSION: "s1", KATY_SECRET: secret }).ok, true, "the old secret still holds");
	// A session that lost its secret reconnects on the pilot's yes, with a new one; the old one is dead.
	// The pilot confirmed a rule in this session; a take-over that didn't prove the session drops it, sign-off and all.
	writeFileSync(claimFile(hero), JSON.stringify({ ...JSON.parse(readFileSync(claimFile(hero), "utf8")), rules: ["r1"], signoff: { digest: "0000000000000000" } }));
	const yes = cli(hero, "connect", { session: "s1", harness: "codex", "take-over": true });
	assert.equal(yes.ok, true, yes.error);
	const after = JSON.parse(readFileSync(claimFile(hero), "utf8"));
	assert.deepEqual([after.rules, after.signoff], [undefined, undefined], "the pilot confirms and signs off again");
	assert.notEqual(yes.secret, secret);
	assert.equal(cli(hero, "tell", { text: "x", ...PILOT }, { KATY_SESSION: "s1", KATY_SECRET: secret }).code, "not-katy");
	assert.equal(cli(hero, "tell", { text: "y", ...PILOT }, { KATY_SESSION: "s1", KATY_SECRET: yes.secret }).ok, true);
});

test("a stale claim's session reconnects without its secret, as a new session takes a stale claim", async () => {
	const start = Date.parse("2026-12-09T09:00:00Z");
	const hero = makeHero();
	await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero, now: () => start, env: { ...process.env, KATY_SECRET: "" } });
	const stale = await runCommand("connect", { session: "s1", harness: "codex" }, { cwd: hero, now: () => start + 40 * 60_000, writer: {}, env: { ...process.env, KATY_SECRET: "" } });
	assert.equal(typeof stale.secret, "string");
});

test("a claim made before session secrets asks katy's session to reconnect, and never locks the pilot out", () => {
	const hero = makeHero();
	// The claim an older katy wrote: no secretHash.
	assert.equal(cli(hero, "connect", { session: "s1", harness: "codex" }).ok, true);
	const { secretHash: _gone, ...old } = JSON.parse(readFileSync(claimFile(hero), "utf8"));
	writeFileSync(claimFile(hero), JSON.stringify(old));
	const told = cli(hero, "tell", { text: "x", ...PILOT }, { KATY_SESSION: "s1" });
	assert.equal(told.code, "reconnect");
	assert.match(told.error, /run katy:connect <your session id> again/);
	assert.equal(cli(hero, "say", { session: "s1", text: "x" }).code, "reconnect");
	// The pilot's app keeps writing meanwhile.
	startApp(hero);
	// Katy's session reconnects, no --take-over, and gets its secret.
	const back = cli(hero, "connect", { session: "s1", harness: "codex" });
	assert.equal(back.ok, true, back.error);
	assert.equal(cli(hero, "tell", { text: "after", ...PILOT }, { KATY_SESSION: "s1", KATY_SECRET: back.secret }).ok, true);
});
